/**
 * RaatNama FM — Live Auto-Sync API (Vercel Serverless Function)
 * Zero npm dependencies. Works on Node 18+.
 *
 * - Default mode: fetches YouTube's official Atom/RSS feed live (no API key needed)
 * - Optional upgrade: set YOUTUBE_API_KEY env var to pull full upload history,
 *   exact video durations, live view/like counts, and subscriber counts.
 * - Always merges with data/videos.json so episodes beyond RSS's 15-item cap stay preserved.
 */

const fs = require('node:fs');
const path = require('node:path');

const CHANNEL_ID = process.env.YOUTUBE_CHANNEL_ID || 'UCpBFX70mq-c8Nb0YUYtJ7lQ';
const CHANNEL_HANDLE = process.env.YOUTUBE_CHANNEL_HANDLE || '@RaatNamaFM';
const RSS_URL = `https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_ID}`;
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const CHAPTER_RE = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*(?:[-–—|:]\s*)?(.+?)\s*$/;
const SERIES_PIPE_RE = /\|\s*([^|]+?)\s*(?:Ep(?:isode)?\.?\s*(\d+))?\s*(?:\(([^)]+)\))?\s*\|/i;
const EP_INLINE_RE = /\b(?:Ep(?:isode)?\.?|Part)\s*(\d+)\b/i;
const HASHTAG_RE = /#([A-Za-z0-9_\u0900-\u097F]+)/g;
const ISO_DUR_RE = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/;

const DEFAULT_CHANNEL = {
  id: CHANNEL_ID,
  handle: CHANNEL_HANDLE,
  name: 'RaatNama',
  nameHindi: 'रात नामा',
  tagline: 'Jahan Raat Shuru Hoti Hai, Wahan Kahaniyan Jaagti Hain.',
  description:
    'Late-night Hindi audio storytelling — horror, suspense, crime thriller, emotional love stories, aur sci-fi mysteries.',
  url: `https://www.youtube.com/${CHANNEL_HANDLE}`,
  channelUrl: `https://www.youtube.com/channel/${CHANNEL_ID}`,
  subscribeUrl: `https://www.youtube.com/${CHANNEL_HANDLE}?sub_confirmation=1`,
  rssUrl: RSS_URL,
  avatar: '/assets/avatar.jpg',
  avatarRemote:
    'https://yt3.googleusercontent.com/9rv1spoYpcFxACmmS93lzkZ8h1rxncv-9pWy-oyc0f50wfcKwYOHPFMAhgyUW7wzgWDoYa2b=s900-c-k-c0x00ffffff-no-rj',
  subscriberCount: null,
  totalViews: null,
  videoCount: null,
};

const GENRE_RULES = [
  ['Horror', ['horror', 'darawni', 'paranormal', 'ghost', 'bhoot', 'khauf', 'khaufnaak', 'scary', 'haunted', 'bhutiya', 'chudail', 'rooh']],
  ['Suspense', ['suspense', 'thriller', 'crime', 'mystery', 'raaz', 'murder', 'detective', 'twist', 'police']],
  ['Love & Drama', ['love story', 'emotional', 'pyar', 'pyaar', 'ishq', 'romance', 'rishte', "maa's", 'dard']],
  ['Sci-Fi', ['sci-fi', 'scifi', 'alien', 'spaceship', 'time travel', 'parallel world', 'dimension', 'portal', 'robot', 'future city']],
];

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function decodeEntities(str) {
  if (!str) return '';
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function getTagText(block, tagName) {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = block.match(re);
  return m ? decodeEntities(m[1].trim()) : '';
}

function getAttr(block, tagName, attrName, mustMatch = '') {
  const re = new RegExp(`<${tagName}\\s+([^>]*?)(?:\\/)?>`, 'gi');
  let m;
  while ((m = re.exec(block)) !== null) {
    const attrs = m[1];
    if (mustMatch && !attrs.includes(mustMatch)) continue;
    const am = attrs.match(new RegExp(`${attrName}=["']([^"']+)["']`, 'i'));
    if (am) return decodeEntities(am[1]);
  }
  return '';
}

function parseChapters(description) {
  const chapters = [];
  const seen = new Set();
  for (const raw of (description || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(CHAPTER_RE);
    if (!m) continue;
    const h = parseInt(m[1] || '0', 10);
    const min = parseInt(m[2], 10);
    const sec = parseInt(m[3], 10);
    if (sec >= 60 || (h > 0 && min >= 60)) continue;
    const total = h * 3600 + min * 60 + sec;
    if (seen.has(total)) continue;
    const title = m[4].replace(/^[\s\-–—|:]+|[\s\-–—|:]+$/g, '');
    if (!title) continue;
    seen.add(total);
    const time = h ? `${h}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${min}:${String(sec).padStart(2, '0')}`;
    chapters.push({ time, seconds: total, title });
  }
  return chapters;
}

function parseIsoDuration(iso) {
  if (!iso) return [null, null];
  const m = iso.match(ISO_DUR_RE);
  if (!m) return [null, null];
  const h = parseInt(m[1] || '0', 10);
  const min = parseInt(m[2] || '0', 10);
  const sec = parseInt(m[3] || '0', 10);
  const total = h * 3600 + min * 60 + sec;
  const fmt = h ? `${h}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${min}:${String(sec).padStart(2, '0')}`;
  return [total, fmt];
}

function extractStoryMeta(title, description, isShort) {
  const cleanTitle = (title || '').trim();
  let displayTitle = cleanTitle;
  let series = null;
  let episode = null;
  let episodeLabel = null;

  const pipeMatch = cleanTitle.match(SERIES_PIPE_RE);
  if (pipeMatch) {
    const candSeries = pipeMatch[1].trim();
    const epNum = pipeMatch[2];
    const paren = (pipeMatch[3] || '').trim();
    if (epNum) {
      series = candSeries;
      episode = parseInt(epNum, 10);
      episodeLabel = `Ep ${episode}${paren ? ` · ${paren}` : ''}`;
    } else if (/station|story|kahani|season|series/i.test(candSeries)) {
      series = candSeries;
    }
    const stripped = (cleanTitle.slice(0, pipeMatch.index) + cleanTitle.slice(pipeMatch.index + pipeMatch[0].length))
      .replace(/^[\s|\-–—]+|[\s|\-–—]+$/g, '');
    if (stripped) displayTitle = stripped;
  }

  if (episode === null) {
    const inline = cleanTitle.match(EP_INLINE_RE);
    if (inline) {
      episode = parseInt(inline[1], 10);
      episodeLabel = `Ep ${episode}`;
    }
  }

  const hashtags = [];
  const seenTags = new Set();
  const combined = `${cleanTitle}\n${description}`;
  let hm;
  HASHTAG_RE.lastIndex = 0;
  while ((hm = HASHTAG_RE.exec(combined)) !== null) {
    const tag = hm[1];
    const key = tag.toLowerCase();
    if (!seenTags.has(key)) {
      seenTags.add(key);
      hashtags.push(tag);
    }
  }

  const filteredDesc = (description || '')
    .split(/\r?\n/)
    .filter((ln) => {
      const low = ln.toLowerCase();
      return !['kis genre ki chahiye', 'welcome to raat nama', 'welcome back to raat nama', 'subscribe karo', 'bell icon'].some((p) => low.includes(p));
    })
    .join(' ');
  const hay = `${cleanTitle} ${filteredDesc}`.toLowerCase();
  const hayNoDash = hay.replace(/-/g, '');
  const genres = [];
  if (isShort) genres.push('Shorts');
  for (const [label, keywords] of GENRE_RULES) {
    const matched = keywords.some((kw) => {
      const re = new RegExp(`\\b${escapeRegExp(kw)}\\b`, 'i');
      if (re.test(hay)) return true;
      if (label === 'Sci-Fi') return false;
      return hayNoDash.includes(kw.replace(/\s+/g, ''));
    });
    if (matched) genres.push(label);
  }
  if (!genres.length) genres.push('Audio Story');

  let summary = '';
  for (const rawPara of (description || '').replace(/\r\n/g, '\n').split(/\n\s*\n/)) {
    const para = rawPara.trim();
    if (!para) continue;
    const low = para.toLowerCase();
    if (
      low.startsWith('⏱') ||
      low.startsWith('chapters') ||
      low.startsWith('🎧') ||
      low.startsWith('best experienced') ||
      low.startsWith('#') ||
      low.startsWith('welcome back to raat nama') ||
      low.startsWith('welcome to raat nama') ||
      low.startsWith('agar is finale') ||
      low.startsWith('agar ye kahani') ||
      low.startsWith('subscribe karo')
    ) {
      continue;
    }
    if (CHAPTER_RE.test(para.split('\n')[0].trim())) continue;
    summary = para.replace(/\s+/g, ' ');
    break;
  }
  if (summary.length > 220) {
    summary = summary.slice(0, 217).replace(/\s+\S*$/, '') + '...';
  }

  return {
    displayTitle,
    series,
    episode,
    episodeLabel,
    isFinale: /\bfinale\b/i.test(cleanTitle),
    genres,
    hashtags: hashtags.slice(0, 12),
    summary,
  };
}

function normalizeVideo(raw) {
  const id = String(raw.id || '').trim();
  if (!VIDEO_ID_RE.test(id)) return null;
  const title = String(raw.title || 'Untitled Story').trim();
  const description = String(raw.description || '').trim();
  const url = String(raw.url || `https://www.youtube.com/watch?v=${id}`).trim();
  const isShort = Boolean(raw.isShort || url.includes('/shorts/'));
  const published = String(raw.published || '').trim();
  const updated = String(raw.updated || published).trim();
  const story = extractStoryMeta(title, description, isShort);

  return {
    id,
    title,
    displayTitle: story.displayTitle,
    published,
    updated,
    url,
    embedUrl: `https://www.youtube-nocookie.com/embed/${id}`,
    isShort,
    thumbnail: `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`,
    thumbnailFallback: String(raw.thumbnail || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`),
    description,
    summary: story.summary,
    series: story.series,
    episode: story.episode,
    episodeLabel: story.episodeLabel,
    isFinale: story.isFinale,
    genres: story.genres,
    hashtags: story.hashtags,
    chapters: Array.isArray(raw.chapters) ? raw.chapters : parseChapters(description),
    durationSeconds: raw.durationSeconds ?? null,
    duration: raw.duration ?? null,
    views: Number(raw.views || 0),
    likes: Number(raw.likes || 0),
  };
}

function loadSnapshot() {
  const candidates = [
    path.join(process.cwd(), 'data', 'videos.json'),
    path.join(__dirname, '..', 'data', 'videos.json'),
  ];
  for (const file of candidates) {
    try {
      if (fs.existsSync(file)) {
        return JSON.parse(fs.readFileSync(file, 'utf-8'));
      }
    } catch {
      // Ignore corrupt/missing snapshot gracefully
    }
  }
  return { channel: { ...DEFAULT_CHANNEL }, videos: [] };
}

async function fetchText(url, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'RaatNamaFM-AutoSync/1.0 (+https://www.youtube.com/@RaatNamaFM)',
        Accept: 'application/atom+xml, application/json, text/xml;q=0.9, */*;q=0.8',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRssVideos() {
  const xml = await fetchText(RSS_URL);
  const channelTitle = getTagText(xml.split('<entry')[0] || xml, 'title') || 'RaatNama';
  const entryMatches = xml.match(/<entry>[\s\S]*?<\/entry>/gi) || [];
  const videos = [];

  for (const entry of entryMatches) {
    const id = getTagText(entry, 'yt:videoId');
    const title = getTagText(entry, 'title');
    const published = getTagText(entry, 'published');
    const updated = getTagText(entry, 'updated');
    const href = getAttr(entry, 'link', 'href', 'alternate') || `https://www.youtube.com/watch?v=${id}`;
    const desc = getTagText(entry, 'media:description');
    const thumb = getAttr(entry, 'media:thumbnail', 'url');
    const views = Number(getAttr(entry, 'media:statistics', 'views') || 0);
    const likes = Number(getAttr(entry, 'media:starRating', 'count') || 0);
    const norm = normalizeVideo({ id, title, published, updated, url: href, description: desc, thumbnail: thumb, views, likes });
    if (norm) videos.push(norm);
  }
  return { videos, channelPatch: { name: channelTitle } };
}

async function fetchApiVideos(apiKey) {
  const chUrl = `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&id=${CHANNEL_ID}&key=${encodeURIComponent(apiKey)}`;
  const chData = JSON.parse(await fetchText(chUrl));
  const ch = (chData.items || [])[0];
  if (!ch) throw new Error('Channel not found via YouTube Data API v3');
  const uploadsId = ch.contentDetails.relatedPlaylists.uploads;
  const st = ch.statistics || {};
  const sn = ch.snippet || {};

  const channelPatch = {
    name: sn.title || DEFAULT_CHANNEL.name,
    description: sn.description || DEFAULT_CHANNEL.description,
    subscriberCount: st.subscriberCount !== undefined ? Number(st.subscriberCount) : null,
    totalViews: st.viewCount !== undefined ? Number(st.viewCount) : null,
    videoCount: st.videoCount !== undefined ? Number(st.videoCount) : null,
  };

  const videoIds = [];
  let pageToken = '';
  for (let i = 0; i < 10; i++) {
    const q = new URLSearchParams({
      part: 'contentDetails',
      playlistId: uploadsId,
      maxResults: '50',
      key: apiKey,
    });
    if (pageToken) q.set('pageToken', pageToken);
    const plData = JSON.parse(await fetchText(`https://www.googleapis.com/youtube/v3/playlistItems?${q}`));
    for (const item of plData.items || []) {
      const vid = item?.contentDetails?.videoId;
      if (vid && VIDEO_ID_RE.test(vid)) videoIds.push(vid);
    }
    pageToken = plData.nextPageToken || '';
    if (!pageToken) break;
  }

  const videos = [];
  for (let i = 0; i < videoIds.length; i += 50) {
    const chunk = videoIds.slice(i, i + 50);
    const q = new URLSearchParams({
      part: 'snippet,contentDetails,statistics',
      id: chunk.join(','),
      key: apiKey,
    });
    const vData = JSON.parse(await fetchText(`https://www.googleapis.com/youtube/v3/videos?${q}`));
    for (const item of vData.items || []) {
      const [durationSeconds, duration] = parseIsoDuration(item?.contentDetails?.duration);
      const vTitle = item?.snippet?.title || '';
      const isShort = Boolean((durationSeconds !== null && durationSeconds <= 60) || /#short/i.test(vTitle));
      const thumbs = item?.snippet?.thumbnails || {};
      const thumb = (thumbs.maxres || thumbs.standard || thumbs.high || {}).url || '';
      const norm = normalizeVideo({
        id: item.id,
        title: vTitle,
        published: item?.snippet?.publishedAt || '',
        updated: item?.snippet?.publishedAt || '',
        url: isShort ? `https://www.youtube.com/shorts/${item.id}` : `https://www.youtube.com/watch?v=${item.id}`,
        isShort,
        thumbnail: thumb,
        description: item?.snippet?.description || '',
        durationSeconds,
        duration,
        views: Number(item?.statistics?.viewCount || 0),
        likes: Number(item?.statistics?.likeCount || 0),
      });
      if (norm) videos.push(norm);
    }
  }
  return { videos, channelPatch };
}

function mergeVideos(existing, live) {
  const byId = new Map();
  for (const item of existing) {
    if (item && VIDEO_ID_RE.test(String(item.id || ''))) byId.set(item.id, item);
  }
  for (const item of live) {
    const prev = byId.get(item.id) || {};
    byId.set(item.id, {
      ...item,
      durationSeconds: item.durationSeconds ?? prev.durationSeconds ?? null,
      duration: item.duration ?? prev.duration ?? null,
      views: Math.max(Number(item.views || 0), Number(prev.views || 0)),
      likes: Math.max(Number(item.likes || 0), Number(prev.likes || 0)),
    });
  }
  return Array.from(byId.values()).sort((a, b) => (b.published || '').localeCompare(a.published || ''));
}

module.exports = async function handler(req, res) {
  const refresh = req?.query?.refresh === '1';
  const snapshot = loadSnapshot();
  const existingVideos = Array.isArray(snapshot.videos) ? snapshot.videos : [];
  const channel = { ...DEFAULT_CHANNEL };
  if (snapshot.channel && typeof snapshot.channel === 'object') {
    for (const [k, v] of Object.entries(snapshot.channel)) {
      if (v !== null && v !== undefined) channel[k] = v;
    }
  }

  let source = 'snapshot';
  let liveVideos = [];
  const warnings = [];
  const apiKey = (process.env.YOUTUBE_API_KEY || '').trim();

  if (apiKey) {
    try {
      const apiRes = await fetchApiVideos(apiKey);
      liveVideos = apiRes.videos;
      Object.assign(channel, Object.fromEntries(Object.entries(apiRes.channelPatch).filter(([, v]) => v !== null && v !== undefined)));
      source = 'youtube-data-api-v3';
    } catch (err) {
      warnings.push(`Data API fallback to RSS: ${err.message}`);
    }
  }

  if (source === 'snapshot') {
    try {
      const rssRes = await fetchRssVideos();
      liveVideos = rssRes.videos;
      if (rssRes.channelPatch.name) channel.name = rssRes.channelPatch.name;
      source = 'youtube-rss';
    } catch (err) {
      warnings.push(`RSS fetch failed: ${err.message}`);
    }
  }

  const videos = liveVideos.length ? mergeVideos(existingVideos, liveVideos) : existingVideos;
  channel.videoCount = videos.length ? Math.max(videos.length, Number(channel.videoCount || 0)) : channel.videoCount;

  const series = {};
  const genres = {};
  for (const v of videos) {
    if (v.series) series[v.series] = (series[v.series] || 0) + 1;
    for (const g of v.genres || []) genres[g] = (genres[g] || 0) + 1;
  }

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader(
    'Cache-Control',
    refresh ? 'no-store, max-age=0' : 'public, s-maxage=300, stale-while-revalidate=900'
  );
  res.status(200).json({
    schemaVersion: 1,
    source,
    syncedAt: new Date().toISOString(),
    syncIntervalSeconds: 300,
    channel,
    stats: {
      totalEpisodes: videos.length,
      seriesCount: Object.keys(series).length,
      genres,
      series,
    },
    warnings,
    videos,
  });
};
