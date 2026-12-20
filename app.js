/**
 * RaatNama FM — Client Application
 * Zero dependencies. Automatically loads snapshot data/videos.json for instant
 * first paint, then syncs live with /api/videos (and polls every 5 minutes).
 */

(() => {
  'use strict';

  const SYNC_INTERVAL_MS = 5 * 60 * 1000;
  const STORAGE_KEYS = {
    watched: 'raatnama_watched_v1',
    autoPlayNext: 'raatnama_autonext_v1',
    lastVideoId: 'raatnama_last_video_v1',
  };
  const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

  const state = {
    payload: null,
    videos: [],
    activeId: null,
    activeGenre: 'All',
    activeSeries: '',
    search: '',
    sort: 'newest',
    isPlaying: false,
    autoPlayNext: readBool(STORAGE_KEYS.autoPlayNext, true),
    watched: readJson(STORAGE_KEYS.watched, {}),
    ytApiReady: false,
    ytApiLoading: false,
    ytPlayer: null,
    playerReady: false,
    pendingStartSeconds: null,
    chapterPollTimer: null,
    syncTimer: null,
    nextSyncAt: Date.now() + SYNC_INTERVAL_MS,
    sleepEndAt: null,
    sleepTimer: null,
    toastTimer: null,
    isSyncing: false,
  };

  const els = {};

  function cacheElements() {
    const ids = [
      'headerSyncDot', 'headerSyncLabel', 'stripSyncDot', 'openSyncDrawer',
      'openSyncDrawerAlt', 'footerSyncBtn', 'closeSyncDrawer', 'syncDrawer',
      'syncBackdrop', 'lightsToggle', 'lightsExitBtn', 'playerFrame',
      'playerPoster', 'posterImg', 'posterBadge', 'ytPlayerMount',
      'playerFallback', 'fallbackWatchLink', 'eqBars', 'playbackStatus',
      'prevEpBtn', 'nextEpBtn', 'sleepSelect', 'sleepCountdown',
      'autoPlayToggle', 'activeSeriesTag', 'activeEpTag', 'activeDate',
      'activeTitle', 'activeSummary', 'primaryPlayBtn', 'primaryPlayLabel',
      'shareEpBtn', 'watchYoutubeLink', 'chapterPanel', 'chapterCount',
      'chapterList', 'activeGenres', 'syncStatusText', 'syncStatsText',
      'istClock', 'refreshNowBtn', 'series', 'seriesGrid', 'episodesSub',
      'searchInput', 'sortSelect', 'genreFilters', 'episodesGrid',
      'emptyState', 'clearFiltersBtn', 'diagSource', 'diagChannelId',
      'diagCount', 'diagLastSync', 'diagNextCheck', 'diagRssInput',
      'copyRssBtn', 'diagWarnings', 'drawerRefreshBtn', 'toast', 'footerYear',
    ];
    for (const id of ids) els[id] = document.getElementById(id);
  }

  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }

  function readBool(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : raw === '1';
    } catch {
      return fallback;
    }
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(url, fallback = 'https://www.youtube.com/@RaatNamaFM') {
    try {
      const parsed = new URL(url, window.location.origin);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : fallback;
    } catch {
      return fallback;
    }
  }

  function showToast(msg, ms = 3200) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, ms);
  }

  function formatDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const diffMs = Date.now() - d.getTime();
    const mins = Math.floor(diffMs / 60000);
    if (mins >= 0 && mins < 2) return 'Just now';
    if (mins >= 2 && mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours >= 1 && hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days === 1) return 'Yesterday';
    if (days >= 2 && days < 7) return `${days}d ago`;
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function formatViews(views) {
    const n = Number(views || 0);
    if (n <= 0) return '';
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M views`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K views`;
    return `${n} view${n === 1 ? '' : 's'}`;
  }

  function formatSourceLabel(source) {
    if (source === 'youtube-data-api-v3') return 'YouTube Data API v3';
    if (source === 'youtube-rss') return 'YouTube Live RSS';
    return 'Cached snapshot';
  }

  function getActiveVideo() {
    return state.videos.find((v) => v.id === state.activeId) || state.videos[0] || null;
  }

  function setThumbnailWithFallback(imgEl, video) {
    if (!imgEl || !video) return;
    const primary = safeUrl(video.thumbnail, '');
    const fallback = safeUrl(video.thumbnailFallback, `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`);
    imgEl.onerror = () => {
      if (imgEl.src !== fallback) {
        imgEl.onerror = null;
        imgEl.src = fallback;
      }
    };
    // YouTube returns a 120x90 grey placeholder when maxresdefault doesn't exist
    imgEl.onload = () => {
      if (imgEl.naturalWidth && imgEl.naturalWidth <= 120 && imgEl.src !== fallback) {
        imgEl.src = fallback;
      }
    };
    imgEl.src = primary || fallback;
    imgEl.alt = video.displayTitle || video.title || 'RaatNama story thumbnail';
  }

  /* ==========================================================================
     Sync Engine (Instant snapshot + Live /api/videos background updates)
     ========================================================================== */

  function setSyncVisual(mode, text) {
    const dots = [els.headerSyncDot, els.stripSyncDot];
    for (const d of dots) {
      if (!d) continue;
      d.classList.remove('syncing', 'snapshot');
      if (mode === 'syncing') d.classList.add('syncing');
      else if (mode === 'snapshot') d.classList.add('snapshot');
    }
    if (els.headerSyncLabel) {
      els.headerSyncLabel.textContent = mode === 'syncing' ? 'Syncing' : 'Live sync';
    }
    if (els.syncStatusText && text) els.syncStatusText.textContent = text;
  }

  async function loadInitialSnapshot() {
    try {
      const res = await fetch('/data/videos.json', { cache: 'no-cache' });
      if (!res.ok) return;
      const data = await res.json();
      applyPayload(data, { isInitial: true });
    } catch {
      // Live API fetch right after will handle loading
    }
  }

  async function syncFromServer({ manual = false } = {}) {
    if (state.isSyncing) return;
    state.isSyncing = true;
    if (els.refreshNowBtn) els.refreshNowBtn.disabled = true;
    if (els.drawerRefreshBtn) els.drawerRefreshBtn.disabled = true;
    setSyncVisual('syncing', 'Checking @RaatNamaFM for new episodes...');

    const prevIds = new Set(state.videos.map((v) => v.id));
    const url = manual ? '/api/videos?refresh=1' : '/api/videos';

    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data.videos)) throw new Error('Invalid payload');

      const newUploads = data.videos.filter((v) => !prevIds.has(v.id));
      applyPayload(data, { isInitial: state.videos.length === 0 });

      if (manual) {
        if (newUploads.length > 0) {
          showToast(`Synced ${newUploads.length} new episode${newUploads.length > 1 ? 's' : ''} from YouTube`);
        } else {
          showToast('Channel is up to date');
        }
      } else if (prevIds.size > 0 && newUploads.length > 0) {
        showToast(`New episode synced: ${newUploads[0].displayTitle || newUploads[0].title}`);
      }
    } catch {
      // Fallback gracefully to static snapshot if API route isn't running (e.g. GitHub Pages)
      if (state.videos.length > 0) {
        setSyncVisual('snapshot', 'Showing latest synced snapshot');
        if (manual) showToast('Live endpoint unavailable; using saved snapshot');
      } else {
        setSyncVisual('snapshot', 'Could not reach YouTube feed right now');
        if (els.activeTitle) els.activeTitle.textContent = 'Unable to load stories';
        if (els.activeSummary) els.activeSummary.textContent = 'Check your connection or open @RaatNamaFM directly on YouTube.';
      }
    } finally {
      state.isSyncing = false;
      state.nextSyncAt = Date.now() + SYNC_INTERVAL_MS;
      if (els.refreshNowBtn) els.refreshNowBtn.disabled = false;
      if (els.drawerRefreshBtn) els.drawerRefreshBtn.disabled = false;
      updateDiagnostics();
    }
  }

  function applyPayload(data, { isInitial = false } = {}) {
    state.payload = data;
    state.videos = Array.isArray(data.videos) ? data.videos : [];

    // Resolve initial active episode from URL ?v= -> localStorage -> newest video
    if (isInitial || !state.activeId || !state.videos.some((v) => v.id === state.activeId)) {
      const params = new URLSearchParams(window.location.search);
      const urlVid = params.get('v');
      const urlT = Number(params.get('t') || 0);
      const lastVid = readJson(STORAGE_KEYS.lastVideoId, null);

      if (urlVid && VIDEO_ID_RE.test(urlVid) && state.videos.some((v) => v.id === urlVid)) {
        state.activeId = urlVid;
        if (urlT > 0) state.pendingStartSeconds = Math.floor(urlT);
      } else if (lastVid && state.videos.some((v) => v.id === lastVid)) {
        state.activeId = lastVid;
      } else if (state.videos.length) {
        state.activeId = state.videos[0].id;
      }
    }

    const src = data.source || 'snapshot';
    const dotMode = src === 'snapshot' ? 'snapshot' : 'live';
    const label = `Synced via ${formatSourceLabel(src)}`;
    setSyncVisual(dotMode, label);

    const seriesCount = data.stats?.seriesCount ?? countSeries().length;
    if (els.syncStatsText) {
      const epText = `${state.videos.length} episode${state.videos.length === 1 ? '' : 's'}`;
      const srText = seriesCount ? ` · ${seriesCount} series` : '';
      els.syncStatsText.textContent = `${epText}${srText}`;
    }

    injectDynamicJsonLd();
    renderAll();
    updateDiagnostics();
  }

  function injectDynamicJsonLd() {
    const existing = document.getElementById('dynamic-itemlist-jsonld');
    if (existing) existing.remove();
    if (!state.videos.length) return;

    const ld = {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      itemListElement: state.videos.slice(0, 20).map((v, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        item: {
          '@type': 'VideoObject',
          name: v.title,
          description: v.summary || v.title,
          thumbnailUrl: [v.thumbnail, v.thumbnailFallback],
          uploadDate: v.published,
          embedUrl: v.embedUrl,
          url: v.url,
        },
      })),
    };
    const script = document.createElement('script');
    script.id = 'dynamic-itemlist-jsonld';
    script.type = 'application/ld+json';
    script.textContent = JSON.stringify(ld);
    document.head.appendChild(script);
  }

  function updateDiagnostics() {
    const data = state.payload;
    if (els.diagSource) els.diagSource.textContent = data ? formatSourceLabel(data.source) : '—';
    if (els.diagChannelId) els.diagChannelId.textContent = data?.channel?.id || 'UCpBFX70mq-c8Nb0YUYtJ7lQ';
    if (els.diagCount) els.diagCount.textContent = String(state.videos.length);
    if (els.diagLastSync) {
      els.diagLastSync.textContent = data?.syncedAt ? `${formatDate(data.syncedAt)} (${new Date(data.syncedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })})` : '—';
    }
    if (els.diagRssInput && data?.channel?.rssUrl) els.diagRssInput.value = data.channel.rssUrl;

    const warnings = data?.warnings || [];
    if (els.diagWarnings) {
      if (warnings.length) {
        els.diagWarnings.hidden = false;
        els.diagWarnings.innerHTML = warnings.map((w) => `<div>${escapeHtml(w)}</div>`).join('');
      } else {
        els.diagWarnings.hidden = true;
        els.diagWarnings.innerHTML = '';
      }
    }
  }

  /* ==========================================================================
     Rendering
     ========================================================================== */

  function renderAll() {
    renderStage();
    renderSeries();
    renderGenreFilters();
    renderEpisodes();
  }

  function renderStage() {
    const video = getActiveVideo();
    if (!video) return;

    // Poster (visible until user clicks Play)
    if (!state.ytPlayer || !state.playerReady || els.ytPlayerMount.hidden) {
      setThumbnailWithFallback(els.posterImg, video);
      els.playerPoster.setAttribute('aria-label', `Play ${video.displayTitle || video.title}`);
      els.posterBadge.hidden = true;
    }

    // Story deck metadata
    if (video.series) {
      els.activeSeriesTag.textContent = video.series;
      els.activeSeriesTag.hidden = false;
    } else {
      els.activeSeriesTag.hidden = true;
    }

    if (video.episodeLabel) {
      els.activeEpTag.textContent = video.episodeLabel;
      els.activeEpTag.hidden = false;
    } else {
      els.activeEpTag.hidden = true;
    }

    const metaBits = [formatDate(video.published), formatViews(video.views)].filter(Boolean);
    els.activeDate.textContent = metaBits.join(' · ');
    els.activeTitle.textContent = video.displayTitle || video.title;
    els.activeSummary.textContent = video.summary || 'Headphones lagao aur suno @RaatNamaFM ki ye kahani.';
    els.watchYoutubeLink.href = safeUrl(video.url);
    els.fallbackWatchLink.href = safeUrl(video.url);

    // Genre chips
    els.activeGenres.innerHTML = (video.genres || [])
      .map((g) => `<span class="genre-chip">${escapeHtml(g)}</span>`)
      .join('');

    // Chapters rail
    const chapters = Array.isArray(video.chapters) ? video.chapters : [];
    if (chapters.length) {
      els.chapterPanel.hidden = false;
      els.chapterCount.textContent = `${chapters.length} cues`;
      els.chapterList.innerHTML = chapters
        .map(
          (ch, idx) => `
          <li>
            <button type="button" class="chapter-btn${idx === 0 ? ' active' : ''}" data-seconds="${Number(ch.seconds) || 0}">
              <span class="chapter-time">${escapeHtml(ch.time)}</span>
              <span>${escapeHtml(ch.title)}</span>
            </button>
          </li>`
        )
        .join('');
    } else {
      els.chapterPanel.hidden = true;
      els.chapterList.innerHTML = '';
    }

    // Prev / Next enablement
    const idx = state.videos.findIndex((v) => v.id === video.id);
    els.prevEpBtn.disabled = idx <= 0;
    els.nextEpBtn.disabled = idx === -1 || idx >= state.videos.length - 1;
    els.primaryPlayLabel.textContent = state.isPlaying ? 'Pause story' : 'Play story';
    els.autoPlayToggle.setAttribute('aria-pressed', String(state.autoPlayNext));
  }

  function countSeries() {
    const map = new Map();
    for (const v of state.videos) {
      if (!v.series) continue;
      if (!map.has(v.series)) map.set(v.series, []);
      map.get(v.series).push(v);
    }
    return Array.from(map.entries()).map(([name, eps]) => {
      const sorted = [...eps].sort((a, b) => (a.episode || 999) - (b.episode || 999));
      return { name, episodes: sorted, first: sorted[0], latest: eps[0] };
    });
  }

  function renderSeries() {
    const groups = countSeries();
    if (!groups.length) {
      els.series.hidden = true;
      return;
    }
    els.series.hidden = false;
    els.seriesGrid.innerHTML = groups
      .map((g) => {
        const count = g.episodes.length;
        const hasFinale = g.episodes.some((e) => e.isFinale);
        const subtitle = `${count} episode${count === 1 ? '' : 's'}${hasFinale ? ' · Complete' : ' · Ongoing'}`;
        return `
          <button type="button" class="series-card" data-play-video="${escapeHtml(g.first.id)}">
            <img class="series-thumb" src="${escapeHtml(safeUrl(g.first.thumbnailFallback || g.first.thumbnail))}" alt="${escapeHtml(g.name)}" loading="lazy">
            <div class="series-info">
              <h3>${escapeHtml(g.name)}</h3>
              <p>${escapeHtml(subtitle)}</p>
              <span class="series-action">Start Ep ${escapeHtml(g.first.episode ?? 1)}</span>
            </div>
          </button>
        `;
      })
      .join('');
  }

  function renderGenreFilters() {
    const genres = new Set(['All']);
    for (const v of state.videos) {
      for (const g of v.genres || []) genres.add(g);
    }
    const list = Array.from(genres);
    els.genreFilters.innerHTML = list
      .map(
        (g) => `
        <button type="button" class="filter-pill" role="tab" aria-selected="${g === state.activeGenre}" data-genre="${escapeHtml(g)}">
          ${escapeHtml(g)}
        </button>`
      )
      .join('');
  }

  function getFilteredVideos() {
    const q = state.search.trim().toLowerCase();
    const list = state.videos.filter((v) => {
      if (state.activeGenre !== 'All' && !(v.genres || []).includes(state.activeGenre)) return false;
      if (state.activeSeries && v.series !== state.activeSeries) return false;
      if (!q) return true;
      const chapText = (v.chapters || []).map((c) => c.title).join(' ');
      const hay = `${v.title} ${v.series || ''} ${v.description} ${(v.hashtags || []).join(' ')} ${chapText}`.toLowerCase();
      return hay.includes(q);
    });

    if (state.sort === 'oldest') {
      list.sort((a, b) => (a.published || '').localeCompare(b.published || ''));
    } else if (state.sort === 'episode') {
      list.sort((a, b) => {
        const sCmp = (a.series || 'zzz').localeCompare(b.series || 'zzz');
        if (sCmp !== 0) return sCmp;
        return (a.episode ?? 9999) - (b.episode ?? 9999);
      });
    } else {
      list.sort((a, b) => (b.published || '').localeCompare(a.published || ''));
    }
    return list;
  }

  function renderEpisodes() {
    const list = getFilteredVideos();
    els.episodesSub.textContent =
      list.length === state.videos.length
        ? `${state.videos.length} episode${state.videos.length === 1 ? '' : 's'} synced automatically from @RaatNamaFM.`
        : `Showing ${list.length} of ${state.videos.length} episodes.`;

    if (!list.length) {
      els.episodesGrid.innerHTML = '';
      els.emptyState.hidden = false;
      return;
    }

    els.emptyState.hidden = true;
    els.episodesGrid.innerHTML = list
      .map((v) => {
        const isActive = v.id === state.activeId;
        const isWatched = Boolean(state.watched[v.id]);
        const metaParts = [
          isActive ? '<span class="ep-playing-pill">Selected</span>' : '',
          v.episodeLabel ? `<span class="ep-tag-inline">${escapeHtml(v.episodeLabel)}</span>` : '',
          v.series ? `<span class="ep-series">${escapeHtml(v.series)}</span>` : '',
          `<span>${escapeHtml(formatDate(v.published))}</span>`,
          v.views > 0 ? `<span>${escapeHtml(formatViews(v.views))}</span>` : '',
          v.chapters?.length ? `<span>${v.chapters.length} chapters</span>` : '',
          isWatched ? `<span class="ep-watched">Listened</span>` : '',
        ].filter(Boolean);

        return `
          <button type="button" class="ep-card${isActive ? ' is-active' : ''}" data-play-video="${escapeHtml(v.id)}">
            <div class="ep-media">
              <img src="${escapeHtml(safeUrl(v.thumbnailFallback || v.thumbnail))}" alt="${escapeHtml(v.displayTitle || v.title)}" loading="lazy">
              ${v.duration ? `<span class="ep-media-duration mono">${escapeHtml(v.duration)}</span>` : ''}
            </div>
            <div class="ep-body">
              <div class="ep-meta-line">${metaParts.join('')}</div>
              <h3 class="ep-title">${escapeHtml(v.displayTitle || v.title)}</h3>
              <p class="ep-desc">${escapeHtml(v.summary || v.description)}</p>
            </div>
          </button>
        `;
      })
      .join('');

    // Upgrade card thumbnails cleanly to maxresdefault if available
    els.episodesGrid.querySelectorAll('.ep-card').forEach((card) => {
      const vid = card.dataset.playVideo;
      const v = state.videos.find((item) => item.id === vid);
      const img = card.querySelector('img');
      if (v && img) setThumbnailWithFallback(img, v);
    });
  }

  /* ==========================================================================
     YouTube IFrame Player API Integration
     ========================================================================== */

  function ensureYtApi() {
    if (state.ytApiReady && window.YT?.Player) return Promise.resolve();
    if (state.ytApiLoading) {
      return new Promise((resolve) => {
        const prev = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = () => {
          if (typeof prev === 'function') prev();
          state.ytApiReady = true;
          resolve();
        };
      });
    }
    state.ytApiLoading = true;
    return new Promise((resolve) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        if (typeof prev === 'function') prev();
        state.ytApiReady = true;
        resolve();
      };
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      document.head.appendChild(tag);
    });
  }

  async function startVideo(videoId, startSeconds = 0, { scrollToStage = false } = {}) {
    if (!videoId || !VIDEO_ID_RE.test(videoId)) return;
    const video = state.videos.find((v) => v.id === videoId);
    if (!video) return;

    state.activeId = videoId;
    state.pendingStartSeconds = startSeconds > 0 ? startSeconds : 0;
    writeJson(STORAGE_KEYS.lastVideoId, videoId);
    els.playerFallback.hidden = true;
    els.playerPoster.hidden = true;
    els.ytPlayerMount.hidden = false;

    if (scrollToStage) {
      document.getElementById('stage').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    renderStage();
    renderEpisodes();
    setPlaybackState(true, 'Connecting to player...');

    try {
      await ensureYtApi();
    } catch {
      els.ytPlayerMount.hidden = true;
      els.playerFallback.hidden = false;
      return;
    }

    if (state.ytPlayer && state.playerReady) {
      state.ytPlayer.loadVideoById({ videoId, startSeconds: state.pendingStartSeconds || 0 });
      return;
    }

    // Create privacy-enhanced YouTube player mount
    els.ytPlayerMount.innerHTML = '<div id="ytInner"></div>';
    state.ytPlayer = new window.YT.Player('ytInner', {
      videoId,
      host: 'https://www.youtube-nocookie.com',
      playerVars: {
        autoplay: 1,
        rel: 0,
        modestbranding: 1,
        playsinline: 1,
        start: state.pendingStartSeconds || 0,
      },
      events: {
        onReady: () => {
          state.playerReady = true;
          startChapterTracking();
        },
        onStateChange: handlePlayerStateChange,
        onError: () => {
          els.ytPlayerMount.hidden = true;
          els.playerFallback.hidden = false;
          setPlaybackState(false, 'Embed blocked — watch on YouTube');
        },
      },
    });
  }

  function handlePlayerStateChange(event) {
    const YTState = window.YT?.PlayerState;
    if (!YTState) return;

    if (event.data === YTState.PLAYING) {
      setPlaybackState(true, 'Now playing');
      startChapterTracking();
    } else if (event.data === YTState.PAUSED) {
      setPlaybackState(false, 'Paused');
    } else if (event.data === YTState.BUFFERING) {
      setPlaybackState(true, 'Buffering...');
    } else if (event.data === YTState.ENDED) {
      markWatched(state.activeId);
      setPlaybackState(false, 'Episode finished');
      if (state.autoPlayNext) {
        const next = getAdjacentVideo(1);
        if (next) {
          showToast(`Playing next: ${next.displayTitle || next.title}`);
          startVideo(next.id, 0);
        }
      }
    }
  }

  function setPlaybackState(playing, label) {
    state.isPlaying = playing;
    els.playerFrame.classList.toggle('is-playing', playing);
    els.eqBars.classList.toggle('active', playing);
    if (label) els.playbackStatus.textContent = label;
    els.primaryPlayLabel.textContent = playing ? 'Pause story' : 'Play story';
  }

  function togglePlayPause() {
    const video = getActiveVideo();
    if (!video) return;
    if (!state.ytPlayer || !state.playerReady || els.ytPlayerMount.hidden) {
      startVideo(video.id, state.pendingStartSeconds || 0);
      return;
    }
    if (state.isPlaying) state.ytPlayer.pauseVideo();
    else state.ytPlayer.playVideo();
  }

  function seekToChapter(seconds) {
    const video = getActiveVideo();
    if (!video) return;
    if (!state.ytPlayer || !state.playerReady || els.ytPlayerMount.hidden) {
      startVideo(video.id, seconds);
      return;
    }
    state.ytPlayer.seekTo(seconds, true);
    state.ytPlayer.playVideo();
    highlightActiveChapter(seconds);
  }

  function highlightActiveChapter(currentSec) {
    const btns = Array.from(els.chapterList.querySelectorAll('.chapter-btn'));
    if (!btns.length) return;
    let activeIdx = 0;
    for (let i = 0; i < btns.length; i++) {
      if (Number(btns[i].dataset.seconds || 0) <= currentSec + 1) activeIdx = i;
    }
    btns.forEach((b, i) => b.classList.toggle('active', i === activeIdx));
  }

  function startChapterTracking() {
    clearInterval(state.chapterPollTimer);
    state.chapterPollTimer = setInterval(() => {
      if (!state.ytPlayer || !state.playerReady || !state.isPlaying) return;
      try {
        const t = state.ytPlayer.getCurrentTime?.() || 0;
        highlightActiveChapter(t);
      } catch {
        // Ignore transient API errors
      }
    }, 1000);
  }

  function getAdjacentVideo(offset) {
    const idx = state.videos.findIndex((v) => v.id === state.activeId);
    if (idx === -1) return null;
    return state.videos[idx + offset] || null;
  }

  function markWatched(id) {
    if (!id) return;
    state.watched[id] = true;
    writeJson(STORAGE_KEYS.watched, state.watched);
    renderEpisodes();
  }

  /* ==========================================================================
     Sleep Timer, Lights Off, Drawer, Clock
     ========================================================================== */

  function setSleepTimer(minutes) {
    clearInterval(state.sleepTimer);
    state.sleepEndAt = null;
    if (!minutes || minutes <= 0) {
      els.sleepCountdown.hidden = true;
      return;
    }
    state.sleepEndAt = Date.now() + minutes * 60 * 1000;
    updateSleepCountdown();
    state.sleepTimer = setInterval(updateSleepCountdown, 1000);
    showToast(`Sleep timer set for ${minutes} minutes`);
  }

  function updateSleepCountdown() {
    if (!state.sleepEndAt) return;
    const rem = Math.max(0, Math.floor((state.sleepEndAt - Date.now()) / 1000));
    if (rem <= 0) {
      clearInterval(state.sleepTimer);
      state.sleepEndAt = null;
      els.sleepCountdown.hidden = true;
      els.sleepSelect.value = '0';
      if (state.ytPlayer && state.playerReady) state.ytPlayer.pauseVideo();
      setPlaybackState(false, 'Paused by sleep timer');
      showToast('Sleep timer finished — playback paused');
      return;
    }
    const m = Math.floor(rem / 60);
    const s = rem % 60;
    els.sleepCountdown.textContent = `${m}:${String(s).padStart(2, '0')}`;
    els.sleepCountdown.hidden = false;
  }

  function setLightsOut(enabled) {
    document.body.classList.toggle('lights-out', enabled);
    els.lightsToggle.setAttribute('aria-pressed', String(enabled));
    els.lightsExitBtn.hidden = !enabled;
  }

  function openDrawer() {
    updateDiagnostics();
    els.syncBackdrop.hidden = false;
    els.syncDrawer.hidden = false;
    els.closeSyncDrawer.focus();
  }

  function closeDrawer() {
    els.syncBackdrop.hidden = true;
    els.syncDrawer.hidden = true;
  }

  function updateClocks() {
    if (els.istClock) {
      els.istClock.textContent =
        new Date().toLocaleTimeString('en-IN', {
          timeZone: 'Asia/Kolkata',
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
        }).toUpperCase() + ' IST';
    }
    if (els.diagNextCheck) {
      const rem = Math.max(0, Math.floor((state.nextSyncAt - Date.now()) / 1000));
      const m = Math.floor(rem / 60);
      const s = rem % 60;
      els.diagNextCheck.textContent = `${m}:${String(s).padStart(2, '0')}`;
    }
  }

  async function shareCurrentEpisode() {
    const video = getActiveVideo();
    if (!video) return;
    const shareUrl = new URL(window.location.href);
    shareUrl.search = `?v=${video.id}`;
    if (state.ytPlayer && state.playerReady) {
      const sec = Math.floor(state.ytPlayer.getCurrentTime?.() || 0);
      if (sec > 5) shareUrl.searchParams.set('t', String(sec));
    }
    const text = `${video.displayTitle || video.title} — RaatNama FM`;
    if (navigator.share) {
      try {
        await navigator.share({ title: text, text, url: shareUrl.href });
        return;
      } catch {
        // User cancelled or unsupported — fall through to clipboard
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl.href);
      showToast('Story link copied');
    } catch {
      showToast('Copy failed — use YouTube link');
    }
  }

  /* ==========================================================================
     Events
     ========================================================================== */

  function bindEvents() {
    els.playerPoster.addEventListener('click', () => {
      const v = getActiveVideo();
      if (v) startVideo(v.id, state.pendingStartSeconds || 0);
    });
    els.primaryPlayBtn.addEventListener('click', togglePlayPause);
    els.shareEpBtn.addEventListener('click', shareCurrentEpisode);

    els.prevEpBtn.addEventListener('click', () => {
      const prev = getAdjacentVideo(-1);
      if (prev) startVideo(prev.id, 0);
    });
    els.nextEpBtn.addEventListener('click', () => {
      const next = getAdjacentVideo(1);
      if (next) startVideo(next.id, 0);
    });

    els.sleepSelect.addEventListener('change', (e) => setSleepTimer(Number(e.target.value)));
    els.autoPlayToggle.addEventListener('click', () => {
      state.autoPlayNext = !state.autoPlayNext;
      writeJson(STORAGE_KEYS.autoPlayNext, state.autoPlayNext);
      els.autoPlayToggle.setAttribute('aria-pressed', String(state.autoPlayNext));
      showToast(state.autoPlayNext ? 'Auto-next enabled' : 'Auto-next turned off');
    });

    els.chapterList.addEventListener('click', (e) => {
      const btn = e.target.closest('.chapter-btn');
      if (!btn) return;
      seekToChapter(Number(btn.dataset.seconds || 0));
    });

    // Delegated click for series & episode cards
    document.addEventListener('click', (e) => {
      const playCard = e.target.closest('[data-play-video]');
      if (playCard) {
        startVideo(playCard.dataset.playVideo, 0, { scrollToStage: true });
      }
    });

    els.genreFilters.addEventListener('click', (e) => {
      const pill = e.target.closest('[data-genre]');
      if (!pill) return;
      state.activeGenre = pill.dataset.genre;
      renderGenreFilters();
      renderEpisodes();
    });

    els.searchInput.addEventListener('input', (e) => {
      state.search = e.target.value;
      renderEpisodes();
    });

    els.sortSelect.addEventListener('change', (e) => {
      state.sort = e.target.value;
      renderEpisodes();
    });

    els.clearFiltersBtn.addEventListener('click', () => {
      state.activeGenre = 'All';
      state.activeSeries = '';
      state.search = '';
      els.searchInput.value = '';
      renderGenreFilters();
      renderEpisodes();
    });

    els.refreshNowBtn.addEventListener('click', () => syncFromServer({ manual: true }));
    els.drawerRefreshBtn.addEventListener('click', () => syncFromServer({ manual: true }));

    els.lightsToggle.addEventListener('click', () => {
      setLightsOut(!document.body.classList.contains('lights-out'));
    });
    els.lightsExitBtn.addEventListener('click', () => setLightsOut(false));

    if (els.openSyncDrawer) els.openSyncDrawer.addEventListener('click', openDrawer);
    if (els.openSyncDrawerAlt) els.openSyncDrawerAlt.addEventListener('click', openDrawer);
    if (els.footerSyncBtn) els.footerSyncBtn.addEventListener('click', openDrawer);
    els.closeSyncDrawer.addEventListener('click', closeDrawer);
    els.syncBackdrop.addEventListener('click', closeDrawer);

    els.copyRssBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(els.diagRssInput.value);
        showToast('RSS URL copied');
      } catch {
        els.diagRssInput.select();
        showToast('Press Ctrl+C to copy');
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!els.syncDrawer.hidden) closeDrawer();
        else if (document.body.classList.contains('lights-out')) setLightsOut(false);
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() >= state.nextSyncAt) {
        syncFromServer();
      }
    });
  }

  async function init() {
    cacheElements();
    if (els.footerYear) els.footerYear.textContent = String(new Date().getFullYear());
    bindEvents();
    updateClocks();
    setInterval(updateClocks, 1000);

    // 1. Instant paint from static snapshot
    await loadInitialSnapshot();
    // 2. Live background sync from /api/videos (zero-key YouTube RSS)
    syncFromServer();
    // 3. Auto-poll every 5 minutes while tab is active
    state.syncTimer = setInterval(() => {
      if (document.visibilityState === 'visible') syncFromServer();
    }, SYNC_INTERVAL_MS);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
