#!/usr/bin/env python3
"""
RaatNama FM — Automated YouTube Channel Sync Engine
Zero third-party dependencies (Python 3.10+ stdlib only).

Modes:
1. Live YouTube RSS Feed (default, zero API key, updates within minutes of upload)
2. Optional YouTube Data API v3 (set YOUTUBE_API_KEY env var to fetch unlimited
   upload history, exact durations, live views, likes, and subscriber count)

Also merges newly fetched videos with existing data/videos.json so older episodes
past the RSS 15-item window are preserved permanently.
"""

from __future__ import annotations

import html
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

CHANNEL_ID = os.environ.get("YOUTUBE_CHANNEL_ID", "UCpBFX70mq-c8Nb0YUYtJ7lQ")
CHANNEL_HANDLE = os.environ.get("YOUTUBE_CHANNEL_HANDLE", "@RaatNamaFM")
RSS_URL = f"https://www.youtube.com/feeds/videos.xml?channel_id={CHANNEL_ID}"
ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_FILE = ROOT_DIR / "data" / "videos.json"

VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
CHAPTER_RE = re.compile(r"^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*(?:[-–—|:]\s*)?(.+?)\s*$")
HASHTAG_RE = re.compile(r"#([A-Za-z0-9_\u0900-\u097F]+)")
SERIES_PIPE_RE = re.compile(
    r"\|\s*([^|]+?)\s*(?:Ep(?:isode)?\.?\s*(\d+))?\s*(?:\(([^)]+)\))?\s*\|",
    re.IGNORECASE,
)
EP_INLINE_RE = re.compile(r"\b(?:Ep(?:isode)?\.?|Part)\s*(\d+)\b", re.IGNORECASE)
ISO_DUR_RE = re.compile(r"^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$")

NS = {
    "atom": "http://www.w3.org/2005/Atom",
    "yt": "http://www.youtube.com/xml/schemas/2015",
    "media": "http://search.yahoo.com/mrss/",
}

DEFAULT_CHANNEL = {
    "id": CHANNEL_ID,
    "handle": CHANNEL_HANDLE,
    "name": "RaatNama",
    "nameHindi": "रात नामा",
    "tagline": "Jahan Raat Shuru Hoti Hai, Wahan Kahaniyan Jaagti Hain.",
    "description": (
        "Late-night Hindi audio storytelling — horror, suspense, crime thriller, "
        "emotional love stories, aur sci-fi mysteries. Headphones lagao aur duniya bhool jao."
    ),
    "url": f"https://www.youtube.com/{CHANNEL_HANDLE}",
    "channelUrl": f"https://www.youtube.com/channel/{CHANNEL_ID}",
    "subscribeUrl": f"https://www.youtube.com/{CHANNEL_HANDLE}?sub_confirmation=1",
    "rssUrl": RSS_URL,
    "avatar": "/assets/avatar.jpg",
    "avatarRemote": (
        "https://yt3.googleusercontent.com/9rv1spoYpcFxACmmS93lzkZ8h1rxncv-9pWy-oyc0f50wfcKwYOHPFMAhgyUW7wzgWDoYa2b"
        "=s900-c-k-c0x00ffffff-no-rj"
    ),
    "subscriberCount": None,
    "totalViews": None,
    "videoCount": None,
}

GENRE_RULES: list[tuple[str, tuple[str, ...]]] = [
    ("Horror", ("horror", "darawni", "paranormal", "ghost", "bhoot", "khauf", "khaufnaak", "scary", "haunted", "bhutiya", "chudail", "rooh")),
    ("Suspense", ("suspense", "thriller", "crime", "mystery", "raaz", "murder", "detective", "twist", "police")),
    ("Love & Drama", ("love story", "emotional", "pyar", "pyaar", "ishq", "romance", "rishte", "maa's", "dard")),
    ("Sci-Fi", ("sci-fi", "scifi", "alien", "spaceship", "time travel", "parallel world", "dimension", "portal", "robot", "future city")),
]


def http_get_text(url: str, timeout: int = 15) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "RaatNamaFM-AutoSync/1.0 (+https://www.youtube.com/@RaatNamaFM)",
            "Accept": "application/atom+xml, application/json, text/xml;q=0.9, */*;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def parse_chapters(description: str) -> list[dict[str, Any]]:
    chapters: list[dict[str, Any]] = []
    seen_seconds: set[int] = set()
    for raw_line in description.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        m = CHAPTER_RE.match(line)
        if not m:
            continue
        hours = int(m.group(1) or 0)
        mins = int(m.group(2))
        secs = int(m.group(3))
        if secs >= 60 or (hours > 0 and mins >= 60):
            continue
        total = hours * 3600 + mins * 60 + secs
        if total in seen_seconds:
            continue
        seen_seconds.add(total)
        label = m.group(4).strip(" -–—|:")
        if not label:
            continue
        timecode = f"{hours}:{mins:02d}:{secs:02d}" if hours else f"{mins}:{secs:02d}"
        chapters.append({"time": timecode, "seconds": total, "title": label})
    return chapters


def parse_iso_duration(iso_str: str | None) -> tuple[int | None, str | None]:
    if not iso_str:
        return None, None
    m = ISO_DUR_RE.match(iso_str.strip())
    if not m:
        return None, None
    hours = int(m.group(1) or 0)
    mins = int(m.group(2) or 0)
    secs = int(m.group(3) or 0)
    total = hours * 3600 + mins * 60 + secs
    formatted = f"{hours}:{mins:02d}:{secs:02d}" if hours else f"{mins}:{secs:02d}"
    return total, formatted


def extract_story_meta(title: str, description: str, is_short: bool) -> dict[str, Any]:
    clean_title = title.strip()
    display_title = clean_title
    series: str | None = None
    episode: int | None = None
    episode_label: str | None = None

    pipe_match = SERIES_PIPE_RE.search(clean_title)
    if pipe_match:
        cand_series = pipe_match.group(1).strip()
        ep_num = pipe_match.group(2)
        paren = (pipe_match.group(3) or "").strip()
        if ep_num:
            series = cand_series
            episode = int(ep_num)
            episode_label = f"Ep {episode}" + (f" · {paren}" if paren else "")
        elif any(k in cand_series.lower() for k in ("station", "story", "kahani", "season", "series")):
            series = cand_series
        stripped = (clean_title[: pipe_match.start()] + clean_title[pipe_match.end() :]).strip(" |-–—")
        if stripped:
            display_title = stripped

    if episode is None:
        m_ep = EP_INLINE_RE.search(clean_title)
        if m_ep:
            episode = int(m_ep.group(1))
            episode_label = f"Ep {episode}"

    hashtags: list[str] = []
    seen_tags: set[str] = set()
    for tag in HASHTAG_RE.findall(f"{clean_title}\n{description}"):
        key = tag.lower()
        if key not in seen_tags:
            seen_tags.add(key)
            hashtags.append(tag)

    # Filter out generic channel CTA/boilerplate lines before genre detection so outro polls don't tag every video
    filtered_desc_lines = [
        ln for ln in description.splitlines()
        if not any(p in ln.lower() for p in ("kis genre ki chahiye", "welcome to raat nama", "welcome back to raat nama", "subscribe karo", "bell icon"))
    ]
    haystack = f"{clean_title} {' '.join(filtered_desc_lines)}".lower()
    genres: list[str] = []
    if is_short:
        genres.append("Shorts")
    for label, keywords in GENRE_RULES:
        if any(re.search(rf"\b{re.escape(kw)}\b", haystack) or kw.replace(" ", "") in haystack.replace("-", "") for kw in keywords):
            if label == "Sci-Fi" and not any(re.search(rf"\b{re.escape(kw)}\b", haystack) for kw in keywords):
                continue
            genres.append(label)
    if not genres:
        genres.append("Audio Story")

    # Extract concise summary (first non-empty narrative paragraph before Chapters/hashtags)
    summary_parts: list[str] = []
    for raw_para in re.split(r"\n\s*\n", description.replace("\r\n", "\n")):
        para = raw_para.strip()
        if not para:
            continue
        low = para.lower()
        if low.startswith(("⏱", "chapters", "🎧", "best experienced", "#", "welcome back to raat nama", "welcome to raat nama")):
            continue
        if low.startswith(("agar is finale", "agar ye kahani", "subscribe karo")):
            continue
        if CHAPTER_RE.match(para.splitlines()[0].strip()):
            continue
        summary_parts.append(" ".join(para.split()))
        if len(summary_parts) >= 1:
            break
    summary = summary_parts[0] if summary_parts else ""
    if len(summary) > 220:
        summary = summary[:217].rsplit(" ", 1)[0] + "..."

    return {
        "displayTitle": display_title,
        "series": series,
        "episode": episode,
        "episodeLabel": episode_label,
        "isFinale": bool(re.search(r"\bfinale\b", clean_title, re.IGNORECASE)),
        "genres": genres,
        "hashtags": hashtags[:12],
        "summary": summary,
    }


def normalize_video(raw: dict[str, Any]) -> dict[str, Any] | None:
    vid = str(raw.get("id", "")).strip()
    if not VIDEO_ID_RE.match(vid):
        return None
    title = html.unescape(str(raw.get("title", "")).strip()) or "Untitled Story"
    description = html.unescape(str(raw.get("description", "")).strip())
    url = str(raw.get("url", f"https://www.youtube.com/watch?v={vid}")).strip()
    is_short = bool(raw.get("isShort") or "/shorts/" in url)
    published = str(raw.get("published", "")).strip()
    updated = str(raw.get("updated", published)).strip()
    chapters = raw.get("chapters") if isinstance(raw.get("chapters"), list) else parse_chapters(description)
    story = extract_story_meta(title, description, is_short)
    views = int(raw.get("views") or 0)
    likes = int(raw.get("likes") or raw.get("ratingCount") or 0)

    return {
        "id": vid,
        "title": title,
        "displayTitle": story["displayTitle"],
        "published": published,
        "updated": updated,
        "url": url,
        "embedUrl": f"https://www.youtube-nocookie.com/embed/{vid}",
        "isShort": is_short,
        "thumbnail": f"https://i.ytimg.com/vi/{vid}/maxresdefault.jpg",
        "thumbnailFallback": str(raw.get("thumbnail") or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"),
        "description": description,
        "summary": story["summary"],
        "series": story["series"],
        "episode": story["episode"],
        "episodeLabel": story["episodeLabel"],
        "isFinale": story["isFinale"],
        "genres": story["genres"],
        "hashtags": story["hashtags"],
        "chapters": chapters,
        "durationSeconds": raw.get("durationSeconds"),
        "duration": raw.get("duration"),
        "views": views,
        "likes": likes,
    }


def fetch_rss_videos() -> tuple[list[dict[str, Any]], dict[str, Any]]:
    xml_text = http_get_text(RSS_URL)
    root = ET.fromstring(xml_text)
    channel_title = root.findtext("atom:title", default="RaatNama", namespaces=NS).strip()
    channel_published = root.findtext("atom:published", default="", namespaces=NS).strip()

    videos: list[dict[str, Any]] = []
    for entry in root.findall("atom:entry", NS):
        vid = entry.findtext("yt:videoId", default="", namespaces=NS).strip()
        title = entry.findtext("atom:title", default="", namespaces=NS)
        published = entry.findtext("atom:published", default="", namespaces=NS)
        updated = entry.findtext("atom:updated", default="", namespaces=NS)
        link_el = entry.find("atom:link[@rel='alternate']", NS)
        href = link_el.attrib.get("href", "") if link_el is not None else f"https://www.youtube.com/watch?v={vid}"
        mg = entry.find("media:group", NS)
        desc = ""
        thumb = ""
        views = 0
        likes = 0
        if mg is not None:
            desc = mg.findtext("media:description", default="", namespaces=NS)
            th_el = mg.find("media:thumbnail", NS)
            if th_el is not None:
                thumb = th_el.attrib.get("url", "")
            comm = mg.find("media:community", NS)
            if comm is not None:
                st = comm.find("media:statistics", NS)
                if st is not None:
                    views = int(st.attrib.get("views", 0) or 0)
                sr = comm.find("media:starRating", NS)
                if sr is not None:
                    likes = int(sr.attrib.get("count", 0) or 0)
        norm = normalize_video(
            {
                "id": vid,
                "title": title,
                "published": published,
                "updated": updated,
                "url": href,
                "isShort": "/shorts/" in href,
                "thumbnail": thumb,
                "description": desc,
                "views": views,
                "likes": likes,
            }
        )
        if norm:
            videos.append(norm)

    return videos, {"name": channel_title, "published": channel_published}


def fetch_api_videos(api_key: str) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    ch_params = urllib.parse.urlencode(
        {"part": "snippet,statistics,contentDetails", "id": CHANNEL_ID, "key": api_key}
    )
    ch_data = json.loads(http_get_text(f"https://www.googleapis.com/youtube/v3/channels?{ch_params}"))
    items = ch_data.get("items") or []
    if not items:
        raise RuntimeError("Channel not found via YouTube Data API v3")
    ch = items[0]
    uploads_id = ch["contentDetails"]["relatedPlaylists"]["uploads"]
    stats = ch.get("statistics", {})
    snippet = ch.get("snippet", {})
    channel_patch = {
        "name": snippet.get("title") or DEFAULT_CHANNEL["name"],
        "description": snippet.get("description") or DEFAULT_CHANNEL["description"],
        "subscriberCount": int(stats["subscriberCount"]) if "subscriberCount" in stats else None,
        "totalViews": int(stats["viewCount"]) if "viewCount" in stats else None,
        "videoCount": int(stats["videoCount"]) if "videoCount" in stats else None,
    }

    video_ids: list[str] = []
    page_token: str | None = None
    for _ in range(10):  # up to 500 latest videos
        pl_q: dict[str, str] = {
            "part": "contentDetails",
            "playlistId": uploads_id,
            "maxResults": "50",
            "key": api_key,
        }
        if page_token:
            pl_q["pageToken"] = page_token
        pl_data = json.loads(
            http_get_text(f"https://www.googleapis.com/youtube/v3/playlistItems?{urllib.parse.urlencode(pl_q)}")
        )
        for item in pl_data.get("items") or []:
            vid = item.get("contentDetails", {}).get("videoId")
            if vid and VIDEO_ID_RE.match(vid):
                video_ids.append(vid)
        page_token = pl_data.get("nextPageToken")
        if not page_token:
            break

    videos: list[dict[str, Any]] = []
    for i in range(0, len(video_ids), 50):
        chunk = video_ids[i : i + 50]
        v_params = urllib.parse.urlencode(
            {"part": "snippet,contentDetails,statistics", "id": ",".join(chunk), "key": api_key}
        )
        v_data = json.loads(http_get_text(f"https://www.googleapis.com/youtube/v3/videos?{v_params}"))
        for item in v_data.get("items") or []:
            vid = item.get("id", "")
            sn = item.get("snippet", {})
            st = item.get("statistics", {})
            cd = item.get("contentDetails", {})
            dur_s, dur_fmt = parse_iso_duration(cd.get("duration"))
            title = sn.get("title", "")
            is_short = bool((dur_s is not None and dur_s <= 60) or "#short" in title.lower())
            thumbs = sn.get("thumbnails") or {}
            thumb = (
                (thumbs.get("maxres") or thumbs.get("standard") or thumbs.get("high") or {}).get("url")
                or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
            )
            norm = normalize_video(
                {
                    "id": vid,
                    "title": title,
                    "published": sn.get("publishedAt", ""),
                    "updated": sn.get("publishedAt", ""),
                    "url": f"https://www.youtube.com/shorts/{vid}" if is_short else f"https://www.youtube.com/watch?v={vid}",
                    "isShort": is_short,
                    "thumbnail": thumb,
                    "description": sn.get("description", ""),
                    "durationSeconds": dur_s,
                    "duration": dur_fmt,
                    "views": int(st.get("viewCount") or 0),
                    "likes": int(st.get("likeCount") or 0),
                }
            )
            if norm:
                videos.append(norm)
    return videos, channel_patch


def load_existing_snapshot() -> dict[str, Any]:
    if not DATA_FILE.exists():
        return {"channel": dict(DEFAULT_CHANNEL), "videos": []}
    try:
        return json.loads(DATA_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"channel": dict(DEFAULT_CHANNEL), "videos": []}


def merge_videos(existing: list[dict[str, Any]], live: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_id: dict[str, dict[str, Any]] = {}
    for item in existing:
        if isinstance(item, dict) and VIDEO_ID_RE.match(str(item.get("id", ""))):
            by_id[item["id"]] = item
    for item in live:
        vid = item["id"]
        prev = by_id.get(vid, {})
        merged = dict(item)
        # Preserve enriched duration if live RSS doesn't include it
        if merged.get("durationSeconds") is None and prev.get("durationSeconds") is not None:
            merged["durationSeconds"] = prev["durationSeconds"]
            merged["duration"] = prev.get("duration")
        # Keep highest known view/like count if RSS lags temporarily
        merged["views"] = max(int(merged.get("views") or 0), int(prev.get("views") or 0))
        merged["likes"] = max(int(merged.get("likes") or 0), int(prev.get("likes") or 0))
        by_id[vid] = merged
    result = list(by_id.values())
    result.sort(key=lambda v: v.get("published", ""), reverse=True)
    return result


def build_payload(prefer_api: bool = True) -> dict[str, Any]:
    snapshot = load_existing_snapshot()
    existing_videos = snapshot.get("videos") if isinstance(snapshot.get("videos"), list) else []
    channel = dict(DEFAULT_CHANNEL)
    if isinstance(snapshot.get("channel"), dict):
        channel.update({k: v for k, v in snapshot["channel"].items() if v is not None})

    api_key = os.environ.get("YOUTUBE_API_KEY", "").strip()
    source = "snapshot"
    live_videos: list[dict[str, Any]] = []
    errors: list[str] = []

    if prefer_api and api_key:
        try:
            live_videos, patch = fetch_api_videos(api_key)
            channel.update({k: v for k, v in patch.items() if v is not None})
            source = "youtube-data-api-v3"
        except Exception as exc:
            errors.append(f"Data API fallback to RSS: {exc}")

    if source == "snapshot":
        try:
            live_videos, patch = fetch_rss_videos()
            if patch.get("name"):
                channel["name"] = patch["name"]
            source = "youtube-rss"
        except (urllib.error.URLError, ET.ParseError, OSError) as exc:
            errors.append(f"RSS fetch failed: {exc}")

    videos = merge_videos(existing_videos, live_videos) if live_videos else existing_videos
    channel["videoCount"] = max(len(videos), int(channel.get("videoCount") or 0)) if videos else channel.get("videoCount")

    series_map: dict[str, int] = {}
    genre_map: dict[str, int] = {}
    for v in videos:
        if v.get("series"):
            series_map[v["series"]] = series_map.get(v["series"], 0) + 1
        for g in v.get("genres") or []:
            genre_map[g] = genre_map.get(g, 0) + 1

    return {
        "schemaVersion": 1,
        "source": source,
        "syncedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "syncIntervalSeconds": 300,
        "channel": channel,
        "stats": {
            "totalEpisodes": len(videos),
            "seriesCount": len(series_map),
            "genres": genre_map,
            "series": series_map,
        },
        "warnings": errors,
        "videos": videos,
    }


def main() -> int:
    payload = build_payload(prefer_api=True)
    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    existing = load_existing_snapshot()

    # Compare content without syncedAt so GitHub Actions commits only on real changes
    old_cmp = json.dumps(existing.get("videos", []), sort_keys=True, ensure_ascii=False)
    new_cmp = json.dumps(payload.get("videos", []), sort_keys=True, ensure_ascii=False)
    changed = old_cmp != new_cmp or not DATA_FILE.exists()

    if changed or "--force" in sys.argv:
        tmp = DATA_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        tmp.replace(DATA_FILE)
        print(
            f"[OK] Synced {len(payload['videos'])} videos via {payload['source']} -> {DATA_FILE} "
            f"(changed={changed})"
        )
    else:
        print(f"[NOOP] No new videos found via {payload['source']} ({len(payload['videos'])} total)")

    if payload.get("warnings"):
        for w in payload["warnings"]:
            print(f"[WARN] {w}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
