# RaatNama FM — Auto-Syncing YouTube Channel Site

Official late-night listening room for **RaatNama** (`@RaatNamaFM` · `UCpBFX70mq-c8Nb0YUYtJ7lQ`).

Upload a video on YouTube — the site automatically pulls it in, extracts clickable chapters, groups multi-part series, tags genres, and updates live with **zero manual editing**.

## How Auto-Sync Works

1. **Instant Live Sync (Vercel / Serverless — zero API key)**
   - `api/videos.js` fetches YouTube's official public RSS feed (`https://www.youtube.com/feeds/videos.xml?channel_id=UCpBFX70mq-c8Nb0YUYtJ7lQ`) and caches it on the edge for 5 minutes (`s-maxage=300`).
   - Visitors' browsers also re-check `/api/videos` silently every 5 minutes and show a subtle notification when a new episode lands.
   - Merges live results with `data/videos.json` so episodes older than RSS's 15-item limit stay preserved.

2. **GitHub Actions Fallback (for static hosts like GitHub Pages / Netlify)**
   - `.github/workflows/sync-videos.yml` runs `scripts/sync_youtube.py` every 30 minutes and auto-commits `data/videos.json` only when a new video is uploaded.

3. **Optional YouTube Data API v3 Upgrade**
   - Want unlimited history (>15 videos fetched live), exact video durations, live view/like counts, and subscriber counts?
   - Add a `YOUTUBE_API_KEY` environment variable in Vercel (and/or GitHub Repository Secrets). Zero code changes needed!

## Features

- **Broadcast Theater Player** — Privacy-enhanced `youtube-nocookie.com` IFrame player with ambient glow and poster click-to-play.
- **Clickable Chapter Cues** — Auto-parses timestamps (`0:00`, `1:29`, etc.) from YouTube descriptions so listeners can jump straight to any scene.
- **Late-Night Controls** — Sleep timer (`10 / 20 / 30 / 60 min`), **Lights Off** cinema dimmer, **Auto-next** episode playback, and watched/resume memory via `localStorage`.
- **Series & Genre Auto-Organization** — Detects series names (`| Aakhiri Station Ep 1 |`), episode numbers, finale badges, and genres (`Horror`, `Suspense`, `Love & Drama`, `Sci-Fi`, `Shorts`) automatically.
- **Search, Filter & Sort** — Instant filtering across titles, series, descriptions, hashtags, and chapter cues.
- **Live Sync Diagnostics Drawer** — Inspect feed source, channel ID, episode count, last sync timestamp, RSS URL copy button, and manual "Sync now" button.
- **Zero npm dependencies** — Pure HTML/CSS/JS + Node 18 serverless functions + Python stdlib syncer.

## Local Preview

```bash
# Sync latest videos into data/videos.json
python scripts/sync_youtube.py --force

# Run local server with live /api/videos endpoint
python scripts/dev_server.py 4173
```

Open `http://localhost:4173`.

## Deploy to Vercel (via GitHub Repo)

1. Push this folder to a GitHub repository.
2. Import the repository on [Vercel](https://vercel.com/new) (Framework Preset: **Other**, no build command needed).
3. Deploy — `/api/videos` runs live automatically!
4. *(Optional)* Add `YOUTUBE_API_KEY` in **Project Settings → Environment Variables** for full archive + live view/duration stats.
