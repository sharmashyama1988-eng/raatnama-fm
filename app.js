/**
 * RaatNama FM — Late-Night Listening Room Client App
 * Zero dependencies. Live YouTube RSS sync + Web Audio procedural ambience,
 * resume timestamps, saved queue, moment bookmarks, night moods, theater mode,
 * playback speed, loop, surprise-me picker, keyboard shortcuts, and PWA install.
 */

(() => {
  'use strict';

  const SYNC_INTERVAL_MS = 5 * 60 * 1000;
  const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
  const MOODS = [
    { key: 'midnight', label: 'Midnight' },
    { key: 'blood', label: 'Blood Moon' },
    { key: 'fog', label: 'Metro Fog' },
  ];
  const KEYS = {
    watched: 'raatnama_watched_v1',
    saved: 'raatnama_saved_v1',
    progress: 'raatnama_progress_v1',
    moments: 'raatnama_moments_v1',
    stats: 'raatnama_stats_v1',
    autoPlayNext: 'raatnama_autonext_v1',
    lastVideoId: 'raatnama_last_video_v1',
    mood: 'raatnama_mood_v1',
    speed: 'raatnama_speed_v1',
  };

  const state = {
    payload: null,
    videos: [],
    activeId: null,
    activeGenre: 'All',
    search: '',
    sort: 'newest',
    isPlaying: false,
    loopEpisode: false,
    theater: false,
    autoPlayNext: readBool(KEYS.autoPlayNext, true),
    mood: readStr(KEYS.mood, 'midnight'),
    speed: Number(readStr(KEYS.speed, '1')) || 1,
    watched: readJson(KEYS.watched, {}),
    saved: readJson(KEYS.saved, {}),
    progress: readJson(KEYS.progress, {}),
    moments: readJson(KEYS.moments, {}),
    stats: readJson(KEYS.stats, { listenedSeconds: 0, lastDay: '', streak: 0 }),
    ytApiReady: false,
    ytApiLoading: false,
    ytPlayer: null,
    playerReady: false,
    pendingStartSeconds: null,
    chapterPollTimer: null,
    lastTickAt: 0,
    syncTimer: null,
    nextSyncAt: Date.now() + SYNC_INTERVAL_MS,
    sleepEndAt: null,
    sleepTimer: null,
    sleepFadeOriginalVol: null,
    upNextTimer: null,
    upNextTargetId: null,
    marathonQueue: null,
    toastTimer: null,
    isSyncing: false,
    wakeLock: null,
    deferredInstallPrompt: null,
    reqGenre: 'Horror',
    // Procedural Web Audio API ambience engine
    audioCtx: null,
    ambienceNodes: null,
    ambienceVol: { rain: 0, train: 0, crackle: 0 },
  };

  const els = {};

  function cacheElements() {
    const ids = [
      'headerSyncDot', 'headerSyncLabel', 'stripSyncDot', 'openSyncDrawer',
      'openSyncDrawerAlt', 'footerSyncBtn', 'closeSyncDrawer', 'syncDrawer',
      'syncBackdrop', 'installAppBtn', 'moodToggle', 'moodLabel',
      'openMyNightsBtn', 'closeMyNightsBtn', 'myNightsDrawer', 'myNightsBackdrop',
      'savedCountBadge', 'statFinished', 'statMinutes', 'statStreak',
      'resumeQueue', 'savedQueue', 'resetHistoryBtn', 'playSavedBtn', 'lightsToggle',
      'lightsExitBtn', 'stageGrid', 'playerFrame', 'playerPoster', 'posterImg',
      'posterBadge', 'ytPlayerMount', 'playerFallback', 'fallbackWatchLink',
      'upNextOverlay', 'upNextSec', 'upNextTitle', 'upNextPlayBtn', 'upNextCancelBtn',
      'eqBars', 'playbackStatus', 'prevEpBtn', 'nextEpBtn', 'speedSelect',
      'sleepSelect', 'sleepCountdown', 'loopToggle', 'autoPlayToggle',
      'ambienceToggle', 'ambienceMixer', 'ambienceStopBtn', 'theaterToggle',
      'surpriseBtn', 'activeSeriesTag', 'activeEpTag', 'activeDate',
      'activeTitle', 'activeSummary', 'primaryPlayBtn', 'primaryPlayLabel',
      'resumeEpBtn', 'saveEpBtn', 'saveEpLabel', 'markMomentBtn', 'quoteCardBtn', 'shareEpBtn',
      'watchYoutubeLink', 'chapterPanel', 'chapterCount', 'chapterList',
      'storyNotes', 'storyNotesBody', 'momentsPanel', 'momentsList',
      'clearMomentsBtn', 'activeGenres', 'syncStatusText', 'syncStatsText',
      'istClock', 'refreshNowBtn', 'series', 'seriesGrid', 'episodesSub',
      'searchInput', 'sortSelect', 'genreFilters', 'episodesGrid',
      'emptyState', 'clearFiltersBtn', 'reqGenres', 'reqIdeaInput',
      'reqSubmitBtn', 'diagSource', 'diagChannelId', 'diagCount',
      'diagLastSync', 'diagNextCheck', 'diagRssInput', 'copyRssBtn',
      'diagWarnings', 'drawerRefreshBtn', 'miniPlayer', 'miniTitle',
      'miniPlayBtn', 'miniJumpBtn', 'openShortcutsBtn', 'closeShortcutsBtn',
      'shortcutsModal', 'shortcutsBackdrop', 'toast', 'footerYear',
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
    } catch {}
  }
  function readBool(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : raw === '1';
    } catch {
      return fallback;
    }
  }
  function readStr(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : raw;
    } catch {
      return fallback;
    }
  }
  function writeStr(key, val) {
    try {
      localStorage.setItem(key, String(val));
    } catch {}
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
      const p = new URL(url, window.location.origin);
      return p.protocol === 'https:' || p.protocol === 'http:' ? p.href : fallback;
    } catch {
      return fallback;
    }
  }

  function showToast(msg, ms = 3000) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => { els.toast.hidden = true; }, ms);
  }

  function fmtSec(totalSec) {
    const s = Math.max(0, Math.floor(totalSec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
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
    imgEl.onload = () => {
      if (imgEl.naturalWidth && imgEl.naturalWidth <= 120 && imgEl.src !== fallback) {
        imgEl.src = fallback;
      }
    };
    imgEl.src = primary || fallback;
    imgEl.alt = video.displayTitle || video.title || 'RaatNama story thumbnail';
  }

  function savedIds() {
    return Object.keys(state.saved).filter((id) => state.saved[id] && state.videos.some((v) => v.id === id));
  }

  /* ==========================================================================
     Night Mood Theme Switcher
     ========================================================================== */

  function applyMood(key) {
    const valid = MOODS.find((m) => m.key === key) || MOODS[0];
    state.mood = valid.key;
    document.body.dataset.mood = valid.key;
    if (els.moodLabel) els.moodLabel.textContent = valid.label;
    writeStr(KEYS.mood, valid.key);
  }

  function cycleMood() {
    const idx = MOODS.findIndex((m) => m.key === state.mood);
    const next = MOODS[(idx + 1) % MOODS.length];
    applyMood(next.key);
    showToast(`Theme: ${next.label}`);
  }

  /* ==========================================================================
     Procedural Web Audio API Ambience Synthesizer (zero audio files)
     ========================================================================== */

  function initAmbienceEngine() {
    if (state.audioCtx) return true;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      showToast('Web Audio is not supported in this browser');
      return false;
    }
    const ctx = new AudioCtx();
    const len = ctx.sampleRate * 3;

    // 1. Midnight Rain (pink-ish filtered noise + slow modulation)
    const rainBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const rd = rainBuf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + w * 0.029;
      b1 = 0.985 * b1 + w * 0.032;
      b2 = 0.950 * b2 + w * 0.048;
      rd[i] = (b0 + b1 + b2 + w * 0.08) * 0.55;
    }
    const rainSrc = ctx.createBufferSource();
    rainSrc.buffer = rainBuf;
    rainSrc.loop = true;
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'bandpass';
    rainFilter.frequency.value = 1100;
    rainFilter.Q.value = 0.6;
    const rainGain = ctx.createGain();
    rainGain.gain.value = 0;
    rainSrc.connect(rainFilter).connect(rainGain).connect(ctx.destination);
    rainSrc.start();

    // 2. Distant Train Hum (deep brownian rumble)
    const trainBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const td = trainBuf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.02 * w) / 1.02;
      td[i] = last * 2.2;
    }
    const trainSrc = ctx.createBufferSource();
    trainSrc.buffer = trainBuf;
    trainSrc.loop = true;
    const trainFilter = ctx.createBiquadFilter();
    trainFilter.type = 'lowpass';
    trainFilter.frequency.value = 155;
    const trainGain = ctx.createGain();
    trainGain.gain.value = 0;
    trainSrc.connect(trainFilter).connect(trainGain).connect(ctx.destination);
    trainSrc.start();

    // 3. Warm Vinyl Crackle (sparse micro-pops)
    const crackBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const cd = crackBuf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const r = Math.random();
      if (r > 0.9993) cd[i] = (Math.random() * 2 - 1) * 0.7;
      else if (r > 0.9985) cd[i] = (Math.random() * 2 - 1) * 0.16;
      else cd[i] = (Math.random() * 2 - 1) * 0.008;
    }
    const crackSrc = ctx.createBufferSource();
    crackSrc.buffer = crackBuf;
    crackSrc.loop = true;
    const crackFilter = ctx.createBiquadFilter();
    crackFilter.type = 'highpass';
    crackFilter.frequency.value = 1800;
    const crackGain = ctx.createGain();
    crackGain.gain.value = 0;
    crackSrc.connect(crackFilter).connect(crackGain).connect(ctx.destination);
    crackSrc.start();

    state.audioCtx = ctx;
    state.ambienceNodes = {
      rain: rainGain,
      train: trainGain,
      crackle: crackGain,
    };
    return true;
  }

  function setAmbienceLevel(name, pct) {
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    state.ambienceVol[name] = clamped;
    const slider = document.querySelector(`input[data-sound="${name}"]`);
    const label = document.querySelector(`.mixer-val[data-val="${name}"]`);
    if (slider) slider.value = String(clamped);
    if (label) label.textContent = `${clamped}%`;

    if (clamped > 0 && !initAmbienceEngine()) return;
    if (!state.audioCtx || !state.ambienceNodes) return;
    if (state.audioCtx.state === 'suspended' && clamped > 0) {
      state.audioCtx.resume().catch(() => {});
    }
    const scale = name === 'train' ? 0.34 : name === 'rain' ? 0.24 : 0.22;
    const target = (clamped / 100) * scale;
    state.ambienceNodes[name].gain.setTargetAtTime(target, state.audioCtx.currentTime, 0.08);
  }

  function applyAmbiencePreset(preset) {
    const map = {
      metro: { rain: 18, train: 48, crackle: 10 },
      rainy: { rain: 58, train: 12, crackle: 16 },
      cozy: { rain: 20, train: 0, crackle: 42 },
      off: { rain: 0, train: 0, crackle: 0 },
    }[preset];
    if (!map) return;
    Object.entries(map).forEach(([k, v]) => setAmbienceLevel(k, v));
    if (preset === 'off') showToast('Ambience muted');
    else showToast(`Ambience preset active`);
  }

  /* ==========================================================================
     Sync Engine (Instant snapshot + Live /api/videos background updates)
     ========================================================================== */

  function setSyncVisual(mode, text) {
    for (const d of [els.headerSyncDot, els.stripSyncDot]) {
      if (!d) continue;
      d.classList.remove('syncing', 'snapshot');
      if (mode === 'syncing') d.classList.add('syncing');
      else if (mode === 'snapshot') d.classList.add('snapshot');
    }
    if (els.headerSyncLabel) els.headerSyncLabel.textContent = mode === 'syncing' ? 'Syncing' : 'Live sync';
    if (els.syncStatusText && text) els.syncStatusText.textContent = text;
  }

  async function loadInitialSnapshot() {
    try {
      const res = await fetch('/data/videos.json', { cache: 'no-cache' });
      if (!res.ok) return;
      applyPayload(await res.json(), { isInitial: true });
    } catch {}
  }

  async function syncFromServer({ manual = false } = {}) {
    if (state.isSyncing) return;
    state.isSyncing = true;
    if (els.refreshNowBtn) els.refreshNowBtn.disabled = true;
    if (els.drawerRefreshBtn) els.drawerRefreshBtn.disabled = true;
    setSyncVisual('syncing', 'Checking @RaatNamaFM for new episodes...');
    const prevIds = new Set(state.videos.map((v) => v.id));

    try {
      const res = await fetch(manual ? '/api/videos?refresh=1' : '/api/videos', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data.videos)) throw new Error('Invalid payload');

      const newUploads = data.videos.filter((v) => !prevIds.has(v.id));
      applyPayload(data, { isInitial: state.videos.length === 0 });
      if (manual) {
        showToast(newUploads.length ? `Synced ${newUploads.length} new episode${newUploads.length > 1 ? 's' : ''}` : 'Channel is up to date');
      } else if (prevIds.size > 0 && newUploads.length > 0) {
        showToast(`New episode synced: ${newUploads[0].displayTitle || newUploads[0].title}`);
      }
    } catch {
      if (state.videos.length > 0) {
        setSyncVisual('snapshot', 'Showing latest synced snapshot');
        if (manual) showToast('Live feed unavailable; using saved snapshot');
      } else {
        setSyncVisual('snapshot', 'Could not reach YouTube feed right now');
        if (els.activeTitle) els.activeTitle.textContent = 'Unable to load stories';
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

    if (isInitial || !state.activeId || !state.videos.some((v) => v.id === state.activeId)) {
      const params = new URLSearchParams(window.location.search);
      const urlVid = params.get('v');
      const urlT = Number(params.get('t') || 0);
      const lastVid = readJson(KEYS.lastVideoId, null);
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
    setSyncVisual(src === 'snapshot' ? 'snapshot' : 'live', `Synced via ${formatSourceLabel(src)}`);
    const seriesCount = data.stats?.seriesCount ?? countSeries().length;
    if (els.syncStatsText) {
      els.syncStatsText.textContent = `${state.videos.length} episode${state.videos.length === 1 ? '' : 's'}${seriesCount ? ` · ${seriesCount} series` : ''}`;
    }
    injectDynamicJsonLd();
    renderAll();
    updateDiagnostics();
  }

  function injectDynamicJsonLd() {
    document.getElementById('dynamic-itemlist-jsonld')?.remove();
    if (!state.videos.length) return;
    const script = document.createElement('script');
    script.id = 'dynamic-itemlist-jsonld';
    script.type = 'application/ld+json';
    script.textContent = JSON.stringify({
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
    });
    document.head.appendChild(script);
  }

  function updateDiagnostics() {
    const d = state.payload;
    if (els.diagSource) els.diagSource.textContent = d ? formatSourceLabel(d.source) : '—';
    if (els.diagChannelId) els.diagChannelId.textContent = d?.channel?.id || 'UCpBFX70mq-c8Nb0YUYtJ7lQ';
    if (els.diagCount) els.diagCount.textContent = String(state.videos.length);
    if (els.diagLastSync) {
      els.diagLastSync.textContent = d?.syncedAt
        ? `${formatDate(d.syncedAt)} (${new Date(d.syncedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })})`
        : '—';
    }
    if (els.diagRssInput && d?.channel?.rssUrl) els.diagRssInput.value = d.channel.rssUrl;
    const warnings = d?.warnings || [];
    if (els.diagWarnings) {
      els.diagWarnings.hidden = !warnings.length;
      els.diagWarnings.innerHTML = warnings.map((w) => `<div>${escapeHtml(w)}</div>`).join('');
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
    renderMyNights();
  }

  function renderStage() {
    const video = getActiveVideo();
    if (!video) return;

    if (!state.ytPlayer || !state.playerReady || els.ytPlayerMount.hidden) {
      setThumbnailWithFallback(els.posterImg, video);
      els.playerPoster.setAttribute('aria-label', `Play ${video.displayTitle || video.title}`);
      els.posterBadge.hidden = true;
    }

    els.activeSeriesTag.textContent = video.series || '';
    els.activeSeriesTag.hidden = !video.series;
    els.activeEpTag.textContent = video.episodeLabel || '';
    els.activeEpTag.hidden = !video.episodeLabel;
    els.activeDate.textContent = [formatDate(video.published), formatViews(video.views)].filter(Boolean).join(' · ');
    els.activeTitle.textContent = video.displayTitle || video.title;
    els.activeSummary.textContent = video.summary || 'Headphones lagao aur suno @RaatNamaFM ki ye kahani.';
    els.watchYoutubeLink.href = safeUrl(video.url);
    els.fallbackWatchLink.href = safeUrl(video.url);
    els.miniTitle.textContent = video.displayTitle || video.title;

    // Resume timestamp button
    const prog = state.progress[video.id];
    if (prog && prog.seconds >= 12 && !state.watched[video.id]) {
      els.resumeEpBtn.textContent = `Resume ${fmtSec(prog.seconds)}`;
      els.resumeEpBtn.hidden = false;
    } else {
      els.resumeEpBtn.hidden = true;
    }

    // Save button
    const isSaved = Boolean(state.saved[video.id]);
    els.saveEpBtn.setAttribute('aria-pressed', String(isSaved));
    els.saveEpLabel.textContent = isSaved ? 'Saved' : 'Save';

    // Genre & clickable hashtag chips
    const genreHtml = (video.genres || []).map((g) => `<span class="genre-chip">${escapeHtml(g)}</span>`).join('');
    const tagHtml = (video.hashtags || [])
      .slice(0, 6)
      .map((t) => `<button type="button" class="hashtag-chip" data-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`)
      .join('');
    els.activeGenres.innerHTML = genreHtml + tagHtml;

    // Expandable notes
    els.storyNotesBody.textContent = video.description || video.summary || '';

    // Chapters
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

    renderMoments(video.id);

    const idx = state.videos.findIndex((v) => v.id === video.id);
    els.prevEpBtn.disabled = idx <= 0;
    els.nextEpBtn.disabled = idx === -1 || idx >= state.videos.length - 1;
    els.primaryPlayLabel.textContent = state.isPlaying ? 'Pause story' : 'Play story';
    els.miniPlayBtn.textContent = state.isPlaying ? 'Pause' : 'Play';
    els.autoPlayToggle.setAttribute('aria-pressed', String(state.autoPlayNext));
    els.loopToggle.setAttribute('aria-pressed', String(state.loopEpisode));
    els.speedSelect.value = String(state.speed);
  }

  function renderMoments(videoId) {
    const list = Array.isArray(state.moments[videoId]) ? state.moments[videoId] : [];
    if (!list.length) {
      els.momentsPanel.hidden = true;
      els.momentsList.innerHTML = '';
      return;
    }
    els.momentsPanel.hidden = false;
    els.momentsList.innerHTML = list
      .map(
        (m, i) => `
        <li class="moment-row">
          <button type="button" class="moment-jump" data-seek-moment="${Number(m.seconds) || 0}">
            <span class="chapter-time">${escapeHtml(fmtSec(m.seconds))}</span>
            <span>${escapeHtml(m.label)}</span>
          </button>
          <button type="button" class="moment-del" data-del-moment="${i}" aria-label="Remove bookmark">×</button>
        </li>`
      )
      .join('');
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
      return { name, episodes: sorted, first: sorted[0] };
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
        const subtitle = `${count} episode${count === 1 ? '' : 's'}${g.episodes.some((e) => e.isFinale) ? ' · Complete' : ' · Ongoing'}`;
        return `
          <button type="button" class="series-card" data-play-video="${escapeHtml(g.first.id)}">
            <img class="series-thumb" src="${escapeHtml(safeUrl(g.first.thumbnailFallback || g.first.thumbnail))}" alt="${escapeHtml(g.name)}" loading="lazy">
            <div class="series-info">
              <h3>${escapeHtml(g.name)}</h3>
              <p>${escapeHtml(subtitle)}</p>
              <span class="series-action">Start Ep ${escapeHtml(g.first.episode ?? 1)}</span>
            </div>
          </button>`;
      })
      .join('');
  }

  function renderGenreFilters() {
    const genres = new Set(['All']);
    for (const v of state.videos) for (const g of v.genres || []) genres.add(g);
    const savedCount = savedIds().length;
    const list = Array.from(genres);
    if (savedCount > 0 || state.activeGenre === 'Saved') list.push('Saved');

    els.genreFilters.innerHTML = list
      .map(
        (g) => `
        <button type="button" class="filter-pill" role="tab" aria-selected="${g === state.activeGenre}" data-genre="${escapeHtml(g)}">
          ${escapeHtml(g === 'Saved' ? `Saved (${savedCount})` : g)}
        </button>`
      )
      .join('');
  }

  function getFilteredVideos() {
    const q = state.search.trim().toLowerCase();
    const list = state.videos.filter((v) => {
      if (state.activeGenre === 'Saved') {
        if (!state.saved[v.id]) return false;
      } else if (state.activeGenre !== 'All' && !(v.genres || []).includes(state.activeGenre)) {
        return false;
      }
      if (!q) return true;
      const chapText = (v.chapters || []).map((c) => c.title).join(' ');
      const hay = `${v.title} ${v.series || ''} ${v.description} ${(v.hashtags || []).join(' ')} ${chapText}`.toLowerCase();
      return hay.includes(q);
    });

    if (state.sort === 'oldest') list.sort((a, b) => (a.published || '').localeCompare(b.published || ''));
    else if (state.sort === 'episode') {
      list.sort((a, b) => (a.series || 'zzz').localeCompare(b.series || 'zzz') || (a.episode ?? 9999) - (b.episode ?? 9999));
    } else list.sort((a, b) => (b.published || '').localeCompare(a.published || ''));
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
        const isSaved = Boolean(state.saved[v.id]);
        const isWatched = Boolean(state.watched[v.id]);
        const prog = state.progress[v.id];
        const pct = prog?.duration > 0 ? Math.min(100, Math.round((prog.seconds / prog.duration) * 100)) : 0;
        const metaParts = [
          isActive ? '<span class="ep-playing-pill">Selected</span>' : '',
          v.episodeLabel ? `<span class="ep-tag-inline">${escapeHtml(v.episodeLabel)}</span>` : '',
          v.series ? `<span class="ep-series">${escapeHtml(v.series)}</span>` : '',
          `<span>${escapeHtml(formatDate(v.published))}</span>`,
          v.views > 0 ? `<span>${escapeHtml(formatViews(v.views))}</span>` : '',
          v.chapters?.length ? `<span>${v.chapters.length} chapters</span>` : '',
          isWatched ? `<span class="ep-watched">Listened</span>` : prog?.seconds >= 12 ? `<span>At ${escapeHtml(fmtSec(prog.seconds))}</span>` : '',
        ].filter(Boolean);

        return `
          <div class="ep-card-wrap">
            <button type="button" class="ep-save-btn" data-toggle-save="${escapeHtml(v.id)}" aria-pressed="${isSaved}" aria-label="${isSaved ? 'Remove from saved' : 'Save story'}" title="${isSaved ? 'Saved' : 'Save story'}">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="${isSaved ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
              </svg>
            </button>
            <button type="button" class="ep-card${isActive ? ' is-active' : ''}" data-play-video="${escapeHtml(v.id)}">
              <div class="ep-media">
                <img src="${escapeHtml(safeUrl(v.thumbnailFallback || v.thumbnail))}" alt="${escapeHtml(v.displayTitle || v.title)}" loading="lazy">
                ${v.duration ? `<span class="ep-media-duration mono">${escapeHtml(v.duration)}</span>` : ''}
                ${pct > 2 ? `<span class="ep-progress-track"><span class="ep-progress-fill" style="width:${pct}%"></span></span>` : ''}
              </div>
              <div class="ep-body">
                <div class="ep-meta-line">${metaParts.join('')}</div>
                <h3 class="ep-title">${escapeHtml(v.displayTitle || v.title)}</h3>
                <p class="ep-desc">${escapeHtml(v.summary || v.description)}</p>
              </div>
            </button>
          </div>`;
      })
      .join('');

    els.episodesGrid.querySelectorAll('.ep-card').forEach((card) => {
      const v = state.videos.find((item) => item.id === card.dataset.playVideo);
      const img = card.querySelector('img');
      if (v && img) setThumbnailWithFallback(img, v);
    });
  }

  function renderMyNights() {
    const sIds = savedIds();
    if (els.savedCountBadge) {
      els.savedCountBadge.textContent = String(sIds.length);
      els.savedCountBadge.hidden = sIds.length === 0;
    }
    const finishedCount = Object.values(state.watched).filter(Boolean).length;
    if (els.statFinished) els.statFinished.textContent = String(finishedCount);
    if (els.statMinutes) els.statMinutes.textContent = `${Math.floor((state.stats.listenedSeconds || 0) / 60)}m`;
    if (els.statStreak) els.statStreak.textContent = `${state.stats.streak || 0}d`;

    if (els.resumeQueue) {
      const resumable = state.videos.filter((v) => !state.watched[v.id] && state.progress[v.id]?.seconds >= 12);
      els.resumeQueue.innerHTML = resumable.length
        ? resumable
            .map(
              (v) => `
              <button type="button" class="queue-item" data-resume-video="${escapeHtml(v.id)}">
                <img src="${escapeHtml(safeUrl(v.thumbnailFallback || v.thumbnail))}" alt="">
                <div><strong>${escapeHtml(v.displayTitle || v.title)}</strong><span>Resume at ${escapeHtml(fmtSec(state.progress[v.id].seconds))}</span></div>
              </button>`
            )
            .join('')
        : '<p class="queue-empty">Start a story and your exact timestamp will appear here.</p>';
    }

    if (els.savedQueue) {
      els.savedQueue.innerHTML = sIds.length
        ? sIds
            .map((id) => state.videos.find((v) => v.id === id))
            .filter(Boolean)
            .map(
              (v) => `
              <button type="button" class="queue-item" data-play-video="${escapeHtml(v.id)}">
                <img src="${escapeHtml(safeUrl(v.thumbnailFallback || v.thumbnail))}" alt="">
                <div><strong>${escapeHtml(v.displayTitle || v.title)}</strong><span>${escapeHtml(v.series || v.genres?.[0] || 'Audio Story')}</span></div>
              </button>`
            )
            .join('')
        : '<p class="queue-empty">Bookmark any story to build your midnight queue.</p>';
    }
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
    if (!state.videos.some((v) => v.id === videoId)) return;

    cancelUpNext();
    state.activeId = videoId;
    state.pendingStartSeconds = startSeconds > 0 ? startSeconds : 0;
    writeJson(KEYS.lastVideoId, videoId);
    els.playerFallback.hidden = true;
    els.playerPoster.hidden = true;
    els.ytPlayerMount.hidden = false;
    closeOverlays();

    if (scrollToStage) document.getElementById('stage').scrollIntoView({ behavior: 'smooth', block: 'start' });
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
      try { state.ytPlayer.setPlaybackRate(state.speed); } catch {}
      return;
    }

    els.ytPlayerMount.innerHTML = '<div id="ytInner"></div>';
    state.ytPlayer = new window.YT.Player('ytInner', {
      videoId,
      host: 'https://www.youtube-nocookie.com',
      playerVars: { autoplay: 1, rel: 0, modestbranding: 1, playsinline: 1, start: state.pendingStartSeconds || 0 },
      events: {
        onReady: () => {
          state.playerReady = true;
          try { state.ytPlayer.setPlaybackRate(state.speed); } catch {}
          startTracking();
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
    const S = window.YT?.PlayerState;
    if (!S) return;
    if (event.data === S.PLAYING) {
      state.lastTickAt = Date.now();
      setPlaybackState(true, 'Now playing');
      startTracking();
    } else if (event.data === S.PAUSED) {
      setPlaybackState(false, 'Paused');
    } else if (event.data === S.BUFFERING) {
      setPlaybackState(true, 'Buffering...');
    } else if (event.data === S.ENDED) {
      markWatched(state.activeId);
      setPlaybackState(false, 'Episode finished');
      if (state.loopEpisode) {
        startVideo(state.activeId, 0);
        return;
      }
      if (Array.isArray(state.marathonQueue) && state.marathonQueue.length) {
        const nextSaved = state.marathonQueue.shift();
        if (nextSaved && state.videos.some((v) => v.id === nextSaved)) {
          startUpNextCountdown(nextSaved);
          return;
        }
        state.marathonQueue = null;
      }
      if (state.autoPlayNext) {
        const next = getAdjacentVideo(1);
        if (next) startUpNextCountdown(next.id);
      }
    }
  }

  function setPlaybackState(playing, label) {
    state.isPlaying = playing;
    els.playerFrame.classList.toggle('is-playing', playing);
    els.eqBars.classList.toggle('active', playing);
    if (label) els.playbackStatus.textContent = label;
    els.primaryPlayLabel.textContent = playing ? 'Pause story' : 'Play story';
    els.miniPlayBtn.textContent = playing ? 'Pause' : 'Play';
    updateMiniVisibility();
  }

  function togglePlayPause() {
    const v = getActiveVideo();
    if (!v) return;
    if (!state.ytPlayer || !state.playerReady || els.ytPlayerMount.hidden) {
      startVideo(v.id, state.pendingStartSeconds || 0);
      return;
    }
    if (state.isPlaying) state.ytPlayer.pauseVideo();
    else state.ytPlayer.playVideo();
  }

  function seekTo(seconds) {
    const v = getActiveVideo();
    if (!v) return;
    const clamped = Math.max(0, seconds);
    if (!state.ytPlayer || !state.playerReady || els.ytPlayerMount.hidden) {
      startVideo(v.id, clamped);
      return;
    }
    state.ytPlayer.seekTo(clamped, true);
    state.ytPlayer.playVideo();
    highlightActiveChapter(clamped);
  }

  function seekRelative(delta) {
    if (!state.ytPlayer || !state.playerReady) return;
    try {
      const cur = state.ytPlayer.getCurrentTime?.() || 0;
      seekTo(cur + delta);
      showToast(delta > 0 ? `+${delta}s` : `${delta}s`, 1100);
    } catch {}
  }

  function highlightActiveChapter(sec) {
    const btns = Array.from(els.chapterList.querySelectorAll('.chapter-btn'));
    if (!btns.length) return;
    let activeIdx = 0;
    for (let i = 0; i < btns.length; i++) {
      if (Number(btns[i].dataset.seconds || 0) <= sec + 1) activeIdx = i;
    }
    btns.forEach((b, i) => b.classList.toggle('active', i === activeIdx));
  }

  function updateStreak() {
    const today = new Date().toISOString().slice(0, 10);
    if (state.stats.lastDay === today) return;
    const yest = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    state.stats.streak = state.stats.lastDay === yest ? (state.stats.streak || 0) + 1 : 1;
    state.stats.lastDay = today;
  }

  function startTracking() {
    clearInterval(state.chapterPollTimer);
    state.lastTickAt = Date.now();
    state.chapterPollTimer = setInterval(() => {
      if (!state.ytPlayer || !state.playerReady || !state.isPlaying) return;
      try {
        const t = state.ytPlayer.getCurrentTime?.() || 0;
        const dur = state.ytPlayer.getDuration?.() || 0;
        highlightActiveChapter(t);
        if (state.activeId && t > 5) {
          state.progress[state.activeId] = { seconds: Math.floor(t), duration: Math.floor(dur) };
          writeJson(KEYS.progress, state.progress);
        }
        const now = Date.now();
        const deltaSec = Math.min(5, Math.max(0, (now - state.lastTickAt) / 1000));
        state.lastTickAt = now;
        state.stats.listenedSeconds = (state.stats.listenedSeconds || 0) + deltaSec;
        updateStreak();
        writeJson(KEYS.stats, state.stats);
      } catch {}
    }, 1500);
  }

  function getAdjacentVideo(offset) {
    const idx = state.videos.findIndex((v) => v.id === state.activeId);
    return idx === -1 ? null : state.videos[idx + offset] || null;
  }

  function markWatched(id) {
    if (!id) return;
    state.watched[id] = true;
    delete state.progress[id];
    writeJson(KEYS.watched, state.watched);
    writeJson(KEYS.progress, state.progress);
    renderEpisodes();
    renderMyNights();
  }

  function toggleSave(id) {
    if (!id) return;
    state.saved[id] = !state.saved[id];
    if (!state.saved[id]) delete state.saved[id];
    writeJson(KEYS.saved, state.saved);
    showToast(state.saved[id] ? 'Saved to My nights' : 'Removed from saved');
    renderStage();
    renderGenreFilters();
    renderEpisodes();
    renderMyNights();
  }

  function markCurrentMoment() {
    const v = getActiveVideo();
    if (!v) return;
    let sec = 0;
    if (state.ytPlayer && state.playerReady) {
      try { sec = Math.floor(state.ytPlayer.getCurrentTime?.() || 0); } catch {}
    } else if (state.progress[v.id]?.seconds) {
      sec = Math.floor(state.progress[v.id].seconds);
    }
    const ch = [...(v.chapters || [])].reverse().find((c) => Number(c.seconds) <= sec + 1);
    const label = ch ? ch.title : 'Marked moment';
    if (!Array.isArray(state.moments[v.id])) state.moments[v.id] = [];
    if (!state.moments[v.id].some((m) => Math.abs(m.seconds - sec) < 3)) {
      state.moments[v.id].push({ seconds: sec, label });
      state.moments[v.id].sort((a, b) => a.seconds - b.seconds);
      writeJson(KEYS.moments, state.moments);
    }
    renderMoments(v.id);
    showToast(`Moment bookmarked at ${fmtSec(sec)}`);
  }

  function playSurprise() {
    if (!state.videos.length) return;
    const pool = state.videos.filter((v) => !state.watched[v.id] && v.id !== state.activeId);
    const src = pool.length ? pool : state.videos.filter((v) => v.id !== state.activeId);
    const pick = (src.length ? src : state.videos)[Math.floor(Math.random() * (src.length || state.videos.length))];
    showToast(`Tonight's pick: ${pick.displayTitle || pick.title}`);
    startVideo(pick.id, 0, { scrollToStage: true });
  }

  /* ==========================================================================
     Sleep Timer, Lights Off + Wake Lock, Drawers, Mini-player
     ========================================================================== */

  function cancelUpNext() {
    clearInterval(state.upNextTimer);
    state.upNextTimer = null;
    state.upNextTargetId = null;
    if (els.upNextOverlay) els.upNextOverlay.hidden = true;
  }

  function startUpNextCountdown(nextId) {
    const nextVideo = state.videos.find((v) => v.id === nextId);
    if (!nextVideo || !els.upNextOverlay) {
      startVideo(nextId, 0);
      return;
    }
    cancelUpNext();
    state.upNextTargetId = nextId;
    let remaining = 5;
    els.upNextTitle.textContent = nextVideo.displayTitle || nextVideo.title;
    els.upNextSec.textContent = String(remaining);
    els.upNextOverlay.hidden = false;
    state.upNextTimer = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        const target = state.upNextTargetId;
        cancelUpNext();
        if (target) startVideo(target, 0);
      } else {
        els.upNextSec.textContent = String(remaining);
      }
    }, 1000);
  }

  function wrapCanvasText(ctx, text, maxWidth) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    const lines = [];
    let current = '';
    for (const w of words) {
      const test = current ? `${current} ${w}` : w;
      if (ctx.measureText(test).width > maxWidth && current) {
        lines.push(current);
        current = w;
      } else {
        current = test;
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  function downloadQuoteCard() {
    const v = getActiveVideo();
    if (!v) return;
    const canvas = document.createElement('canvas');
    canvas.width = 1080;
    canvas.height = 1080;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const palette = state.mood === 'blood'
      ? { bg1: '#180d12', bg2: '#0c0608', accent: '#e05348', soft: '#f58b82' }
      : state.mood === 'fog'
        ? { bg1: '#0e1d24', bg2: '#070e12', accent: '#58c2b9', soft: '#8ae0d8' }
        : { bg1: '#141c30', bg2: '#090d16', accent: '#eba247', soft: '#f7c77c' };

    const bg = ctx.createLinearGradient(0, 0, 1080, 1080);
    bg.addColorStop(0, palette.bg1);
    bg.addColorStop(1, palette.bg2);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 1080, 1080);

    const glow = ctx.createRadialGradient(200, 180, 40, 200, 180, 620);
    glow.addColorStop(0, `${palette.accent}28`);
    glow.addColorStop(1, 'transparent');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 1080, 1080);

    ctx.strokeStyle = `${palette.accent}55`;
    ctx.lineWidth = 3;
    ctx.strokeRect(56, 56, 968, 968);

    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(138, 138, 30, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = palette.bg1;
    ctx.beginPath();
    ctx.arc(150, 128, 25, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#f4ece0';
    ctx.font = '600 34px Georgia, serif';
    ctx.fillText('RaatNama FM', 186, 140);
    ctx.fillStyle = '#9aa4ba';
    ctx.font = '400 22px system-ui, sans-serif';
    ctx.fillText('@RaatNamaFM · Late-Night Hindi Audio Stories', 186, 174);

    const epMeta = [v.series, v.episodeLabel].filter(Boolean).join(' · ') || 'Featured Story';
    ctx.fillStyle = palette.soft;
    ctx.font = '600 26px system-ui, sans-serif';
    ctx.fillText(epMeta.toUpperCase(), 96, 330);

    ctx.fillStyle = '#f4ece0';
    ctx.font = '600 56px Georgia, serif';
    const titleLines = wrapCanvasText(ctx, v.displayTitle || v.title, 888).slice(0, 3);
    let y = 415;
    for (const line of titleLines) {
      ctx.fillText(line, 96, y);
      y += 72;
    }

    ctx.fillStyle = '#d5cfc4';
    ctx.font = 'italic 32px Georgia, serif';
    const hook = v.summary || 'Jahan raat shuru hoti hai, wahan kahaniyan jaagti hain.';
    const hookLines = wrapCanvasText(ctx, `"${hook}"`, 868).slice(0, 5);
    y += 40;
    for (const line of hookLines) {
      ctx.fillText(line, 96, y);
      y += 48;
    }

    ctx.strokeStyle = 'rgba(244,236,224,0.16)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(96, 900);
    ctx.lineTo(984, 900);
    ctx.stroke();

    ctx.fillStyle = palette.soft;
    ctx.font = '500 26px system-ui, sans-serif';
    ctx.fillText('Listen with headphones at night', 96, 956);
    ctx.fillStyle = '#9aa4ba';
    ctx.textAlign = 'right';
    ctx.fillText('raatnama-fm.vercel.app', 984, 956);

    const a = document.createElement('a');
    a.download = `raatnama-${v.id}.png`;
    a.href = canvas.toDataURL('image/png');
    a.click();
    showToast('Quote card downloaded (1080×1080 PNG)');
  }

  function setSleepTimer(minutes) {
    clearInterval(state.sleepTimer);
    state.sleepEndAt = null;
    if (state.sleepFadeOriginalVol !== null && state.ytPlayer && state.playerReady) {
      try { state.ytPlayer.setVolume(state.sleepFadeOriginalVol); } catch {}
      state.sleepFadeOriginalVol = null;
    }
    if (!minutes || minutes <= 0) {
      els.sleepCountdown.hidden = true;
      return;
    }
    state.sleepEndAt = Date.now() + minutes * 60 * 1000;
    updateSleepCountdown();
    state.sleepTimer = setInterval(updateSleepCountdown, 1000);
    showToast(`Sleep timer set for ${minutes} min (with 15s fade-out)`);
  }

  function updateSleepCountdown() {
    if (!state.sleepEndAt) return;
    const rem = Math.max(0, Math.floor((state.sleepEndAt - Date.now()) / 1000));
    if (rem > 0 && rem <= 15) {
      const factor = rem / 15;
      if (state.ytPlayer && state.playerReady) {
        try {
          if (state.sleepFadeOriginalVol === null) state.sleepFadeOriginalVol = state.ytPlayer.getVolume?.() ?? 100;
          state.ytPlayer.setVolume(Math.round(state.sleepFadeOriginalVol * factor));
        } catch {}
      }
      if (state.audioCtx && state.ambienceNodes) {
        Object.entries(state.ambienceVol).forEach(([k, pct]) => {
          const scale = k === 'train' ? 0.34 : k === 'rain' ? 0.24 : 0.22;
          state.ambienceNodes[k].gain.setTargetAtTime(((pct / 100) * scale) * factor, state.audioCtx.currentTime, 0.2);
        });
      }
    }
    if (rem <= 0) {
      clearInterval(state.sleepTimer);
      state.sleepEndAt = null;
      els.sleepCountdown.hidden = true;
      els.sleepSelect.value = '0';
      if (state.ytPlayer && state.playerReady) {
        state.ytPlayer.pauseVideo();
        if (state.sleepFadeOriginalVol !== null) {
          try { state.ytPlayer.setVolume(state.sleepFadeOriginalVol); } catch {}
          state.sleepFadeOriginalVol = null;
        }
      }
      applyAmbiencePreset('off');
      setPlaybackState(false, 'Paused by sleep timer');
      showToast('Sleep timer finished — good night');
      return;
    }
    els.sleepCountdown.textContent = fmtSec(rem);
    els.sleepCountdown.hidden = false;
  }

  async function setLightsOut(enabled) {
    document.body.classList.toggle('lights-out', enabled);
    els.lightsToggle.setAttribute('aria-pressed', String(enabled));
    els.lightsExitBtn.hidden = !enabled;
    try {
      if (enabled && 'wakeLock' in navigator && !state.wakeLock) {
        state.wakeLock = await navigator.wakeLock.request('screen');
        state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
      } else if (!enabled && state.wakeLock) {
        await state.wakeLock.release();
        state.wakeLock = null;
      }
    } catch {}
  }

  function updateMiniVisibility() {
    if (!els.miniPlayer) return;
    const stageBottom = document.getElementById('stage')?.getBoundingClientRect().bottom ?? 0;
    const show = state.isPlaying && stageBottom < 80 && !document.body.classList.contains('lights-out');
    els.miniPlayer.hidden = !show;
  }

  function closeOverlays() {
    els.syncDrawer.hidden = true;
    els.syncBackdrop.hidden = true;
    els.myNightsDrawer.hidden = true;
    els.myNightsBackdrop.hidden = true;
    els.shortcutsModal.hidden = true;
    els.shortcutsBackdrop.hidden = true;
  }

  function openSyncDrawer() {
    closeOverlays();
    updateDiagnostics();
    els.syncBackdrop.hidden = false;
    els.syncDrawer.hidden = false;
    els.closeSyncDrawer.focus();
  }

  function openMyNights() {
    closeOverlays();
    renderMyNights();
    els.myNightsBackdrop.hidden = false;
    els.myNightsDrawer.hidden = false;
    els.closeMyNightsBtn.focus();
  }

  function toggleShortcuts() {
    const opening = els.shortcutsModal.hidden;
    closeOverlays();
    if (opening) {
      els.shortcutsBackdrop.hidden = false;
      els.shortcutsModal.hidden = false;
      els.closeShortcutsBtn.focus();
    }
  }

  function updateClocks() {
    if (els.istClock) {
      els.istClock.textContent =
        new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true }).toUpperCase() + ' IST';
    }
    if (els.diagNextCheck) {
      els.diagNextCheck.textContent = fmtSec(Math.max(0, (state.nextSyncAt - Date.now()) / 1000));
    }
  }

  async function shareCurrentEpisode() {
    const v = getActiveVideo();
    if (!v) return;
    const shareUrl = new URL(window.location.href);
    shareUrl.search = `?v=${v.id}`;
    if (state.ytPlayer && state.playerReady) {
      const sec = Math.floor(state.ytPlayer.getCurrentTime?.() || 0);
      if (sec > 5) shareUrl.searchParams.set('t', String(sec));
    }
    const title = `${v.displayTitle || v.title} — RaatNama FM`;
    if (navigator.share) {
      try { await navigator.share({ title, text: title, url: shareUrl.href }); return; } catch {}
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
    els.miniPlayBtn.addEventListener('click', togglePlayPause);
    els.miniJumpBtn.addEventListener('click', () => document.getElementById('stage').scrollIntoView({ behavior: 'smooth' }));

    els.resumeEpBtn.addEventListener('click', () => {
      const v = getActiveVideo();
      const s = v && state.progress[v.id]?.seconds ? state.progress[v.id].seconds : 0;
      if (v) startVideo(v.id, s);
    });
    els.saveEpBtn.addEventListener('click', () => { const v = getActiveVideo(); if (v) toggleSave(v.id); });
    els.markMomentBtn.addEventListener('click', markCurrentMoment);
    els.clearMomentsBtn.addEventListener('click', () => {
      const v = getActiveVideo();
      if (!v) return;
      delete state.moments[v.id];
      writeJson(KEYS.moments, state.moments);
      renderMoments(v.id);
      showToast('Bookmarks cleared');
    });
    els.quoteCardBtn?.addEventListener('click', downloadQuoteCard);
    els.shareEpBtn.addEventListener('click', shareCurrentEpisode);
    els.upNextPlayBtn?.addEventListener('click', () => {
      const target = state.upNextTargetId;
      cancelUpNext();
      if (target) startVideo(target, 0);
    });
    els.upNextCancelBtn?.addEventListener('click', cancelUpNext);
    els.playSavedBtn?.addEventListener('click', () => {
      const ids = savedIds();
      if (!ids.length) { showToast('Save at least one story first'); return; }
      state.marathonQueue = ids.slice(1);
      showToast(`Starting saved marathon (${ids.length} stories)`);
      startVideo(ids[0], 0, { scrollToStage: true });
    });

    els.prevEpBtn.addEventListener('click', () => { const p = getAdjacentVideo(-1); if (p) startVideo(p.id, 0); });
    els.nextEpBtn.addEventListener('click', () => { const n = getAdjacentVideo(1); if (n) startVideo(n.id, 0); });
    els.surpriseBtn.addEventListener('click', playSurprise);

    els.speedSelect.addEventListener('change', (e) => {
      state.speed = Number(e.target.value) || 1;
      writeStr(KEYS.speed, state.speed);
      try { if (state.ytPlayer && state.playerReady) state.ytPlayer.setPlaybackRate(state.speed); } catch {}
      showToast(`Speed: ${state.speed}×`, 1400);
    });

    els.sleepSelect.addEventListener('change', (e) => setSleepTimer(Number(e.target.value)));

    els.loopToggle.addEventListener('click', () => {
      state.loopEpisode = !state.loopEpisode;
      els.loopToggle.setAttribute('aria-pressed', String(state.loopEpisode));
      showToast(state.loopEpisode ? 'Loop enabled' : 'Loop off');
    });

    els.autoPlayToggle.addEventListener('click', () => {
      state.autoPlayNext = !state.autoPlayNext;
      writeJson(KEYS.autoPlayNext, state.autoPlayNext);
      els.autoPlayToggle.setAttribute('aria-pressed', String(state.autoPlayNext));
      showToast(state.autoPlayNext ? 'Auto-next enabled' : 'Auto-next off');
    });

    els.theaterToggle.addEventListener('click', () => {
      state.theater = !state.theater;
      els.stageGrid.classList.toggle('theater', state.theater);
      els.theaterToggle.setAttribute('aria-pressed', String(state.theater));
    });

    // Ambience Mixer
    els.ambienceToggle.addEventListener('click', () => {
      const open = els.ambienceMixer.hidden;
      els.ambienceMixer.hidden = !open;
      els.ambienceToggle.setAttribute('aria-expanded', String(open));
    });
    els.ambienceStopBtn.addEventListener('click', () => applyAmbiencePreset('off'));
    els.ambienceMixer.addEventListener('input', (e) => {
      const name = e.target.dataset?.sound;
      if (name) setAmbienceLevel(name, e.target.value);
    });
    els.ambienceMixer.addEventListener('click', (e) => {
      const p = e.target.closest('[data-preset]');
      if (p) applyAmbiencePreset(p.dataset.preset);
    });

    // Chapters & moments
    els.chapterList.addEventListener('click', (e) => {
      const btn = e.target.closest('.chapter-btn');
      if (btn) seekTo(Number(btn.dataset.seconds || 0));
    });
    els.momentsList.addEventListener('click', (e) => {
      const jump = e.target.closest('[data-seek-moment]');
      if (jump) { seekTo(Number(jump.dataset.seekMoment || 0)); return; }
      const del = e.target.closest('[data-del-moment]');
      if (del) {
        const v = getActiveVideo();
        if (!v || !Array.isArray(state.moments[v.id])) return;
        state.moments[v.id].splice(Number(del.dataset.delMoment), 1);
        writeJson(KEYS.moments, state.moments);
        renderMoments(v.id);
      }
    });

    // Delegated clicks: save, resume, play card, clickable hashtag
    document.addEventListener('click', (e) => {
      const saveBtn = e.target.closest('[data-toggle-save]');
      if (saveBtn) { e.stopPropagation(); toggleSave(saveBtn.dataset.toggleSave); return; }

      const resumeCard = e.target.closest('[data-resume-video]');
      if (resumeCard) {
        const id = resumeCard.dataset.resumeVideo;
        startVideo(id, state.progress[id]?.seconds || 0, { scrollToStage: true });
        return;
      }

      const playCard = e.target.closest('[data-play-video]');
      if (playCard) { startVideo(playCard.dataset.playVideo, 0, { scrollToStage: true }); return; }

      const tagChip = e.target.closest('[data-tag]');
      if (tagChip) {
        state.search = tagChip.dataset.tag;
        els.searchInput.value = state.search;
        state.activeGenre = 'All';
        renderGenreFilters();
        renderEpisodes();
        document.getElementById('episodes').scrollIntoView({ behavior: 'smooth' });
      }
    });

    els.genreFilters.addEventListener('click', (e) => {
      const pill = e.target.closest('[data-genre]');
      if (!pill) return;
      state.activeGenre = pill.dataset.genre;
      renderGenreFilters();
      renderEpisodes();
    });
    els.searchInput.addEventListener('input', (e) => { state.search = e.target.value; renderEpisodes(); });
    els.sortSelect.addEventListener('change', (e) => { state.sort = e.target.value; renderEpisodes(); });
    els.clearFiltersBtn.addEventListener('click', () => {
      state.activeGenre = 'All';
      state.search = '';
      els.searchInput.value = '';
      renderGenreFilters();
      renderEpisodes();
    });

    // Request next story card
    els.reqGenres?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-req-genre]');
      if (!btn) return;
      state.reqGenre = btn.dataset.reqGenre;
      els.reqGenres.querySelectorAll('[data-req-genre]').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-checked', String(on));
      });
    });
    els.reqSubmitBtn?.addEventListener('click', async () => {
      const idea = (els.reqIdeaInput?.value || '').trim();
      const msg = idea
        ? `Agli kahani request (${state.reqGenre}): ${idea} #RaatNama`
        : `Agli kahani ${state.reqGenre} genre ki chahiye! #RaatNama`;
      try { await navigator.clipboard.writeText(msg); showToast('Request copied! Paste it in a YouTube comment.'); }
      catch { showToast('Opening @RaatNamaFM on YouTube...'); }
      window.open('https://www.youtube.com/@RaatNamaFM', '_blank', 'noopener,noreferrer');
    });

    // Header / Drawer controls
    els.moodToggle.addEventListener('click', cycleMood);
    els.openMyNightsBtn.addEventListener('click', openMyNights);
    els.closeMyNightsBtn.addEventListener('click', closeOverlays);
    els.myNightsBackdrop.addEventListener('click', closeOverlays);
    els.resetHistoryBtn.addEventListener('click', () => {
      state.watched = {};
      state.saved = {};
      state.progress = {};
      state.moments = {};
      state.stats = { listenedSeconds: 0, lastDay: '', streak: 0 };
      Object.values(KEYS).forEach((k) => { if (k !== KEYS.mood) try { localStorage.removeItem(k); } catch {} });
      renderAll();
      showToast('Local listening history cleared');
    });

    if (els.openSyncDrawer) els.openSyncDrawer.addEventListener('click', openSyncDrawer);
    if (els.openSyncDrawerAlt) els.openSyncDrawerAlt.addEventListener('click', openSyncDrawer);
    if (els.footerSyncBtn) els.footerSyncBtn.addEventListener('click', openSyncDrawer);
    els.closeSyncDrawer.addEventListener('click', closeOverlays);
    els.syncBackdrop.addEventListener('click', closeOverlays);

    els.openShortcutsBtn.addEventListener('click', toggleShortcuts);
    els.closeShortcutsBtn.addEventListener('click', closeOverlays);
    els.shortcutsBackdrop.addEventListener('click', closeOverlays);

    els.refreshNowBtn.addEventListener('click', () => syncFromServer({ manual: true }));
    els.drawerRefreshBtn.addEventListener('click', () => syncFromServer({ manual: true }));

    els.lightsToggle.addEventListener('click', () => setLightsOut(!document.body.classList.contains('lights-out')));
    els.lightsExitBtn.addEventListener('click', () => setLightsOut(false));

    els.copyRssBtn.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(els.diagRssInput.value); showToast('RSS URL copied'); }
      catch { els.diagRssInput.select(); showToast('Press Ctrl+C to copy'); }
    });

    // PWA install prompt
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      if (els.installAppBtn) els.installAppBtn.hidden = false;
    });
    els.installAppBtn?.addEventListener('click', async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice.catch(() => {});
      state.deferredInstallPrompt = null;
      els.installAppBtn.hidden = true;
    });

    // Scroll mini-player
    window.addEventListener('scroll', updateMiniVisibility, { passive: true });

    // Keyboard shortcuts (ignored while typing)
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!els.syncDrawer.hidden || !els.myNightsDrawer.hidden || !els.shortcutsModal.hidden) closeOverlays();
        else if (document.body.classList.contains('lights-out')) setLightsOut(false);
        return;
      }
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.ctrlKey || e.metaKey || e.altKey) return;

      const k = e.key.toLowerCase();
      if (e.key === ' ' || k === 'k') { e.preventDefault(); togglePlayPause(); }
      else if (k === 'j' || e.key === 'ArrowLeft') seekRelative(-10);
      else if (k === 'l' || e.key === 'ArrowRight') seekRelative(10);
      else if (k === 'm') {
        if (state.ytPlayer && state.playerReady) {
          if (state.ytPlayer.isMuted?.()) { state.ytPlayer.unMute(); showToast('Unmuted', 1000); }
          else { state.ytPlayer.mute(); showToast('Muted', 1000); }
        }
      } else if (k === 'n') { const n = getAdjacentVideo(1); if (n) startVideo(n.id, 0); }
      else if (k === 'p') { const p = getAdjacentVideo(-1); if (p) startVideo(p.id, 0); }
      else if (k === 'd') setLightsOut(!document.body.classList.contains('lights-out'));
      else if (k === 's') { const v = getActiveVideo(); if (v) toggleSave(v.id); }
      else if (k === 'b') markCurrentMoment();
      else if (e.key === '?') toggleShortcuts();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() >= state.nextSyncAt) syncFromServer();
    });
  }

  async function init() {
    cacheElements();
    applyMood(state.mood);
    if (els.footerYear) els.footerYear.textContent = String(new Date().getFullYear());
    bindEvents();
    updateClocks();
    setInterval(updateClocks, 1000);

    await loadInitialSnapshot();
    syncFromServer();
    state.syncTimer = setInterval(() => {
      if (document.visibilityState === 'visible') syncFromServer();
    }, SYNC_INTERVAL_MS);

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
