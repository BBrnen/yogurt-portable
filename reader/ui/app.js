(() => {
  'use strict';

  const { iconSvg, folderGlyphHtml, logoSvg, FOLDER_ICON_LIST, FOLDER_COLOR_LIST } = window.YogurtIcons;
  const { createRichEditor, hideToolbar } = window.YogurtEditor;
  const {
    PANEL_IDS, PANEL_TITLES, normalizeLayout, isPanelOpen, clickTab, focusPanel,
    dockPanel, floatPanel, closePanel, clampFloatingRect, computeSnapTarget,
  } = window.YogurtLayout;

  const SPEAKER_COLORS = ['violet', 'blue', 'teal', 'green', 'amber', 'orange', 'rose'];
  const PERSONAL_DOMAINS = new Set([
    'gmail.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'yahoo.com', 'proton.me', 'protonmail.com', 'live.com', 'me.com',
  ]);
  const AUDIO_RATES = [1, 1.25, 1.5, 2];

  const THEME_PALETTES = [
    { id: 'system', name: 'Match Windows', side: '#f3f3f3', bg: '#ffffff', line: '#e6e6e8', accent: '#6f00ff', dots: ['#f3f3f3', '#242425', '#6f00ff'], split: true },
    { id: 'light', name: 'Light', side: '#f3f3f3', bg: '#ffffff', line: '#e6e6e8', accent: '#6f00ff', dots: ['#ffffff', '#f3f3f3', '#6f00ff'] },
    { id: 'dark', name: 'Dark', side: '#242425', bg: '#1b1b1d', line: '#343436', accent: '#b780ff', dots: ['#1b1b1d', '#29292b', '#b780ff'] },
    { id: 'pink', name: 'Pink', side: '#f8ebf0', bg: '#fff9fb', line: '#eed8e2', accent: '#d6337a', dots: ['#fff9fb', '#f8ebf0', '#d6337a'] },
    { id: 'pink-dark', name: 'Pink Dark', side: '#261d22', bg: '#1d161a', line: '#3e2f37', accent: '#f472b6', dots: ['#1d161a', '#2d2228', '#f472b6'] },
  ];

  const LAYOUT_KEY = 'yogurtReader.layout.v1';

  function loadLayoutPrefs() {
    try {
      const saved = localStorage.getItem(LAYOUT_KEY);
      if (saved) return normalizeLayout(JSON.parse(saved));
      // One-time migration from older My-notes-only preference
      const legacy = JSON.parse(localStorage.getItem('yogurtReader.notesPanel.v1') || 'null');
      if (legacy && legacy.mode === 'docked') {
        return normalizeLayout({ docked: ['transcript', 'mine'], focused: 'transcript' });
      }
      if (legacy && legacy.mode === 'floating') {
        return normalizeLayout({ docked: ['transcript'], floating: { mine: legacy }, focused: 'transcript' });
      }
    } catch {}
    return normalizeLayout({ docked: ['summary'], focused: 'summary' });
  }

  function saveLayoutPrefs() {
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(state.layout)); } catch {}
  }

  const state = {
    version: '',
    settings: null,
    folders: [],
    foldersExpanded: localStorage.getItem('yogurtReader.foldersExpanded') !== 'false',
    knownPeople: [],
    peopleLoaded: false,
    route: { view: 'home' },
    history: [],
    future: [],
    cards: [],
    cardsById: new Map(),
    cardsMore: false,
    selectedIds: new Set(),
    detail: null,
    layout: loadLayoutPrefs(),
    saveStatus: 'saved', // 'saved' | 'saving' | 'failed'
    dirtySides: {}, // { mine?: string, enhanced?: string }
    saveTimers: {},
    editors: {}, // { mine?: RichEditor, summary?: RichEditor }
    panelHosts: {}, // { [panelId]: { scrollEl, bodyEl, toolsEl, compact, single } }
    visibleSegments: [],
    segById: new Map(),
    segWrapById: new Map(),
    transcriptTurns: [],
    highlightedSegIds: new Set(),
    findHits: [],
    showHiddenEcho: false,
    findOpen: false,
    findQuery: '',
    findIndex: 0,
    transcriptUndo: [],
    transcriptRedo: [],
    userScrolledAway: false,
    awayDir: null,
    activePopover: null, // 'date' | 'people' | 'folder' | 'share' | 'noteMenu' | 'playerMenu' | null
    peopleAdding: false,
    peopleEditing: null, // { index, person }
    peopleQuery: '',
    peopleActiveSug: -1,
    noteMenuInFolders: false,
    searchOpen: false,
    searchHits: [],
    searchSelected: 0,
    editingFolderId: null,
    selectedFolderIcon: 'folder',
    selectedFolderColor: 'default',
    audio: null, // Persistent across tab switches within the same meeting!
    draggedFolderId: null,
  };

  const $ = (id) => document.getElementById(id);

  // --- API Helper ---
  async function api(path, opts = {}) {
    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  // --- Toast with optional Undo action ---
  let toastTimer = null;
  function showToast(msg, opts = {}) {
    const ms = typeof opts === 'number' ? opts : (opts.ms || 3600);
    const el = $('toast');
    const txt = $('toast-text');
    const act = $('toast-action');
    txt.textContent = msg;
    if (opts && typeof opts === 'object' && opts.actionLabel && opts.onAction) {
      act.textContent = opts.actionLabel;
      act.hidden = false;
      act.onclick = async () => {
        el.hidden = true;
        clearTimeout(toastTimer);
        await opts.onAction();
      };
    } else {
      act.hidden = true;
      act.onclick = null;
    }
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  }

  // --- Formatting & People helpers ---
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function sameStr(a, b) {
    return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  }

  function emailToName(email) {
    const local = String(email || '').split('@')[0];
    const clean = local.replace(/[._-]+/g, ' ').trim() || local;
    return clean.charAt(0).toUpperCase() + clean.slice(1);
  }

  function displayPersonName(p) {
    if (!p) return '';
    const name = String(p.name || '').trim();
    if (p.email && sameStr(name, p.email)) return emailToName(p.email);
    return name || (p.email ? emailToName(p.email) : '');
  }

  function parsePersonInput(raw) {
    const text = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!text) return null;
    const m = /<?([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>?/.exec(text);
    if (!m) return { name: text, email: null };
    const name = text.replace(m[0], '').replace(/[,;]/g, ' ').trim();
    return { name: name || emailToName(m[1]), email: m[1].toLowerCase() };
  }

  function personKey(p) {
    if (p && p.email && p.email.trim()) return `email:${p.email.trim().toLowerCase()}`;
    return `name:${String(p?.name || '').trim().toLowerCase()}`;
  }

  function initialsOf(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function peopleChipLabel(attendees, myName, ownEmail) {
    const others = (attendees || []).filter((p) => {
      if (ownEmail && p.email && sameStr(p.email, ownEmail)) return false;
      if (myName && sameStr(p.name, myName)) return false;
      return true;
    });
    if (!others.length) return { text: 'Add attendees', more: 0 };
    const firstNames = others.slice(0, 2).map((p) => displayPersonName(p).split(/\s+/)[0]).filter(Boolean);
    const more = Math.max(0, others.length - 2);
    return { text: firstNames.join(', ') || 'Add attendees', more };
  }

  function groupPeopleByDomain(rows) {
    const groups = new Map();
    for (const row of rows) {
      const email = String(row.p.email || '').trim().toLowerCase();
      const m = /^[^\s@]+@([^\s@]+\.[^\s@]+)$/.exec(email);
      const domain = m && !PERSONAL_DOMAINS.has(m[1]) ? m[1] : '';
      const label = domain
        ? domain.split('.')[0].replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
        : '';
      if (!groups.has(domain)) groups.set(domain, { domain, label, people: [] });
      groups.get(domain).people.push(row);
    }
    return [...groups.values()].sort((a, b) => (!a.domain ? 1 : !b.domain ? -1 : a.label.localeCompare(b.label)));
  }

  function formatDayHeading(ms) {
    const d = new Date(ms);
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((startOfToday - startOfDay) / 86400000);
    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    return d.toLocaleDateString(undefined, {
      weekday: 'short', month: 'short', day: 'numeric',
      year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
    });
  }

  function formatChipDate(ms) {
    const d = new Date(ms);
    const now = new Date();
    return d.toLocaleDateString(undefined, {
      weekday: 'short', month: 'short', day: 'numeric',
      year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
    });
  }

  function formatTime(ms) {
    return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  function formatDurationMinutes(m) {
    const ms = m.durationMs != null ? m.durationMs : (m.endedAt ? m.endedAt - m.startedAt : null);
    if (!ms || ms < 30000) return null;
    return Math.max(1, Math.round(ms / 60000));
  }

  function formatDurationShort(m) {
    const mins = formatDurationMinutes(m);
    if (mins == null) return '';
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60);
    const rem = mins % 60;
    return rem ? `${h}h ${rem}m` : `${h}h`;
  }

  function formatClock(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme || 'system');
  }

  // --- Persistent Audio Controller (NEVER stops or resets when switching tabs!) ---
  let lastNotifiedAudioPlaying = false;
  function notifyAudioPlaying(playing) {
    const next = Boolean(playing);
    if (next === lastNotifiedAudioPlaying) return;
    lastNotifiedAudioPlaying = next;
    try { window.ipc?.postMessage(next ? 'audio:playing' : 'audio:paused'); } catch {}
  }

  function destroyAudio() {
    notifyAudioPlaying(false);
    if (!state.audio) return;
    if (state.audio.activeWrapEl) state.audio.activeWrapEl.removeAttribute('data-playing');
    if (state.audio.activeTurnEl) state.audio.activeTurnEl.classList.remove('is-playing-turn');
    for (const el of state.audio.els) {
      el.pause();
      el.removeAttribute('src');
      el.load();
    }
    state.audio = null;
  }

  function syncAudioDOM(force = false) {
    const ctrl = state.audio;
    if (!ctrl) return;
    const scrubber = $('player-scrubber');
    const curEl = $('player-time-cur');
    const durEl = $('player-time-dur');
    const playBtn = $('player-play-btn');
    const speedBtn = $('player-speed-btn');

    const fill = ctrl.duration > 0 ? Math.min(100, (ctrl.currentTime / ctrl.duration) * 100) : 0;
    if (scrubber) {
      if (ctrl.duration > 0 && (force || ctrl.lastDur !== ctrl.duration)) {
        scrubber.max = String(ctrl.duration);
      }
      if (force || Math.abs(fill - ctrl.lastFill) >= 0.05 || ctrl.currentTime === 0) {
        scrubber.value = String(Math.min(ctrl.currentTime, ctrl.duration || ctrl.currentTime));
        scrubber.style.setProperty('--fill', `${fill.toFixed(2)}%`);
        ctrl.lastFill = fill;
      }
    }
    const curStr = formatClock(ctrl.currentTime * 1000);
    if (curEl && (force || curStr !== ctrl.lastCurStr)) {
      curEl.textContent = curStr;
      ctrl.lastCurStr = curStr;
    }
    const durStr = formatClock(ctrl.duration * 1000);
    if (durEl && (force || durStr !== ctrl.lastDurStr)) {
      durEl.textContent = durStr;
      ctrl.lastDurStr = durStr;
    }
    ctrl.lastDur = ctrl.duration;

    if (playBtn && (force || ctrl.playing !== ctrl.lastBtnPlaying)) {
      playBtn.setAttribute('aria-label', ctrl.playing ? 'Pause' : 'Play');
      playBtn.title = ctrl.playing ? 'Pause' : 'Play';
      playBtn.innerHTML = ctrl.playing ? iconSvg('pause', 13) : iconSvg('play', 13);
      ctrl.lastBtnPlaying = ctrl.playing;
    }
    if (speedBtn && (force || ctrl.rate !== ctrl.lastRate)) {
      speedBtn.textContent = `${ctrl.rate}×`;
      ctrl.lastRate = ctrl.rate;
    }
    notifyAudioPlaying(ctrl.playing);
    highlightPlayingSegment(ctrl.currentTime * 1000);
  }

  function initAudio(meetingId, tracks) {
    if (state.audio && state.audio.meetingId === meetingId) {
      syncAudioDOM(true);
      return;
    }
    destroyAudio();
    if (!tracks || !tracks.length) return;

    const els = tracks.map((t) => {
      const a = new Audio(`/audio/${encodeURIComponent(meetingId)}/${t}`);
      a.preload = 'metadata';
      return a;
    });
    const lenOf = (a) => (Number.isFinite(a.duration) ? a.duration : 0);
    const lead = () => els.reduce((a, b) => (lenOf(b) > lenOf(a) ? b : a), els[0]);

    const ctrl = {
      meetingId,
      els,
      playing: false,
      duration: 0,
      currentTime: 0,
      rate: 1,
      touched: false,
      activeSegId: null,
      activeWrapEl: null,
      activeTurnEl: null,
      lastFill: -1,
      lastCurStr: '',
      lastDurStr: '',
      lastDur: -1,
      lastBtnPlaying: null,
      lastRate: -1,
    };

    const onMeta = () => {
      ctrl.duration = Math.max(0, ...els.map(lenOf));
      syncAudioDOM();
    };
    for (const el of els) {
      el.addEventListener('loadedmetadata', onMeta);
      el.addEventListener('timeupdate', () => {
        if (el !== lead() || el.seeking) return;
        ctrl.currentTime = el.currentTime;
        for (const other of els) {
          if (other !== el && !other.paused && !other.seeking && Math.abs(other.currentTime - el.currentTime) > 0.12) {
            if (!lenOf(other) || el.currentTime < lenOf(other)) other.currentTime = el.currentTime;
          }
        }
        syncAudioDOM();
      });
      el.addEventListener('ended', () => {
        if (el === lead()) {
          ctrl.playing = false;
          for (const a of els) a.pause();
          syncAudioDOM();
        }
      });
    }

    ctrl.play = () => {
      const l = lead();
      if (l && lenOf(l) && l.currentTime >= lenOf(l) - 0.05) ctrl.seek(0);
      ctrl.playing = true;
      ctrl.touched = true;
      for (const el of els) {
        el.playbackRate = ctrl.rate;
        if (!lenOf(el) || ctrl.currentTime < lenOf(el)) {
          el.currentTime = ctrl.currentTime;
          el.play().catch(() => {});
        }
      }
      syncAudioDOM();
    };
    ctrl.pause = () => {
      ctrl.playing = false;
      for (const el of els) el.pause();
      syncAudioDOM();
    };
    ctrl.toggle = () => (ctrl.playing ? ctrl.pause() : ctrl.play());
    ctrl.seek = (sec, explicit = true) => {
      const clamped = Math.max(0, ctrl.duration > 0 ? Math.min(sec, ctrl.duration) : sec);
      ctrl.currentTime = clamped;
      ctrl.touched = true;
      for (const el of els) {
        if (!lenOf(el) || clamped <= lenOf(el)) el.currentTime = clamped;
      }
      if (explicit) {
        state.userScrolledAway = false;
        state.awayDir = null;
        updateBackToPlayingBtn();
      }
      syncAudioDOM(explicit);
      if (explicit) scrollPlayingIntoView(true);
    };
    ctrl.playFrom = (ms) => {
      ctrl.seek(Math.max(0, ms / 1000 - 0.6), true);
      ctrl.play();
    };
    ctrl.cycleRate = () => {
      const idx = AUDIO_RATES.indexOf(ctrl.rate);
      ctrl.rate = AUDIO_RATES[(idx + 1) % AUDIO_RATES.length];
      for (const el of els) el.playbackRate = ctrl.rate;
      syncAudioDOM();
    };

    state.audio = ctrl;
  }

  function clearActivePlayingEl(ctrl) {
    if (ctrl.activeWrapEl) {
      ctrl.activeWrapEl.removeAttribute('data-playing');
      ctrl.activeWrapEl = null;
    }
    if (ctrl.activeTurnEl) {
      ctrl.activeTurnEl.classList.remove('is-playing-turn');
      ctrl.activeTurnEl = null;
    }
  }

  function highlightPlayingSegment(ms) {
    if (!state.detail || !isPanelOpen(state.layout, 'transcript')) return;
    const ctrl = state.audio;
    if (!ctrl || (!ctrl.playing && !ctrl.touched)) {
      if (ctrl) {
        clearActivePlayingEl(ctrl);
        ctrl.activeSegId = null;
      }
      return;
    }
    const segs = state.visibleSegments;
    let lo = 0, hi = segs.length - 1, best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (segs[mid].startMs <= ms) { best = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    const nextId = best >= 0 ? segs[best].id : null;
    if (ctrl.activeSegId === nextId && ctrl.activeWrapEl && ctrl.activeWrapEl.isConnected) {
      return;
    }
    clearActivePlayingEl(ctrl);
    ctrl.activeSegId = nextId;
    if (nextId != null) {
      const el = state.segWrapById.get(nextId) || document.querySelector(`.seg-wrap[data-seg-id="${nextId}"]`);
      if (el) {
        el.setAttribute('data-playing', 'true');
        const turnEl = el.closest('.transcript-turn');
        if (turnEl) turnEl.classList.add('is-playing-turn');
        ctrl.activeWrapEl = el;
        ctrl.activeTurnEl = turnEl;
        if (ctrl.playing && !state.userScrolledAway && !state.findOpen) {
          scrollPlayingIntoView(false);
        } else if (ctrl.playing && state.userScrolledAway) {
          checkAwayDirection(el);
        }
      }
    }
  }

  function scrollPlayingIntoView(force) {
    const scroll = state.panelHosts.transcript?.scrollEl;
    const el = state.audio?.activeWrapEl?.isConnected
      ? state.audio.activeWrapEl
      : document.querySelector('.seg-wrap[data-playing="true"]');
    if (!scroll || !el) return;
    const sRect = scroll.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const bottomSafe = sRect.bottom - 88;
    const inView = r.top >= sRect.top + 24 && r.bottom <= bottomSafe;
    if (!inView || force) {
      const target = scroll.scrollTop + (r.top - sRect.top) - (sRect.height - 96) * 0.36;
      scroll.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
    }
  }

  function checkAwayDirection(el) {
    const scroll = state.panelHosts.transcript?.scrollEl;
    if (!scroll || !el) return;
    const sRect = scroll.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.top >= sRect.top && r.bottom <= sRect.bottom - 76) {
      state.userScrolledAway = false;
      state.awayDir = null;
    } else {
      state.awayDir = r.top < sRect.top ? 'up' : 'down';
    }
    updateBackToPlayingBtn();
  }

  function updateBackToPlayingBtn() {
    const btn = $('btn-back-to-playing');
    if (!btn) return;
    const show = !!(isPanelOpen(state.layout, 'transcript') && state.audio && state.audio.playing && state.userScrolledAway && state.awayDir && !state.findOpen);
    btn.hidden = !show;
    if (show) {
      btn.innerHTML = `${iconSvg(state.awayDir === 'up' ? 'arrowUp' : 'arrowDown', 13)}<span>Back to playing</span>`;
    }
  }

  // --- Notes Autosave (Summary & My notes — single editor instance per panel) ---
  function updateSaveStatusUI() {
    const footerStatus = $('note-save-status-text');
    const text = state.saveStatus === 'saving' ? 'Saving…'
      : state.saveStatus === 'failed' ? 'Could not save'
      : 'Saved on this computer';
    if (footerStatus) footerStatus.textContent = text;
    const short = state.saveStatus === 'saving' ? 'Saving…' : state.saveStatus === 'failed' ? 'Error' : '';
    for (const el of document.querySelectorAll('.pane-save-status')) el.textContent = short;
  }

  function scheduleNoteSave(side, content) {
    if (!state.detail) return;
    if (side === 'mine') {
      state.detail.notes.mine = content;
    } else {
      state.detail.notes.enhanced = content;
      state.detail.notes.edited = true;
    }
    state.dirtySides[side] = content;
    state.saveStatus = 'saving';
    updateSaveStatusUI();
    clearTimeout(state.saveTimers[side]);
    state.saveTimers[side] = setTimeout(() => { flushNoteSide(side).catch(() => {}); }, 500);
  }

  async function flushNoteSide(side, notify = false) {
    clearTimeout(state.saveTimers[side]);
    if (!state.detail || state.dirtySides[side] === undefined) {
      if (notify) showToast('Saved');
      return true;
    }
    const meetingId = state.detail.id;
    const content = state.dirtySides[side];
    delete state.dirtySides[side];
    try {
      await api(`/api/meeting/${encodeURIComponent(meetingId)}/notes`, {
        method: 'POST',
        body: { side, content },
      });
      if (!Object.keys(state.dirtySides).length) {
        state.saveStatus = 'saved';
        updateSaveStatusUI();
      }
      if (notify) showToast('Saved');
      return true;
    } catch {
      state.dirtySides[side] = content;
      state.saveStatus = 'failed';
      updateSaveStatusUI();
      showToast("Couldn't save your changes");
      return false;
    }
  }

  function destroyAllEditors() {
    for (const k of Object.keys(state.editors)) {
      state.editors[k].destroy();
      delete state.editors[k];
    }
  }

  function clearFloatingPanels() {
    const host = $('floating-panels-host');
    if (host) host.innerHTML = '';
  }

  function flushEditorBuffers() {
    for (const ed of Object.values(state.editors)) {
      if (ed && ed.emitChange) ed.emitChange();
    }
  }

  async function flushAllNotes() {
    flushEditorBuffers();
    await Promise.all([flushNoteSide('mine'), flushNoteSide('enhanced')]);
  }

  // --- Navigation ---
  function routeKey(r) { return `${r.view}:${r.id || ''}`; }

  async function navigate(next, pushHistory = true) {
    await flushAllNotes();
    closeAllPopovers();
    closeContextMenu();
    hideToolbar();
    if (pushHistory && routeKey(next) !== routeKey(state.route)) {
      state.history.push(state.route);
      if (state.history.length > 50) state.history.shift();
      state.future = [];
    }
    if (next.view !== 'note' || (state.detail && next.id !== state.detail.id)) {
      destroyAudio();
      destroyAllEditors();
      clearFloatingPanels();
      state.panelHosts = {};
      state.detail = null;
      state.visibleSegments = [];
      state.segById.clear();
      state.segWrapById.clear();
      state.transcriptTurns = [];
      state.highlightedSegIds.clear();
      state.findHits = [];
      state.findOpen = false;
      state.findQuery = '';
      state.transcriptUndo = [];
      state.transcriptRedo = [];
    }
    state.selectedIds.clear();
    state.route = next;
    updateHistoryButtons();
    renderSidebar();
    await loadCurrentView();
  }

  function goBack() {
    if (!state.history.length) return;
    state.future.push(state.route);
    navigate(state.history.pop(), false);
  }

  function goForward() {
    if (!state.future.length) return;
    state.history.push(state.route);
    navigate(state.future.pop(), false);
  }

  function updateHistoryButtons() {
    $('btn-back').disabled = state.history.length === 0;
    $('btn-forward').disabled = state.future.length === 0;
  }

  // --- Sidebar ---
  function renderSidebar() {
    $('nav-home').classList.toggle('active', state.route.view === 'home');
    $('nav-trash').classList.toggle('active', state.route.view === 'trash');
    $('nav-settings').classList.toggle('active', state.route.view === 'settings');

    const toggle = $('btn-folders-toggle');
    toggle.setAttribute('aria-expanded', state.foldersExpanded ? 'true' : 'false');
    const list = $('folders-list');
    list.hidden = !state.foldersExpanded;
    list.innerHTML = '';

    for (const f of state.folders) {
      const row = document.createElement('div');
      row.className = `folder-row${state.route.view === 'folder' && state.route.id === f.id ? ' active' : ''}`;
      row.dataset.folderId = f.id;
      row.draggable = true;
      row.innerHTML = `
        <button class="folder-main" type="button">
          ${folderGlyphHtml(f, 15)}
          <span class="folder-name">${esc(f.name)}</span>
        </button>
        <span class="folder-count">${f.count > 99 ? '99+' : (f.count || '')}</span>
        <button class="folder-more" type="button" title="More">${iconSvg('ellipsis', 14)}</button>
      `;

      row.querySelector('.folder-main').onclick = () => navigate({ view: 'folder', id: f.id });
      row.querySelector('.folder-more').onclick = (e) => {
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        openFolderContextMenu(f, r.left, r.bottom + 4);
      };
      row.oncontextmenu = (e) => {
        e.preventDefault();
        openFolderContextMenu(f, e.clientX, e.clientY);
      };

      // Drag folder to reorder OR drop meetings onto folder!
      row.ondragstart = (e) => {
        state.draggedFolderId = f.id;
        row.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('application/x-yogurt-folder', f.id);
      };
      row.ondragend = () => {
        state.draggedFolderId = null;
        row.classList.remove('dragging');
        for (const el of list.querySelectorAll('.drop-target')) el.classList.remove('drop-target');
      };
      row.ondragover = (e) => {
        const types = [...e.dataTransfer.types];
        if (types.includes('application/x-yogurt-meetings') || (state.draggedFolderId && state.draggedFolderId !== f.id)) {
          e.preventDefault();
          row.classList.add('drop-target');
        }
      };
      row.ondragleave = () => row.classList.remove('drop-target');
      row.ondrop = async (e) => {
        e.preventDefault();
        row.classList.remove('drop-target');
        const meetingData = e.dataTransfer.getData('application/x-yogurt-meetings');
        if (meetingData) {
          try {
            const ids = JSON.parse(meetingData);
            if (Array.isArray(ids) && ids.length) {
              await api(`/api/folders/${encodeURIComponent(f.id)}/meetings`, {
                method: 'POST',
                body: { meetingIds: ids, member: true },
              });
              showToast(`Added ${ids.length > 1 ? `${ids.length} meetings` : 'meeting'} to ${f.name}`);
              await refreshBootstrap();
              if (state.route.view !== 'settings') await loadCurrentView();
            }
          } catch {}
          return;
        }
        const fromId = state.draggedFolderId;
        if (fromId && fromId !== f.id) {
          const ids = state.folders.map((x) => x.id);
          const fromIdx = ids.indexOf(fromId);
          const toIdx = ids.indexOf(f.id);
          if (fromIdx >= 0 && toIdx >= 0) {
            ids.splice(fromIdx, 1);
            ids.splice(toIdx, 0, fromId);
            await api('/api/folders/reorder', { method: 'POST', body: { ids } });
            await refreshBootstrap();
          }
        }
      };
      list.appendChild(row);
    }

    const syncBtn = $('btn-quick-sync');
    const syncLbl = $('quick-sync-label');
    if (state.settings && state.settings.folderHasBackup) {
      syncBtn.classList.add('ready');
      syncLbl.textContent = 'Sync backup folder';
    } else {
      syncBtn.classList.remove('ready');
      syncLbl.textContent = 'Import backup';
    }
  }

  async function moveFolderStep(folderId, delta) {
    const ids = state.folders.map((f) => f.id);
    const idx = ids.indexOf(folderId);
    const next = idx + delta;
    if (idx < 0 || next < 0 || next >= ids.length) return;
    ids.splice(idx, 1);
    ids.splice(next, 0, folderId);
    await api('/api/folders/reorder', { method: 'POST', body: { ids } });
    await refreshBootstrap();
  }

  function openFolderContextMenu(folder, x, y) {
    const idx = state.folders.findIndex((f) => f.id === folder.id);
    openContextMenu(x, y, [
      { icon: 'palette', label: 'Change icon & color', run: () => openFolderModal(folder) },
      { icon: 'pencil', label: 'Rename', run: () => openFolderModal(folder) },
      { sep: true },
      { icon: 'arrowUp', label: 'Move up', disabled: idx <= 0, run: () => moveFolderStep(folder.id, -1) },
      { icon: 'arrowDown', label: 'Move down', disabled: idx < 0 || idx >= state.folders.length - 1, run: () => moveFolderStep(folder.id, 1) },
      { sep: true },
      {
        icon: 'trash', label: 'Delete folder', danger: true,
        run: async () => {
          if (!confirm(`Delete "${folder.name}"? Meetings inside stay in Meetings.`)) return;
          await api(`/api/folders/${encodeURIComponent(folder.id)}`, { method: 'DELETE' });
          await refreshBootstrap();
          if (state.route.view === 'folder' && state.route.id === folder.id) navigate({ view: 'home' });
          else await loadCurrentView();
        },
      },
    ]);
  }

  async function refreshBootstrap() {
    const data = await api('/api/bootstrap');
    state.version = data.version;
    state.settings = data.settings;
    state.folders = data.folders || [];
    applyTheme(state.settings.theme);
    renderSidebar();
  }

  async function refreshKnownPeople() {
    try {
      const res = await api('/api/people');
      state.knownPeople = res.people || [];
      state.peopleLoaded = true;
    } catch {}
  }

  async function ensureKnownPeople() {
    if (state.peopleLoaded) return;
    await refreshKnownPeople();
  }

  // --- Load Views ---
  async function loadCurrentView() {
    const r = state.route;
    $('topbar-actions').innerHTML = '';
    if (r.view === 'home' || r.view === 'folder' || r.view === 'trash') {
      const folder = r.view === 'folder' ? state.folders.find((f) => f.id === r.id) : null;
      $('topbar-title').textContent = r.view === 'trash' ? 'Trash' : folder ? folder.name : 'Meetings';
      const qs = new URLSearchParams({ limit: '50' });
      if (r.view === 'folder' && r.id) qs.set('folder', r.id);
      if (r.view === 'trash') qs.set('trashed', '1');
      const data = await api(`/api/meetings?${qs}`);
      state.cards = data.cards || [];
      state.cardsMore = !!data.more;
      renderListView(folder);
    } else if (r.view === 'note' && r.id) {
      const detail = await api(`/api/meeting/${encodeURIComponent(r.id)}`);
      const sameMeeting = state.detail && state.detail.id === detail.id;
      state.detail = detail;
      state.saveStatus = 'saved';
      if (!sameMeeting) {
        state.showHiddenEcho = false;
        state.findOpen = false;
        state.findQuery = '';
        state.userScrolledAway = false;
        state.awayDir = null;
        const hasSummary = !!(detail.notes.enhanced && detail.notes.enhanced.trim());
        const hasMine = !!(detail.notes.mine && detail.notes.mine.trim());
        // Preserve multi-panel / floating layout across meetings; auto-pick best initial tab only in single-tab mode
        const isSingleClassic = state.layout.docked.length === 1 && !Object.keys(state.layout.floating).length;
        if (isSingleClassic) {
          const best = hasSummary ? 'summary' : (detail.segments.length ? 'transcript' : (hasMine ? 'mine' : 'summary'));
          state.layout = normalizeLayout({ docked: [best], focused: best });
        }
        initAudio(detail.id, detail.tracks);
      }
      renderNoteView();
    } else if (r.view === 'settings') {
      $('topbar-title').textContent = 'Settings';
      await refreshBootstrap();
      renderSettingsView();
    }
  }

  async function createNewNote(folderId = null) {
    const res = await api('/api/meetings', { method: 'POST', body: { title: 'Meeting', folderId } });
    if (res.ok && res.id) {
      await refreshBootstrap();
      state.layout = isPanelOpen(state.layout, 'mine')
        ? focusPanel(state.layout, 'mine')
        : clickTab(state.layout, 'mine');
      await navigate({ view: 'note', id: res.id });
    }
  }

  // --- Meetings / Folder / Trash List View ---
  function renderListView(folder) {
    const isTrash = state.route.view === 'trash';
    const content = $('content');
    const title = isTrash ? 'Trash' : (folder ? folder.name : 'Meetings');

    const topActions = $('topbar-actions');
    topActions.innerHTML = '';
    if (!isTrash) {
      const newBtn = document.createElement('button');
      newBtn.className = 'btn';
      newBtn.innerHTML = `${iconSvg('plus', 14)}<span>New note</span>`;
      newBtn.onclick = () => createNewNote(folder ? folder.id : null);
      topActions.appendChild(newBtn);
    } else if (state.cards.length) {
      const btn = document.createElement('button');
      btn.className = 'btn btn-danger';
      btn.textContent = 'Empty Trash';
      btn.onclick = async () => {
        if (!confirm(`Permanently delete all ${state.cards.length} meeting(s) in Trash?`)) return;
        await api('/api/trash/empty', { method: 'POST' });
        showToast('Trash emptied');
        await refreshBootstrap();
        await loadCurrentView();
      };
      topActions.appendChild(btn);
    }

    const headLeft = folder
      ? `<div class="page-head-left">
           <button id="folder-head-icon" class="folder-heading-icon" data-folder-color="${esc(folder.color)}" title="Change icon & color" type="button">${iconSvg(folder.icon || 'folder', 21)}</button>
           <h1><button id="folder-head-title" class="inline-title-btn" type="button" title="Click to rename">${esc(folder.name)}</button></h1>
         </div>`
      : `<div class="page-head-left"><h1>${esc(title)}</h1></div>`;

    const headRight = folder
      ? `<div class="page-head-actions">
           <button id="btn-folder-new-note" class="btn" type="button">${iconSvg('plus', 14)}<span>New note</span></button>
           <button id="btn-folder-add-meetings" class="btn" type="button">${iconSvg('folderPlus', 14)}<span>Add meetings</span></button>
         </div>`
      : '';

    const selCount = state.selectedIds.size;
    const selectionBar = selCount > 0 && !isTrash ? `
      <div class="selection-bar">
        <span class="selection-bar-count">${selCount} selected</span>
        <button id="sel-add-folder" class="btn" type="button">${iconSvg('folder', 14)}<span>Add to folder</span></button>
        <button id="sel-trash" class="btn btn-danger" type="button">${iconSvg('trash', 14)}<span>Move to Trash</span></button>
        <button id="sel-clear" class="btn btn-ghost" type="button">Cancel</button>
      </div>
    ` : '';

    if (!state.cards.length) {
      content.innerHTML = `
        <div class="list-page">
          <div class="page-head">${headLeft}${headRight}</div>
          <div class="empty-state">
            <div class="empty-tile">${iconSvg(isTrash ? 'trash' : (folder ? (folder.icon || 'folder') : 'meetings'), 26)}</div>
            <h2>${isTrash ? 'Trash is empty' : (folder ? `No meetings in ${esc(folder.name)}` : 'No meetings yet')}</h2>
            <p>${isTrash ? 'Deleted meetings stay here until restored or deleted forever.' : 'Import a Yogurt backup (.zip), sync your backup folder, or start a new note.'}</p>
            ${!isTrash ? `
              <div class="empty-actions">
                <button id="empty-import-btn" class="btn btn-primary" type="button">Import backup (.zip)</button>
                <button id="empty-new-note-btn" class="btn" type="button">New note</button>
                <button id="empty-folder-btn" class="btn" type="button">Backup folder settings</button>
              </div>
            ` : ''}
          </div>
        </div>
      `;
      wireFolderPageHead(folder);
      if (!isTrash) {
        $('empty-import-btn').onclick = () => runImport(false);
        $('empty-new-note-btn').onclick = () => createNewNote(folder ? folder.id : null);
        $('empty-folder-btn').onclick = () => navigate({ view: 'settings' });
      }
      return;
    }

    const groups = [];
    for (const c of state.cards) {
      const key = new Date(c.startedAt).toDateString();
      if (!groups.length || groups[groups.length - 1].key !== key) {
        groups.push({ key, label: formatDayHeading(c.startedAt), items: [c] });
      } else {
        groups[groups.length - 1].items.push(c);
      }
    }

    const html = [`<div class="list-page"><div class="page-head">${headLeft}${headRight}</div>${selectionBar}`];
    for (const g of groups) {
      html.push(`<section class="day-group"><h2 class="day-heading">${esc(g.label)}</h2><ul class="meeting-list">`);
      for (const c of g.items) {
        const dur = formatDurationShort(c);
        const isSel = state.selectedIds.has(c.id);
        const pills = !folder ? (c.folders || []).slice(0, 2).map((f) => `
          <span class="folder-pill" data-folder-color="${esc(f.color)}">
            <span class="folder-pill-dot"></span>${esc(f.name)}
          </span>
        `).join('') : '';
        const badgeLabel = c.attendees && c.attendees.length ? initialsOf(c.attendees[0].name) : '';
        html.push(`
          <li class="meeting-row${isSel ? ' selected' : ''}" data-id="${esc(c.id)}" draggable="${!isTrash}">
            ${selCount > 0 && !isTrash ? `<input class="meeting-checkbox" type="checkbox" ${isSel ? 'checked' : ''} />` : ''}
            <span class="meeting-identity">${badgeLabel ? esc(badgeLabel) : iconSvg('meetings', 14)}</span>
            <div class="meeting-row-body">
              <span class="meeting-title">${esc(c.title || 'Untitled meeting')}</span>
              ${c.preview ? `<p class="meeting-preview">${esc(c.preview)}</p>` : ''}
            </div>
            <div class="meeting-row-right">
              ${c.hasAudio ? `<span class="meeting-audio-badge">${iconSvg('audioLines', 11)}Audio</span>` : ''}
              ${pills ? `<div class="meeting-folder-pills">${pills}</div>` : ''}
              <div class="meeting-time-col">
                <span>${esc(formatTime(c.startedAt))}</span>
                ${dur ? `<small>${esc(dur)}</small>` : ''}
              </div>
              <div class="row-actions">
                ${isTrash
                  ? `<button class="btn" data-act="restore" type="button">Restore</button><button class="btn btn-danger" data-act="delete" type="button">Delete</button>`
                  : `<button class="icon-btn" data-act="more" type="button" title="More">${iconSvg('ellipsis', 15)}</button>`
                }
              </div>
            </div>
          </li>
        `);
      }
      html.push('</ul></section>');
    }
    if (state.cardsMore) {
      html.push('<div class="load-more-wrap"><button id="btn-load-more" class="btn" type="button">Load older meetings</button></div>');
    }
    html.push('</div>');
    content.innerHTML = html.join('');

    wireFolderPageHead(folder);

    if (selCount > 0 && !isTrash) {
      $('sel-clear').onclick = () => { state.selectedIds.clear(); renderListView(folder); };
      $('sel-trash').onclick = async () => {
        const ids = [...state.selectedIds];
        state.selectedIds.clear();
        for (const id of ids) await api(`/api/meeting/${encodeURIComponent(id)}/trash`, { method: 'POST' });
        showToast(`Moved ${ids.length} meeting(s) to Trash`, {
          actionLabel: 'Undo',
          onAction: async () => {
            for (const id of ids) await api(`/api/meeting/${encodeURIComponent(id)}/restore`, { method: 'POST' });
            await refreshBootstrap();
            await loadCurrentView();
          },
        });
        await refreshBootstrap();
        await loadCurrentView();
      };
      $('sel-add-folder').onclick = (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        openBulkFolderMenu([...state.selectedIds], r.left, r.bottom + 4, folder);
      };
    }

    state.cardsById = new Map(state.cards.map((c) => [c.id, c]));
    const listPage = content.querySelector('.list-page');
    if (listPage) {
      const toggleRowSelection = (row, id) => {
        if (state.selectedIds.has(id)) state.selectedIds.delete(id);
        else state.selectedIds.add(id);
        const nextCount = state.selectedIds.size;
        if (nextCount === 0) {
          renderListView(folder);
          return;
        }
        const selectedNow = state.selectedIds.has(id);
        row.classList.toggle('selected', selectedNow);
        const cb = row.querySelector('.meeting-checkbox');
        if (cb) cb.checked = selectedNow;
        const countEl = listPage.querySelector('.selection-bar-count');
        if (countEl) countEl.textContent = `${nextCount} selected`;
      };

      listPage.onclick = async (e) => {
        const moreBtn = e.target.closest('[data-act="more"]');
        if (moreBtn) {
          e.stopPropagation();
          const row = moreBtn.closest('.meeting-row');
          const card = row ? state.cardsById.get(row.dataset.id) : null;
          if (!card) return;
          const r = moreBtn.getBoundingClientRect();
          openMeetingRowMenu(card, r.right - 210, r.bottom + 4, folder);
          return;
        }
        const restoreBtn = e.target.closest('[data-act="restore"]');
        if (restoreBtn) {
          e.stopPropagation();
          const row = restoreBtn.closest('.meeting-row');
          if (!row) return;
          await api(`/api/meeting/${encodeURIComponent(row.dataset.id)}/restore`, { method: 'POST' });
          showToast('Restored');
          await refreshBootstrap();
          await loadCurrentView();
          return;
        }
        const delBtn = e.target.closest('[data-act="delete"]');
        if (delBtn) {
          e.stopPropagation();
          const row = delBtn.closest('.meeting-row');
          if (!row) return;
          if (!confirm('Delete this meeting permanently?')) return;
          await api(`/api/meeting/${encodeURIComponent(row.dataset.id)}`, { method: 'DELETE' });
          showToast('Deleted permanently');
          await loadCurrentView();
          return;
        }
        const cb = e.target.closest('.meeting-checkbox');
        if (cb) {
          e.stopPropagation();
          const row = cb.closest('.meeting-row');
          if (!row) return;
          toggleRowSelection(row, row.dataset.id);
          return;
        }
        const row = e.target.closest('.meeting-row');
        if (!row) return;
        const id = row.dataset.id;
        if (state.selectedIds.size > 0 && !isTrash) {
          toggleRowSelection(row, id);
          return;
        }
        navigate({ view: 'note', id });
      };

      if (!isTrash) {
        listPage.ondragstart = (e) => {
          const row = e.target.closest('.meeting-row');
          if (!row) return;
          const id = row.dataset.id;
          const ids = state.selectedIds.has(id) ? [...state.selectedIds] : [id];
          e.dataTransfer.effectAllowed = 'link';
          e.dataTransfer.setData('application/x-yogurt-meetings', JSON.stringify(ids));
        };
        listPage.oncontextmenu = (e) => {
          const row = e.target.closest('.meeting-row');
          if (!row) return;
          e.preventDefault();
          const card = state.cardsById.get(row.dataset.id);
          if (card) openMeetingRowMenu(card, e.clientX, e.clientY, folder);
        };
      }
    }

    const moreBtn = $('btn-load-more');
    if (moreBtn) {
      moreBtn.onclick = async () => {
        const last = state.cards[state.cards.length - 1];
        if (!last) return;
        const qs = new URLSearchParams({ limit: '50', beforeAt: String(last.startedAt), beforeId: last.id });
        if (state.route.view === 'folder' && state.route.id) qs.set('folder', state.route.id);
        if (isTrash) qs.set('trashed', '1');
        const data = await api(`/api/meetings?${qs}`);
        state.cards = state.cards.concat(data.cards || []);
        state.cardsMore = !!data.more;
        renderListView(folder);
      };
    }
  }

  function wireFolderPageHead(folder) {
    if (!folder) return;
    const iconBtn = $('folder-head-icon');
    if (iconBtn) iconBtn.onclick = () => openFolderModal(folder);
    const titleBtn = $('folder-head-title');
    if (titleBtn) {
      titleBtn.onclick = () => {
        const h1 = titleBtn.parentElement;
        const input = document.createElement('input');
        input.className = 'inline-title-input';
        input.value = folder.name;
        input.maxLength = 200;
        let cancelled = false;
        h1.innerHTML = '';
        h1.appendChild(input);
        input.focus();
        input.select();
        const done = async () => {
          const next = input.value.trim();
          if (!cancelled && next && next !== folder.name) {
            await api(`/api/folders/${encodeURIComponent(folder.id)}`, { method: 'PATCH', body: { name: next } });
            await refreshBootstrap();
            const updated = state.folders.find((f) => f.id === folder.id);
            $('topbar-title').textContent = updated ? updated.name : next;
            renderListView(updated || folder);
          } else {
            renderListView(folder);
          }
        };
        input.onblur = done;
        input.onkeydown = (e) => {
          if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
          if (e.key === 'Escape') { cancelled = true; input.blur(); }
        };
      };
    }
    if ($('btn-folder-new-note')) $('btn-folder-new-note').onclick = () => createNewNote(folder.id);
    if ($('btn-folder-add-meetings')) $('btn-folder-add-meetings').onclick = () => openAddMeetingsModal(folder);
  }

  function openMeetingRowMenu(card, x, y, currentFolder) {
    const targets = state.selectedIds.has(card.id) ? [...state.selectedIds] : [card.id];
    const multi = targets.length > 1;
    openContextMenu(x, y, [
      { icon: 'listChecks', label: 'Select', run: () => { state.selectedIds.add(card.id); renderListView(currentFolder); } },
      { icon: 'folder', label: multi ? `Add ${targets.length} meetings to folder` : 'Add to folder', run: () => openBulkFolderMenu(targets, x, y, currentFolder) },
      { sep: true },
      {
        icon: 'trash', label: multi ? `Move ${targets.length} to Trash` : 'Move to Trash', danger: true,
        run: async () => {
          for (const id of targets) await api(`/api/meeting/${encodeURIComponent(id)}/trash`, { method: 'POST' });
          state.selectedIds.clear();
          showToast(multi ? `Moved ${targets.length} meetings to Trash` : 'Moved to Trash', {
            actionLabel: 'Undo',
            onAction: async () => {
              for (const id of targets) await api(`/api/meeting/${encodeURIComponent(id)}/restore`, { method: 'POST' });
              await refreshBootstrap();
              await loadCurrentView();
            },
          });
          await refreshBootstrap();
          await loadCurrentView();
        },
      },
    ]);
  }

  function openBulkFolderMenu(meetingIds, x, y, currentFolder) {
    const items = state.folders.map((f) => ({
      customHtml: `${folderGlyphHtml(f, 14)}<span class="menu-label">${esc(f.name)}</span>`,
      run: async () => {
        await api(`/api/folders/${encodeURIComponent(f.id)}/meetings`, { method: 'POST', body: { meetingIds, member: true } });
        state.selectedIds.clear();
        showToast(`Added to ${f.name}`);
        await refreshBootstrap();
        await loadCurrentView();
      },
    }));
    items.push({ sep: true });
    items.push({ icon: 'plus', label: 'New folder…', run: () => openFolderModal(null) });
    openContextMenu(x, y, items);
  }

  // --- Add Meetings to Folder Modal ---
  async function openAddMeetingsModal(folder) {
    const modal = $('add-meetings-modal');
    $('add-meetings-title').textContent = `Add meetings to ${folder.name}`;
    $('add-meetings-filter').value = '';
    const allRes = await api('/api/meetings?limit=200');
    const allCards = allRes.cards || [];
    const inFolder = new Set(state.cards.map((c) => c.id));

    const draw = () => {
      const q = $('add-meetings-filter').value.trim().toLowerCase();
      const filtered = q ? allCards.filter((c) => (c.title || '').toLowerCase().includes(q)) : allCards;
      const box = $('add-meetings-list');
      if (!filtered.length) {
        box.innerHTML = '<div class="search-empty">No matching meetings.</div>';
        return;
      }
      box.innerHTML = filtered.map((c) => {
        const checked = inFolder.has(c.id);
        return `
          <button class="add-meeting-row" data-mid="${esc(c.id)}" type="button">
            <span class="menu-check">${checked ? iconSvg('check', 15) : ''}</span>
            <span class="add-meeting-row-title">${esc(c.title || 'Untitled meeting')}</span>
            <span class="add-meeting-row-date">${esc(formatChipDate(c.startedAt))}</span>
          </button>
        `;
      }).join('');
      for (const btn of box.querySelectorAll('.add-meeting-row')) {
        btn.onclick = async () => {
          const mid = btn.dataset.mid;
          const member = !inFolder.has(mid);
          await api(`/api/meeting/${encodeURIComponent(mid)}/folder`, { method: 'POST', body: { folderId: folder.id, member } });
          if (member) inFolder.add(mid);
          else inFolder.delete(mid);
          draw();
          await refreshBootstrap();
        };
      }
    };
    draw();
    $('add-meetings-filter').oninput = draw;
    const close = async () => {
      modal.hidden = true;
      await loadCurrentView();
    };
    $('add-meetings-close').onclick = close;
    $('add-meetings-done').onclick = close;
    modal.onclick = (e) => { if (e.target === modal) close(); };
    modal.hidden = false;
    $('add-meetings-filter').focus();
  }

  // --- Copy / Export Markdown Helpers ---
  function buildTranscriptText(d) {
    const myLabel = state.settings?.myName || 'You';
    return d.segments
      .filter((s) => !s.hidden)
      .map((s) => {
        const who = s.track === 'me' ? myLabel : (s.speaker || 'Them');
        return `[${formatClock(s.startMs)}] ${who}: ${s.text}`;
      })
      .join('\n');
  }

  function buildExportMarkdown(d) {
    const parts = [`# ${d.title || 'Untitled meeting'}`];
    const dateStr = new Date(d.startedAt).toLocaleString();
    const dur = formatDurationShort(d);
    parts.push(`*${dateStr}${dur ? ` · ${dur}` : ''}*`);
    if (d.attendees && d.attendees.length) {
      parts.push(`**Attendees:** ${d.attendees.map((p) => displayPersonName(p)).join(', ')}`);
    }
    if (d.notes.enhanced && d.notes.enhanced.trim()) {
      parts.push('', '## Summary', '', d.notes.enhanced.trim());
    }
    if (d.notes.mine && d.notes.mine.trim()) {
      parts.push('', '## My Notes', '', d.notes.mine.trim());
    }
    const visSegs = d.segments.filter((s) => !s.hidden);
    if (visSegs.length) {
      parts.push('', '## Transcript', '');
      const myLabel = state.settings?.myName || 'You';
      for (const s of visSegs) {
        const who = s.track === 'me' ? myLabel : (s.speaker || 'Them');
        parts.push(`**[${formatClock(s.startMs)}] ${who}:** ${s.text}`);
      }
    }
    return parts.join('\n') + '\n';
  }

  async function copyText(text, label = 'Copied') {
    if (!text || !text.trim()) {
      showToast('Nothing to copy yet');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast(label);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      showToast(ok ? label : 'Could not access clipboard');
    }
  }

  // ====== NOTE SCREEN (Full Original Yogurt Editing + Draggable Notes + Persistent Audio!) ======
  function renderNoteView() {
    const d = state.detail;
    if (!d) return;
    $('topbar-title').textContent = d.title || 'Untitled meeting';

    // Top-right Note Menu (⋯)
    const topActions = $('topbar-actions');
    topActions.innerHTML = `
      <div class="chip-anchor">
        <button id="btn-note-menu" class="icon-btn" type="button" title="More" aria-haspopup="menu" aria-expanded="false">${iconSvg('ellipsis', 17)}</button>
        <div id="note-menu-popover" class="popover-card align-end menu-popover" role="menu" hidden></div>
      </div>
    `;
    $('btn-note-menu').onclick = (e) => {
      e.stopPropagation();
      state.noteMenuInFolders = false;
      togglePopover('noteMenu');
    };

    const mins = formatDurationMinutes(d);
    const content = $('content');
    content.innerHTML = `
      <div class="note-page">
        <header class="note-header note-page-width">
          ${d.trashedAt != null ? `
            <div class="trash-banner">
              <div class="trash-banner-left">${iconSvg('trash', 15)}<span>This note is in the Trash.</span></div>
              <div class="trash-banner-actions">
                <button id="banner-restore" class="btn" type="button">${iconSvg('rotateCcw', 13)}<span>Restore</span></button>
                <button id="banner-delete-forever" class="btn btn-danger" type="button">Delete forever</button>
              </div>
            </div>
          ` : ''}

          <div id="note-title-host" class="note-title-wrap"></div>

          <div class="note-meta-row">
            <div class="note-metadata" id="note-metadata"></div>
            <div class="note-header-actions">
              <div class="chip-anchor">
                <button id="btn-share-menu" class="btn btn-ghost" type="button" aria-haspopup="menu" aria-expanded="false">
                  ${iconSvg('share', 14)}<span>Share</span>
                </button>
                <div id="share-popover" class="popover-card align-end menu-popover" role="menu" hidden></div>
              </div>
            </div>
          </div>

          <div class="note-primary-tabs" id="note-primary-tabs">
            <div class="note-tabs-list" role="tablist">
              ${PANEL_IDS.map((id) => `
                <button id="tab-${id}" class="note-tab-btn draggable-tab" data-tab="${id}" role="tab" type="button" title="Click to open/focus · Drag to snap split or float">
                  <span>${PANEL_TITLES[id]}</span>
                  <span class="tab-drag-hint">${iconSvg('grip', 12)}</span>
                </button>
              `).join('')}
            </div>
            <div class="note-tab-tools" id="note-tab-tools"></div>
            <span class="note-tab-indicator" id="note-tab-indicator" aria-hidden="true"></span>
          </div>
        </header>

        <div class="note-workspace" id="note-workspace">
          <div class="note-dock-grid" id="note-dock-grid"></div>

          <button id="btn-back-to-playing" class="btn back-to-playing" type="button" hidden></button>

          <!-- Persistent Continuous Audio Player Pill (NEVER stops or resets across tabs or layouts!) -->
          <div id="player-dock" class="player-dock" ${d.tracks && d.tracks.length ? '' : 'hidden'}>
            <div class="transcript-player">
              <button id="player-play-btn" class="player-btn" type="button" aria-label="Play" title="Play">${iconSvg('play', 13)}</button>
              <span id="player-time-cur" class="player-clock start">0:00</span>
              <input id="player-scrubber" class="scrubber" type="range" min="0" max="100" step="0.1" value="0" aria-label="Playback position" />
              <span id="player-time-dur" class="player-clock end">0:00</span>
              <button id="player-speed-btn" class="player-speed-btn" type="button" title="Playback speed">1×</button>
              <div class="chip-anchor">
                <button id="player-more-btn" class="icon-btn-sm" type="button" title="Audio options">${iconSvg('ellipsis', 15)}</button>
                <div id="player-menu-popover" class="popover-card align-end menu-popover" style="top:auto;bottom:calc(100% + 8px);" role="menu" hidden></div>
              </div>
            </div>
          </div>
        </div>

        <footer class="note-footer">
          <div class="note-status">
            ${iconSvg('lock', 11)}
            <span id="note-save-status-text">Saved on this computer</span>
            ${mins != null ? `<span>·</span><span>${mins} min</span>` : ''}
          </div>
          <span>Yogurt Reader</span>
        </footer>
      </div>
    `;

    // Wire trash banner
    if ($('banner-restore')) {
      $('banner-restore').onclick = async () => {
        await api(`/api/meeting/${encodeURIComponent(d.id)}/restore`, { method: 'POST' });
        showToast('Restored from Trash');
        await refreshBootstrap();
        await loadCurrentView();
      };
    }
    if ($('banner-delete-forever')) {
      $('banner-delete-forever').onclick = async () => {
        if (!confirm('Permanently delete this meeting and any local audio?')) return;
        await api(`/api/meeting/${encodeURIComponent(d.id)}`, { method: 'DELETE' });
        showToast('Deleted permanently');
        navigate({ view: 'trash' });
      };
    }

    renderNoteTitle(false);
    renderNoteMetadata();
    wireShareMenu();
    wireNoteTabs();
    wireAudioPlayerUI();

    $('btn-back-to-playing').onclick = () => {
      state.userScrolledAway = false;
      state.awayDir = null;
      updateBackToPlayingBtn();
      scrollPlayingIntoView(true);
    };

    renderNotePanels();
    syncAudioDOM(true);
  }

  // --- Inline Click-to-Rename Title ---
  function renderNoteTitle(editing) {
    const d = state.detail;
    const host = $('note-title-host');
    if (!d || !host) return;
    if (!editing) {
      host.innerHTML = `<h1 class="note-title-type" style="margin:0"><button id="note-title-btn" class="note-title-btn" type="button" title="Click to rename">${esc(d.title || 'Untitled meeting')}</button></h1>`;
      $('note-title-btn').onclick = () => renderNoteTitle(true);
      return;
    }
    host.innerHTML = `<input id="note-title-input" class="note-title-type note-title-input" type="text" maxlength="200" value="${esc(d.title)}" aria-label="Meeting title" />`;
    const inp = $('note-title-input');
    inp.focus();
    inp.select();
    let cancelled = false;
    const save = async () => {
      const next = inp.value.trim();
      if (!cancelled && next && next !== d.title) {
        await api(`/api/meeting/${encodeURIComponent(d.id)}/rename`, { method: 'POST', body: { title: next } });
        d.title = next;
        $('topbar-title').textContent = next;
      }
      renderNoteTitle(false);
    };
    inp.onblur = save;
    inp.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
      if (e.key === 'Escape') { cancelled = true; inp.blur(); }
    };
  }

  // --- Header Meta Chips: Date | People (FULL editing!) | Folder ---
  function renderNoteMetadata() {
    const d = state.detail;
    const meta = $('note-metadata');
    if (!d || !meta) return;
    const myName = state.settings?.myName || '';
    const ppl = peopleChipLabel(d.attendees, myName, d.ownEmail);
    const peopleTooltip = (d.attendees || []).map((p) => (p.email ? `${displayPersonName(p)} <${p.email}>` : displayPersonName(p))).join(', ');
    const firstFolder = (d.folders || [])[0];
    const moreFolders = Math.max(0, (d.folders || []).length - 1);
    const folderLabel = firstFolder ? firstFolder.name : 'Add to folder';

    meta.innerHTML = `
      <div class="chip-anchor">
        <button id="chip-date" class="note-chip" type="button" aria-haspopup="dialog" aria-expanded="${state.activePopover === 'date'}">
          ${iconSvg('calendar', 14)}<span class="note-chip-text">${esc(formatChipDate(d.startedAt))}</span>
        </button>
        <div id="date-popover" class="popover-card date-popover" role="dialog" ${state.activePopover === 'date' ? '' : 'hidden'}></div>
      </div>

      <div class="chip-anchor">
        <button id="chip-people" class="note-chip" type="button" title="${esc(peopleTooltip)}" aria-haspopup="dialog" aria-expanded="${state.activePopover === 'people'}">
          ${iconSvg('users', 14)}<span class="note-chip-text">${esc(ppl.text)}${ppl.more > 0 ? ` +${ppl.more}` : ''}</span>
        </button>
        <div id="people-popover" class="popover-card people-card" role="dialog" aria-label="People" ${state.activePopover === 'people' ? '' : 'hidden'}></div>
      </div>

      <div class="chip-anchor">
        <button id="chip-folder" class="note-chip" type="button" title="${esc((d.folders || []).map((f) => f.name).join(', '))}" aria-haspopup="menu" aria-expanded="${state.activePopover === 'folder'}">
          ${firstFolder ? folderGlyphHtml(firstFolder, 14) : iconSvg('folder', 14)}
          <span class="note-chip-text">${esc(folderLabel)}${moreFolders > 0 ? ` +${moreFolders}` : ''}</span>
        </button>
        <div id="folder-chip-popover" class="popover-card menu-popover" role="menu" ${state.activePopover === 'folder' ? '' : 'hidden'}></div>
      </div>
    `;

    $('chip-date').onclick = (e) => { e.stopPropagation(); togglePopover('date'); };
    $('chip-people').onclick = (e) => {
      e.stopPropagation();
      state.peopleEditing = null;
      state.peopleQuery = '';
      state.peopleActiveSug = -1;
      const myNm = state.settings?.myName || '';
      const hasOthers = (d.attendees || []).some((p) => !sameStr(p.name, myNm));
      state.peopleAdding = !hasOthers;
      togglePopover('people');
      if (!state.peopleLoaded) {
        ensureKnownPeople().then(() => {
          if (state.activePopover === 'people') renderPeoplePopover();
        });
      }
    };
    $('chip-folder').onclick = (e) => { e.stopPropagation(); togglePopover('folder'); };

    if (state.activePopover === 'date') renderDatePopover();
    if (state.activePopover === 'people') renderPeoplePopover();
    if (state.activePopover === 'folder') renderFolderChipPopover();
  }

  function closeAllPopovers() {
    if (!state.activePopover) return;
    state.activePopover = null;
    for (const id of ['date-popover', 'people-popover', 'folder-chip-popover', 'share-popover', 'note-menu-popover', 'player-menu-popover']) {
      const el = $(id);
      if (el) el.hidden = true;
    }
    for (const id of ['chip-date', 'chip-people', 'chip-folder', 'btn-share-menu', 'btn-note-menu']) {
      const el = $(id);
      if (el) el.setAttribute('aria-expanded', 'false');
    }
    closeSpeakerPopover();
  }

  function togglePopover(which) {
    const was = state.activePopover;
    closeAllPopovers();
    if (was === which) return;
    state.activePopover = which;
    if (which === 'date') { $('date-popover').hidden = false; $('chip-date').setAttribute('aria-expanded', 'true'); renderDatePopover(); }
    if (which === 'people') { $('people-popover').hidden = false; $('chip-people').setAttribute('aria-expanded', 'true'); renderPeoplePopover(); }
    if (which === 'folder') { $('folder-chip-popover').hidden = false; $('chip-folder').setAttribute('aria-expanded', 'true'); renderFolderChipPopover(); }
    if (which === 'share') { $('share-popover').hidden = false; $('btn-share-menu').setAttribute('aria-expanded', 'true'); renderSharePopover(); }
    if (which === 'noteMenu') { $('note-menu-popover').hidden = false; $('btn-note-menu').setAttribute('aria-expanded', 'true'); renderNoteMenuPopover(); }
    if (which === 'playerMenu') { $('player-menu-popover').hidden = false; renderPlayerMenuPopover(); }
  }

  function renderDatePopover() {
    const d = state.detail;
    const pop = $('date-popover');
    if (!d || !pop) return;
    pop.onclick = (e) => e.stopPropagation();
    const fullDate = new Date(d.startedAt).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    const mins = formatDurationMinutes(d);
    const timeRange = d.endedAt && d.endedAt > d.startedAt + 60000
      ? `${formatTime(d.startedAt)} – ${formatTime(d.endedAt)}`
      : formatTime(d.startedAt);
    pop.innerHTML = `
      <h4>${esc(fullDate)}</h4>
      <div class="date-popover-line">${iconSvg('clock', 14)}<span>${esc(timeRange)}${mins != null ? ` · ${mins} min` : ''}</span></div>
      ${d.app ? `<div class="date-popover-line">${iconSvg('video', 14)}<span>${esc(d.app)}</span></div>` : ''}
    `;
  }

  // --- Full Original Yogurt People / Attendees Editor Popover ---
  function renderPeoplePopover() {
    const d = state.detail;
    const pop = $('people-popover');
    if (!d || !pop) return;
    pop.onclick = (e) => e.stopPropagation();

    if (state.peopleEditing) {
      const { index, person } = state.peopleEditing;
      pop.innerHTML = `
        <form id="attendee-edit-form" class="attendee-edit-form" novalidate>
          <h4>Edit attendee</h4>
          <label>Name
            <input id="att-edit-name" name="name" type="text" maxlength="200" value="${esc(displayPersonName(person))}" required />
          </label>
          <label>Email
            <input id="att-edit-email" name="email" type="email" maxlength="200" value="${esc(person.email || '')}" placeholder="Add email" spellcheck="false" />
          </label>
          <p id="att-edit-err" class="attendee-edit-error" hidden></p>
          <div class="attendee-edit-actions">
            <button id="att-edit-cancel" class="btn" type="button">Cancel</button>
            <button class="btn btn-primary" type="submit">Save</button>
          </div>
        </form>
      `;
      const nameIn = $('att-edit-name');
      const emailIn = $('att-edit-email');
      const errEl = $('att-edit-err');
      nameIn.focus();
      nameIn.select();
      $('att-edit-cancel').onclick = () => { state.peopleEditing = null; renderPeoplePopover(); };
      $('attendee-edit-form').onkeydown = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); state.peopleEditing = null; renderPeoplePopover(); }
      };
      $('attendee-edit-form').onsubmit = async (e) => {
        e.preventDefault();
        const name = nameIn.value.trim();
        const email = emailIn.value.trim();
        if (!name) { errEl.textContent = 'Enter a name.'; errEl.hidden = false; nameIn.focus(); return; }
        if (email && !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(email)) {
          errEl.textContent = 'Enter a valid email address.'; errEl.hidden = false; emailIn.focus(); return;
        }
        const res = await api(`/api/meeting/${encodeURIComponent(d.id)}/attendees`, {
          method: 'POST',
          body: { action: 'rename', index, name, email: email || null },
        });
        if (res.attendees) d.attendees = res.attendees;
        state.peopleEditing = null;
        refreshKnownPeople();
        renderNoteMetadata();
      };
      return;
    }

    const myName = state.settings?.myName || '';
    const ownEmail = d.ownEmail || null;
    const others = (d.attendees || [])
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => (ownEmail && p.email ? !sameStr(p.email, ownEmail) : !(myName && sameStr(p.name, myName))));
    const allRows = [
      { p: { name: myName || 'Me', email: ownEmail }, i: -1, mine: true },
      ...others,
    ];
    const groups = groupPeopleByDomain(allRows);

    const existingKeys = new Set((d.attendees || []).map(personKey));
    const q = state.peopleQuery.trim().toLowerCase();
    const suggestions = state.peopleAdding
      ? state.knownPeople
          .filter((p) => {
            if (existingKeys.has(personKey(p))) return false;
            if (myName && sameStr(p.name, myName)) return false;
            if (!q) return true;
            return displayPersonName(p).toLowerCase().includes(q) || (p.email && p.email.toLowerCase().includes(q));
          })
          .slice(0, 6)
      : [];

    pop.innerHTML = `
      <div class="people-list">
        ${groups.map((g) => `
          <section>
            <h4 class="company-heading">${esc(g.label || 'Other people')}</h4>
            <ul class="people-group-list">
              ${g.people.map(({ p, i, mine }) => {
                const nm = displayPersonName(p);
                return `
                  <li class="person-row">
                    <span class="person-initials">${esc(initialsOf(nm))}</span>
                    <div class="person-info">
                      ${mine
                        ? `<span>${esc(nm)} <span style="color:var(--muted)">(me)</span></span>`
                        : `<button class="person-name-btn" data-edit-idx="${i}" type="button" title="Edit attendee">${esc(nm)}</button>`
                      }
                      ${p.email ? `<span class="person-email">${esc(p.email)}</span>` : ''}
                    </div>
                    ${!mine ? `
                      <button class="person-action" data-edit-idx="${i}" type="button" title="Edit attendee">${iconSvg('pencil', 13)}</button>
                      <button class="person-action remove" data-rm-idx="${i}" type="button" title="Remove from meeting">${iconSvg('trash', 13)}</button>
                    ` : ''}
                  </li>
                `;
              }).join('')}
            </ul>
          </section>
        `).join('')}
      </div>
      <div class="people-add-section">
        ${!state.peopleAdding
          ? `<button id="btn-people-add-open" class="people-add-trigger" type="button">${iconSvg('plus', 14)}<span>Add an attendee</span></button>`
          : `<div class="people-add-wrap">
               <div class="people-add-field">
                 <input id="people-add-input" type="text" maxlength="200" value="${esc(state.peopleQuery)}" placeholder="Name or email" autocomplete="off" />
               </div>
               ${suggestions.length ? `
                 <ul class="people-suggestions">
                   ${suggestions.map((s, idx) => `
                     <li class="people-suggestion${idx === state.peopleActiveSug ? ' active' : ''}" data-sug-idx="${idx}">
                       <span class="person-initials" style="width:24px;height:24px;font-size:10px">${esc(initialsOf(displayPersonName(s)))}</span>
                       <div class="person-info">
                         <span class="person-name-btn" style="font-size:12.5px">${esc(displayPersonName(s))}</span>
                         ${s.email ? `<span class="person-email">${esc(s.email)}</span>` : ''}
                       </div>
                     </li>
                   `).join('')}
                 </ul>
               ` : ''}
               <p class="people-privacy">${iconSvg('lock', 12)}<span>Nothing is sent. This is only for your notes.</span></p>
             </div>`
        }
      </div>
    `;

    for (const btn of pop.querySelectorAll('[data-edit-idx]')) {
      btn.onclick = () => {
        const idx = Number(btn.dataset.editIdx);
        state.peopleEditing = { index: idx, person: d.attendees[idx] };
        renderPeoplePopover();
      };
    }
    for (const btn of pop.querySelectorAll('[data-rm-idx]')) {
      btn.onclick = async () => {
        const idx = Number(btn.dataset.rmIdx);
        const res = await api(`/api/meeting/${encodeURIComponent(d.id)}/attendees`, {
          method: 'POST',
          body: { action: 'remove', index: idx },
        });
        if (res.attendees) d.attendees = res.attendees;
        renderNoteMetadata();
        if (res.removed) {
          const removed = res.removed;
          showToast(`${displayPersonName(removed)} removed from meeting`, {
            ms: 7000,
            actionLabel: 'Undo',
            onAction: async () => {
              const undoRes = await api(`/api/meeting/${encodeURIComponent(d.id)}/attendees`, {
                method: 'POST',
                body: { action: 'add', index: idx, name: removed.name, email: removed.email },
              });
              if (undoRes.attendees && state.detail && state.detail.id === d.id) {
                state.detail.attendees = undoRes.attendees;
                renderNoteMetadata();
              }
            },
          });
        }
      };
    }

    if ($('btn-people-add-open')) {
      $('btn-people-add-open').onclick = () => {
        state.peopleAdding = true;
        renderPeoplePopover();
        const inp = $('people-add-input');
        if (inp) inp.focus();
      };
    }

    const addInput = $('people-add-input');
    if (addInput) {
      addInput.focus();
      addInput.setSelectionRange(addInput.value.length, addInput.value.length);

      const getSuggestions = () => {
        const qNow = state.peopleQuery.trim().toLowerCase();
        return state.knownPeople
          .filter((p) => {
            if (existingKeys.has(personKey(p))) return false;
            if (myName && sameStr(p.name, myName)) return false;
            if (!qNow) return true;
            return displayPersonName(p).toLowerCase().includes(qNow) || (p.email && p.email.toLowerCase().includes(qNow));
          })
          .slice(0, 6);
      };

      const commitAdd = async (person) => {
        if (!person) return;
        const res = await api(`/api/meeting/${encodeURIComponent(d.id)}/attendees`, {
          method: 'POST',
          body: { action: 'add', name: person.name, email: person.email },
        });
        if (res.attendees) d.attendees = res.attendees;
        state.peopleQuery = '';
        state.peopleActiveSug = -1;
        refreshKnownPeople();
        renderNoteMetadata();
      };

      const renderSuggestionsOnly = () => {
        const list = getSuggestions();
        let ul = pop.querySelector('.people-suggestions');
        if (!list.length) {
          if (ul) ul.remove();
          return;
        }
        if (!ul) {
          ul = document.createElement('ul');
          ul.className = 'people-suggestions';
          pop.querySelector('.people-add-field').insertAdjacentElement('afterend', ul);
        }
        ul.innerHTML = list.map((s, idx) => `
          <li class="people-suggestion${idx === state.peopleActiveSug ? ' active' : ''}" data-sug-idx="${idx}">
            <span class="person-initials" style="width:24px;height:24px;font-size:10px">${esc(initialsOf(displayPersonName(s)))}</span>
            <div class="person-info">
              <span class="person-name-btn" style="font-size:12.5px">${esc(displayPersonName(s))}</span>
              ${s.email ? `<span class="person-email">${esc(s.email)}</span>` : ''}
            </div>
          </li>
        `).join('');
        for (const li of ul.querySelectorAll('.people-suggestion')) {
          li.onmousedown = (e) => e.preventDefault();
          li.onclick = () => commitAdd(list[Number(li.dataset.sugIdx)]);
        }
      };

      addInput.oninput = () => {
        state.peopleQuery = addInput.value;
        state.peopleActiveSug = -1;
        renderSuggestionsOnly();
      };
      addInput.onkeydown = (e) => {
        const list = getSuggestions();
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAllPopovers(); return; }
        if (e.key === 'ArrowDown' && list.length) {
          e.preventDefault();
          state.peopleActiveSug = (state.peopleActiveSug + 1) % list.length;
          renderSuggestionsOnly();
        } else if (e.key === 'ArrowUp' && list.length) {
          e.preventDefault();
          state.peopleActiveSug = (state.peopleActiveSug - 1 + list.length) % list.length;
          renderSuggestionsOnly();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const chosen = state.peopleActiveSug >= 0 ? list[state.peopleActiveSug] : parsePersonInput(addInput.value);
          commitAdd(chosen);
        }
      };
      for (const li of pop.querySelectorAll('.people-suggestion')) {
        li.onmousedown = (e) => e.preventDefault();
        li.onclick = () => commitAdd(suggestions[Number(li.dataset.sugIdx)]);
      }
    }
  }

  // --- Folder Chip Checklist Popover ---
  function renderFolderChecklistInto(container, d) {
    const memberIds = new Set((d.folders || []).map((f) => f.id));
    container.innerHTML = `
      ${state.folders.map((f) => `
        <button class="menu-item" data-fid="${esc(f.id)}" type="button" role="menuitemcheckbox" aria-checked="${memberIds.has(f.id)}">
          ${folderGlyphHtml(f, 15)}
          <span class="menu-label">${esc(f.name)}</span>
          <span class="menu-check">${memberIds.has(f.id) ? iconSvg('check', 15) : ''}</span>
        </button>
      `).join('')}
      ${state.folders.length ? '<div class="menu-sep"></div>' : ''}
      <button class="menu-item" data-new-folder="1" type="button" role="menuitem">
        ${iconSvg('plus', 15)}<span class="menu-label">New folder…</span>
      </button>
    `;
    for (const btn of container.querySelectorAll('[data-fid]')) {
      btn.onclick = async () => {
        const fid = btn.dataset.fid;
        const member = !memberIds.has(fid);
        const res = await api(`/api/meeting/${encodeURIComponent(d.id)}/folder`, { method: 'POST', body: { folderId: fid, member } });
        if (Array.isArray(res.folders)) d.folders = res.folders;
        await refreshBootstrap();
        // Only refresh metadata chips + popover — NEVER tear down audio or active editor!
        renderNoteMetadata();
        if (state.activePopover === 'noteMenu') renderNoteMenuPopover();
      };
    }
    container.querySelector('[data-new-folder]').onclick = () => {
      closeAllPopovers();
      openFolderModal(null, async (made) => {
        if (made && state.detail && state.detail.id === d.id) {
          const res = await api(`/api/meeting/${encodeURIComponent(d.id)}/folder`, { method: 'POST', body: { folderId: made.id, member: true } });
          if (Array.isArray(res.folders)) d.folders = res.folders;
          await refreshBootstrap();
          renderNoteMetadata();
        }
      });
    };
  }

  function renderFolderChipPopover() {
    const d = state.detail;
    const pop = $('folder-chip-popover');
    if (!d || !pop) return;
    pop.onclick = (e) => e.stopPropagation();
    renderFolderChecklistInto(pop, d);
  }

  // --- Share Menu & Top-right Note Menu ---
  function wireShareMenu() {
    const btn = $('btn-share-menu');
    if (btn) btn.onclick = (e) => { e.stopPropagation(); togglePopover('share'); };
  }

  function renderSharePopover() {
    const d = state.detail;
    const pop = $('share-popover');
    if (!d || !pop) return;
    pop.onclick = (e) => e.stopPropagation();
    const hasSummary = !!(d.notes.enhanced && d.notes.enhanced.trim());
    pop.innerHTML = `
      <button class="menu-item" id="sh-summary" type="button" ${hasSummary ? '' : 'disabled'}>${iconSvg('copy', 15)}<span class="menu-label">Copy summary</span></button>
      <button class="menu-item" id="sh-notes" type="button">${iconSvg('copy', 15)}<span class="menu-label">Copy my notes</span></button>
      <button class="menu-item" id="sh-transcript" type="button">${iconSvg('copy', 15)}<span class="menu-label">Copy transcript</span></button>
      <div class="menu-sep"></div>
      <button class="menu-item" id="sh-export" type="button">${iconSvg('fileDown', 15)}<span class="menu-label">Save Markdown…</span></button>
    `;
    $('sh-summary').onclick = async () => { closeAllPopovers(); await flushAllNotes(); copyText(d.notes.enhanced, 'Copied summary'); };
    $('sh-notes').onclick = async () => { closeAllPopovers(); await flushAllNotes(); copyText(d.notes.mine, 'Copied my notes'); };
    $('sh-transcript').onclick = () => { closeAllPopovers(); copyText(buildTranscriptText(d), 'Copied transcript'); };
    $('sh-export').onclick = async () => {
      closeAllPopovers();
      await flushAllNotes();
      const safe = (d.title || 'meeting').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80);
      const res = await api('/api/export-markdown', {
        method: 'POST',
        body: { defaultName: `${safe}.md`, content: buildExportMarkdown(d) },
      });
      if (res.ok) showToast('Saved Markdown file');
    };
  }

  function renderNoteMenuPopover() {
    const d = state.detail;
    const pop = $('note-menu-popover');
    if (!d || !pop) return;
    pop.onclick = (e) => e.stopPropagation();
    if (state.noteMenuInFolders) {
      renderFolderChecklistInto(pop, d);
      return;
    }
    const trashed = d.trashedAt != null;
    pop.innerHTML = `
      <button class="menu-item" id="nm-rename" type="button">${iconSvg('pencil', 15)}<span class="menu-label">Rename</span></button>
      <button class="menu-item" id="nm-folders" type="button">${iconSvg('folder', 15)}<span class="menu-label">Add to folder</span>${iconSvg('chevronRight', 14)}</button>
      <div class="menu-sep"></div>
      ${trashed
        ? `<button class="menu-item" id="nm-restore" type="button">${iconSvg('rotateCcw', 15)}<span class="menu-label">Restore</span></button>
           <button class="menu-item danger" id="nm-delete" type="button">${iconSvg('trash', 15)}<span class="menu-label">Delete forever</span></button>`
        : `<button class="menu-item danger" id="nm-trash" type="button">${iconSvg('trash', 15)}<span class="menu-label">Move to Trash</span></button>`
      }
    `;
    $('nm-rename').onclick = () => { closeAllPopovers(); renderNoteTitle(true); };
    $('nm-folders').onclick = () => { state.noteMenuInFolders = true; renderNoteMenuPopover(); };
    if ($('nm-trash')) {
      $('nm-trash').onclick = async () => {
        closeAllPopovers();
        await flushAllNotes();
        const mid = d.id;
        await api(`/api/meeting/${encodeURIComponent(mid)}/trash`, { method: 'POST' });
        await refreshBootstrap();
        showToast('Moved to Trash', {
          actionLabel: 'Undo',
          onAction: async () => {
            await api(`/api/meeting/${encodeURIComponent(mid)}/restore`, { method: 'POST' });
            await refreshBootstrap();
            navigate({ view: 'note', id: mid });
          },
        });
        navigate({ view: 'home' });
      };
    }
    if ($('nm-restore')) {
      $('nm-restore').onclick = async () => {
        closeAllPopovers();
        await api(`/api/meeting/${encodeURIComponent(d.id)}/restore`, { method: 'POST' });
        showToast('Restored from Trash');
        await refreshBootstrap();
        await loadCurrentView();
      };
    }
    if ($('nm-delete')) {
      $('nm-delete').onclick = async () => {
        closeAllPopovers();
        if (!confirm('Permanently delete this meeting and any local audio?')) return;
        await api(`/api/meeting/${encodeURIComponent(d.id)}`, { method: 'DELETE' });
        showToast('Deleted permanently');
        navigate({ view: 'trash' });
      };
    }
  }

  // --- Unified 3-Panel Layout (1/2/3-way Windows-11 Snap Dock + Floating Panels) ---
  let lastSnapKey = '';
  function showSnapPreview(snap) {
    const el = $('snap-preview');
    const lbl = $('snap-preview-label');
    if (!el) return;
    if (!snap) {
      if (lastSnapKey !== '') {
        lastSnapKey = '';
        el.hidden = true;
      }
      return;
    }
    const p = snap.preview;
    const x = Math.round(p.left);
    const y = Math.round(p.top);
    const w = Math.round(p.width);
    const h = Math.round(p.height);
    const key = `${x},${y},${w},${h},${snap.label}`;
    if (key === lastSnapKey) return;
    lastSnapKey = key;
    el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
    if (lbl && lbl.textContent !== snap.label) lbl.textContent = snap.label;
    el.hidden = false;
  }

  function hideSnapPreview() {
    lastSnapKey = '';
    const el = $('snap-preview');
    if (el) el.hidden = true;
  }

  function positionTabIndicator() {
    const bar = $('note-primary-tabs');
    if (!bar) return;
    const activeBtn = bar.querySelector(`.note-tab-btn[data-tab="${state.layout.focused}"]`);
    if (!activeBtn) return;
    const barRect = bar.getBoundingClientRect();
    const btnRect = activeBtn.getBoundingClientRect();
    bar.style.setProperty('--tab-x', `${btnRect.left - barRect.left}px`);
    bar.style.setProperty('--tab-width', `${btnRect.width}px`);
  }

  function syncNoteTabBar() {
    const bar = $('note-primary-tabs');
    if (!bar) return;
    const multi = state.layout.docked.length > 1;
    for (const b of bar.querySelectorAll('.note-tab-btn')) {
      const id = b.dataset.tab;
      const isFocused = state.layout.focused === id;
      const isDocked = state.layout.docked.includes(id);
      const isFloating = Boolean(state.layout.floating[id]);
      b.classList.toggle('active', isFocused || isDocked);
      b.classList.toggle('is-split-open', multi && isDocked);
      b.classList.toggle('is-floating', isFloating);
      b.setAttribute('aria-selected', String(isFocused));
    }
    positionTabIndicator();
  }

  // Updates focus & z-index in place without tearing down active editors
  function focusPanelInDOM(id) {
    const prev = state.layout;
    const next = focusPanel(prev, id);
    state.layout = next;
    for (const el of document.querySelectorAll('.dock-pane, .floating-pane')) {
      const pid = el.dataset.panel;
      el.classList.toggle('focused', pid === next.focused);
      if (el.classList.contains('floating-pane') && next.floating[pid]) {
        el.style.zIndex = String(next.floating[pid].z);
      }
    }
    syncNoteTabBar();
  }

  function applyLayout(nextLayout) {
    for (const [id, ed] of Object.entries(state.editors)) {
      if (!state.detail) break;
      const side = id === 'mine' ? 'mine' : 'enhanced';
      const cur = ed.getMarkdown();
      if (cur !== (state.detail.notes[side] || '')) scheduleNoteSave(side, cur);
    }
    flushAllNotes().catch(() => {});
    hideToolbar();
    state.layout = normalizeLayout(nextLayout);
    saveLayoutPrefs();
    renderNotePanels();
  }

  function startDetachedDrag(panelId, downEvent, onDragged) {
    if (downEvent.button !== 0) return;
    const startX = downEvent.clientX;
    const startY = downEvent.clientY;
    const ghost = $('panel-drag-ghost');
    // Cache workspace & tab-bar geometry once per drag so pointermove never forces layout reflow
    const wsRect = $('note-workspace')?.getBoundingClientRect() || null;
    const tabsRect = $('note-primary-tabs')?.getBoundingClientRect() || null;
    let moved = false;
    let activeSnap = null;
    let pendingEv = null;
    let rafId = 0;

    const flushFrame = () => {
      rafId = 0;
      const ev = pendingEv;
      if (!ev) return;
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 10) {
        moved = true;
        if (onDragged) onDragged();
        ghost.textContent = PANEL_TITLES[panelId];
        ghost.hidden = false;
      }
      if (!moved) return;
      ghost.style.transform = `translate3d(${Math.round(ev.clientX + 12)}px, ${Math.round(ev.clientY + 12)}px, 0)`;
      activeSnap = computeSnapTarget(
        ev.clientX, ev.clientY,
        wsRect, tabsRect,
        state.layout.docked, panelId, false,
      );
      showSnapPreview(activeSnap);
    };

    const onMove = (ev) => {
      pendingEv = ev;
      if (!rafId) rafId = requestAnimationFrame(flushFrame);
    };

    const onUp = (ev) => {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      if (pendingEv) { pendingEv = ev; flushFrame(); }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      ghost.hidden = true;
      hideSnapPreview();
      if (!moved) return;
      if (activeSnap?.kind === 'tab') {
        applyLayout(closePanel(state.layout, panelId));
      } else if (activeSnap?.kind === 'dock') {
        applyLayout(dockPanel(state.layout, panelId, activeSnap.index));
      } else {
        const prev = state.layout.floating[panelId] || {};
        const w = prev.w || 420;
        const h = prev.h || 480;
        const rect = clampFloatingRect({
          x: ev.clientX - w / 2,
          y: Math.max(ev.clientY - 20, 96),
          w, h,
        }, window.innerWidth, window.innerHeight);
        applyLayout(floatPanel(state.layout, panelId, rect));
      }
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
  }

  function wireNoteTabs() {
    const bar = $('note-primary-tabs');
    if (!bar) return;
    for (const btn of bar.querySelectorAll('.note-tab-btn')) {
      const id = btn.dataset.tab;
      let dragged = false;
      btn.addEventListener('pointerdown', (e) => {
        dragged = false;
        startDetachedDrag(id, e, () => { dragged = true; });
      });
      // Supports both pointer clicks and keyboard Enter/Space activation
      btn.onclick = () => {
        if (dragged) { dragged = false; return; }
        if (state.layout.docked.includes(id) || state.layout.floating[id]) {
          focusPanelInDOM(id);
          saveLayoutPrefs();
        } else {
          applyLayout(clickTab(state.layout, id));
        }
      };
    }
  }

  function wireDockedSplitter(splitter, leftIdx, grid) {
    splitter.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      splitter.classList.add('active');
      const panes = [...grid.querySelectorAll(':scope > .dock-pane')];
      const leftPane = panes[leftIdx];
      const rightPane = panes[leftIdx + 1];
      if (!leftPane || !rightPane) return;
      const startX = e.clientX;
      const startLeftW = leftPane.getBoundingClientRect().width;
      const startRightW = rightPane.getBoundingClientRect().width;
      const pairPx = startLeftW + startRightW;
      const pairWeight = (state.layout.weights[leftIdx] || 1) + (state.layout.weights[leftIdx + 1] || 1);
      const minPx = Math.min(220, pairPx * 0.35);
      let latestX = startX;
      let rafId = 0;

      const applyResize = () => {
        rafId = 0;
        const nextLeftPx = Math.max(minPx, Math.min(pairPx - minPx, startLeftW + (latestX - startX)));
        const frac = nextLeftPx / Math.max(1, pairPx);
        state.layout.weights[leftIdx] = +(pairWeight * frac).toFixed(4);
        state.layout.weights[leftIdx + 1] = +(pairWeight * (1 - frac)).toFixed(4);
        leftPane.style.flex = `${state.layout.weights[leftIdx]} 1 0`;
        rightPane.style.flex = `${state.layout.weights[leftIdx + 1]} 1 0`;
      };
      const onMove = (ev) => {
        latestX = ev.clientX;
        if (!rafId) rafId = requestAnimationFrame(applyResize);
      };
      const onUp = () => {
        if (rafId) { cancelAnimationFrame(rafId); applyResize(); }
        splitter.classList.remove('active');
        saveLayoutPrefs();
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp);
    });
  }

  function wireFloatingPaneEvents(pane, header, id) {
    pane.addEventListener('pointerdown', () => focusPanelInDOM(id));

    header.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button') || e.target.closest('input') || e.button !== 0) return;
      e.preventDefault();
      pane.classList.add('dragging');
      const startX = e.clientX;
      const startY = e.clientY;
      const origRect = pane.getBoundingClientRect();
      const paneW = origRect.width;
      const paneH = origRect.height;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const wsRect = $('note-workspace')?.getBoundingClientRect() || null;
      const tabsRect = $('note-primary-tabs')?.getBoundingClientRect() || null;
      let activeSnap = null;
      let latestEv = null;
      let rafId = 0;

      const flushMove = () => {
        rafId = 0;
        const ev = latestEv;
        if (!ev) return;
        const r = state.layout.floating[id];
        if (!r) return;
        const nextX = Math.round(Math.max(8, Math.min(vw - paneW - 8, origRect.left + (ev.clientX - startX))));
        const nextY = Math.round(Math.max(48, Math.min(vh - paneH - 8, origRect.top + (ev.clientY - startY))));
        r.x = nextX;
        r.y = nextY;
        // Move via compositor transform during drag — zero layout reflow on every mouse frame!
        pane.style.transform = `translate3d(${nextX - Math.round(origRect.left)}px, ${nextY - Math.round(origRect.top)}px, 0)`;

        activeSnap = computeSnapTarget(
          ev.clientX, ev.clientY,
          wsRect, tabsRect,
          state.layout.docked, id, true,
        );
        showSnapPreview(activeSnap);
      };

      const onMove = (ev) => {
        latestEv = ev;
        if (!rafId) rafId = requestAnimationFrame(flushMove);
      };
      const onUp = () => {
        if (rafId) { cancelAnimationFrame(rafId); flushMove(); }
        pane.classList.remove('dragging');
        pane.style.transform = '';
        const r = state.layout.floating[id];
        if (r) {
          pane.style.left = `${r.x}px`;
          pane.style.top = `${r.y}px`;
        }
        hideSnapPreview();
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (activeSnap?.kind === 'tab') {
          applyLayout(closePanel(state.layout, id));
        } else if (activeSnap?.kind === 'dock') {
          applyLayout(dockPanel(state.layout, id, activeSnap.index));
        } else {
          saveLayoutPrefs();
        }
      };
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp);
    });

    for (const handle of pane.querySelectorAll('.floating-resize')) {
      handle.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const dir = handle.dataset.resize;
        const startX = e.clientX;
        const startY = e.clientY;
        const rect = pane.getBoundingClientRect();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        let latestEv = null;
        let rafId = 0;

        const flushResize = () => {
          rafId = 0;
          const ev = latestEv;
          if (!ev) return;
          const r = state.layout.floating[id];
          if (!r) return;
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          let { left, top, width, height } = rect;
          if (dir.includes('e')) width = Math.max(280, Math.min(vw - left - 12, rect.width + dx));
          if (dir.includes('w')) {
            const nextW = Math.max(280, Math.min(rect.right - 12, rect.width - dx));
            left = rect.right - nextW;
            width = nextW;
          }
          if (dir.includes('s')) height = Math.max(220, Math.min(vh - top - 12, rect.height + dy));
          r.x = Math.round(left);
          r.y = Math.round(top);
          r.w = Math.round(width);
          r.h = Math.round(height);
          pane.style.left = `${r.x}px`;
          pane.style.width = `${r.w}px`;
          pane.style.height = `${r.h}px`;
        };
        const onMove = (ev) => {
          latestEv = ev;
          if (!rafId) rafId = requestAnimationFrame(flushResize);
        };
        const onUp = () => {
          if (rafId) { cancelAnimationFrame(rafId); flushResize(); }
          saveLayoutPrefs();
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove, { passive: true });
        window.addEventListener('pointerup', onUp);
      });
    }
  }

  function clampAllFloatingPanes() {
    const host = $('floating-panels-host');
    if (!host) return;
    let idx = 0;
    for (const pane of host.querySelectorAll('.floating-pane')) {
      const id = pane.dataset.panel;
      const r = state.layout.floating[id];
      if (!r) continue;
      const c = clampFloatingRect(r, window.innerWidth, window.innerHeight, idx++);
      Object.assign(r, c);
      pane.style.left = `${c.x}px`;
      pane.style.top = `${c.y}px`;
      pane.style.width = `${c.w}px`;
      pane.style.height = `${c.h}px`;
    }
  }

  function createPaneHeader(id, isFloating) {
    const header = document.createElement('div');
    header.className = 'pane-header';
    const modeAction = isFloating
      ? `<button class="icon-btn-sm" data-pane-dock type="button" title="Snap dock into workspace">${iconSvg('dockRight', 14)}</button>`
      : `<button class="icon-btn-sm" data-pane-float type="button" title="Pop out as floating window">${iconSvg('floatPanel', 14)}</button>`;
    header.innerHTML = `
      <span class="pane-grip" aria-hidden="true">${iconSvg('grip', 13)}</span>
      <span class="pane-title">${PANEL_TITLES[id]}</span>
      ${id !== 'transcript' ? '<span class="pane-save-status"></span>' : ''}
      <div class="pane-tools"></div>
      <div class="pane-actions">
        ${modeAction}
        <button class="icon-btn-sm" data-pane-close type="button" title="Return to tab bar">${iconSvg('x', 14)}</button>
      </div>
    `;
    if (isFloating) {
      header.querySelector('[data-pane-dock]').onclick = (e) => {
        e.stopPropagation();
        applyLayout(dockPanel(state.layout, id, state.layout.docked.length));
      };
    } else {
      header.querySelector('[data-pane-float]').onclick = (e) => {
        e.stopPropagation();
        const rect = clampFloatingRect(state.layout.floating[id], window.innerWidth, window.innerHeight, Object.keys(state.layout.floating).length);
        applyLayout(floatPanel(state.layout, id, rect));
      };
    }
    header.querySelector('[data-pane-close]').onclick = (e) => {
      e.stopPropagation();
      applyLayout(closePanel(state.layout, id));
    };
    return header;
  }

  function renderNotePanels() {
    const d = state.detail;
    const grid = $('note-dock-grid');
    const floatHost = $('floating-panels-host');
    const tabTools = $('note-tab-tools');
    if (!d || !grid || !floatHost) return;

    // Remember scroll offset of every open panel before re-mounting
    const savedScroll = {};
    for (const [id, host] of Object.entries(state.panelHosts)) {
      if (host.scrollEl) savedScroll[id] = host.scrollEl.scrollTop;
    }

    destroyAllEditors();
    state.panelHosts = {};
    state.segWrapById.clear();
    state.highlightedSegIds.clear();
    state.findHits = [];
    if (state.audio) {
      state.audio.activeWrapEl = null;
      state.audio.activeTurnEl = null;
    }
    grid.innerHTML = '';
    floatHost.innerHTML = '';
    if (tabTools) tabTools.innerHTML = '';

    const { docked, weights, floating, focused } = state.layout;
    const single = docked.length === 1;

    // 1. Render 1, 2, or 3 docked columns side by side
    docked.forEach((id, idx) => {
      if (idx > 0) {
        const splitter = document.createElement('div');
        splitter.className = 'dock-splitter';
        splitter.title = 'Drag to resize panels';
        wireDockedSplitter(splitter, idx - 1, grid);
        grid.appendChild(splitter);
      }

      const pane = document.createElement('section');
      pane.className = `dock-pane${single ? ' single' : ''}${focused === id ? ' focused' : ''}`;
      pane.dataset.panel = id;
      pane.style.flex = `${weights[idx] || 1} 1 0`;
      pane.addEventListener('pointerdown', () => focusPanelInDOM(id));

      let toolsEl = tabTools;
      if (!single) {
        const header = createPaneHeader(id, false);
        header.addEventListener('pointerdown', (e) => {
          if (e.target.closest('button') || e.target.closest('input')) return;
          startDetachedDrag(id, e, null);
        });
        toolsEl = header.querySelector('.pane-tools');
        pane.appendChild(header);
      }

      const scrollEl = document.createElement('div');
      scrollEl.className = 'dock-pane-scroll';
      const bodyEl = document.createElement('div');
      bodyEl.className = `dock-pane-inner${single ? ' note-page-width' : ''}`;
      scrollEl.appendChild(bodyEl);
      pane.appendChild(scrollEl);
      grid.appendChild(pane);

      state.panelHosts[id] = { scrollEl, bodyEl, toolsEl, compact: !single, single };
      mountPanel(id);
      if (savedScroll[id]) scrollEl.scrollTop = savedScroll[id];
    });

    // 2. Render any floating panels
    let floatIdx = 0;
    for (const id of PANEL_IDS) {
      const r = floating[id];
      if (!r) continue;
      const c = clampFloatingRect(r, window.innerWidth, window.innerHeight, floatIdx++);
      Object.assign(r, c);

      const pane = document.createElement('section');
      pane.className = `floating-pane${focused === id ? ' focused' : ''}`;
      pane.dataset.panel = id;
      pane.setAttribute('role', 'dialog');
      pane.setAttribute('aria-label', PANEL_TITLES[id]);
      pane.style.left = `${c.x}px`;
      pane.style.top = `${c.y}px`;
      pane.style.width = `${c.w}px`;
      pane.style.height = `${c.h}px`;
      pane.style.zIndex = String(r.z || 66);

      const header = createPaneHeader(id, true);
      const bodyEl = document.createElement('div');
      bodyEl.className = 'floating-pane-body';
      pane.appendChild(header);
      pane.appendChild(bodyEl);

      for (const dir of ['se', 'sw', 'e', 'w', 's']) {
        const h = document.createElement('div');
        h.className = `floating-resize resize-${dir}`;
        h.dataset.resize = dir;
        h.setAttribute('aria-hidden', 'true');
        pane.appendChild(h);
      }
      wireFloatingPaneEvents(pane, header, id);
      floatHost.appendChild(pane);

      state.panelHosts[id] = { scrollEl: bodyEl, bodyEl, toolsEl: header.querySelector('.pane-tools'), compact: true, single: false };
      mountPanel(id);
      if (savedScroll[id]) bodyEl.scrollTop = savedScroll[id];
    }

    syncNoteTabBar();
    updateBackToPlayingBtn();
    updateSaveStatusUI();
  }

  function mountPanel(id) {
    const d = state.detail;
    const host = state.panelHosts[id];
    if (!d || !host) return;

    if (id === 'transcript') {
      if (!host.scrollEl._wheelWired) {
        host.scrollEl._wheelWired = true;
        host.scrollEl.addEventListener('wheel', () => {
          if (isPanelOpen(state.layout, 'transcript') && state.audio && state.audio.playing) {
            state.userScrolledAway = true;
            checkAwayDirection(document.querySelector('.seg-wrap[data-playing="true"]'));
          }
        }, { passive: true });
      }
      renderTranscriptPanel(d, host.toolsEl, host.bodyEl, host.single);
      return;
    }

    const isSummary = id === 'summary';
    if (host.single && host.toolsEl) {
      host.toolsEl.innerHTML = `<button id="btn-popout-active" class="icon-btn" type="button" title="Pop out ${PANEL_TITLES[id]} (or drag any tab to snap split)">${iconSvg('popout', 15)}</button>`;
      $('btn-popout-active').onclick = () => {
        const rect = clampFloatingRect(state.layout.floating[id], window.innerWidth, window.innerHeight, Object.keys(state.layout.floating).length);
        applyLayout(floatPanel(state.layout, id, rect));
      };
    }
    if (state.editors[id]) state.editors[id].destroy();
    state.editors[id] = createRichEditor(host.bodyEl, {
      markdown: isSummary ? (d.notes.enhanced || '') : (d.notes.mine || ''),
      enhanced: isSummary,
      compact: host.compact,
      label: PANEL_TITLES[id],
      placeholder: isSummary ? 'Click here to write or edit the summary…' : 'You can add notes here to guide the summary.',
      onChange: (md) => scheduleNoteSave(isSummary ? 'enhanced' : 'mine', md),
      onBlur: () => flushNoteSide(isSummary ? 'enhanced' : 'mine'),
      onFlush: (notify) => flushNoteSide(isSummary ? 'enhanced' : 'mine', notify),
    });
  }

  // Re-renders ONLY the transcript panel in-place so open My notes / Summary editors keep focus
  function rerenderTranscript() {
    if (state.panelHosts.transcript) mountPanel('transcript');
  }

  // --- Persistent Floating Audio Player Wiring ---
  function wireAudioPlayerUI() {
    const playBtn = $('player-play-btn');
    const scrubber = $('player-scrubber');
    const speedBtn = $('player-speed-btn');
    const moreBtn = $('player-more-btn');
    if (!playBtn) return;

    playBtn.onclick = () => { if (state.audio) state.audio.toggle(); };
    scrubber.oninput = (e) => { if (state.audio) state.audio.seek(Number(e.target.value), true); };
    speedBtn.onclick = () => { if (state.audio) state.audio.cycleRate(); };
    moreBtn.onclick = (e) => { e.stopPropagation(); togglePopover('playerMenu'); };
  }

  function renderPlayerMenuPopover() {
    const d = state.detail;
    const pop = $('player-menu-popover');
    if (!d || !pop) return;
    pop.onclick = (e) => e.stopPropagation();
    pop.innerHTML = `
      <button class="menu-item" id="pm-back15" type="button">${iconSvg('rotateCcw', 14)}<span class="menu-label">Back 15 seconds</span></button>
      <button class="menu-item" id="pm-fwd15" type="button">${iconSvg('redo', 14)}<span class="menu-label">Forward 15 seconds</span></button>
      <div class="menu-sep"></div>
      <button class="menu-item danger" id="pm-del-audio" type="button">${iconSvg('trash', 14)}<span class="menu-label">Delete audio</span></button>
    `;
    $('pm-back15').onclick = () => { closeAllPopovers(); if (state.audio) state.audio.seek(state.audio.currentTime - 15, true); };
    $('pm-fwd15').onclick = () => { closeAllPopovers(); if (state.audio) state.audio.seek(state.audio.currentTime + 15, true); };
    $('pm-del-audio').onclick = async () => {
      closeAllPopovers();
      if (!confirm('Delete audio? Your transcript and notes stay.')) return;
      destroyAudio();
      await api(`/api/meeting/${encodeURIComponent(d.id)}/audio`, { method: 'DELETE' });
      d.tracks = [];
      $('player-dock').hidden = true;
      showToast('Audio deleted');
      rerenderTranscript();
    };
  }

  // --- Transcript Inline Editing + Undo/Redo + Speaker Rename ---
  let trFindTimer = null;

  function highlightTextHtml(text, qLower, counterRef) {
    if (!qLower) return esc(text);
    const lower = text.toLowerCase();
    if (lower.length !== text.length) return esc(text);
    let out = '', cur = 0;
    while (true) {
      const idx = lower.indexOf(qLower, cur);
      if (idx < 0) { out += esc(text.slice(cur)); break; }
      out += esc(text.slice(cur, idx));
      out += `<mark class="find-hit" data-hit="${counterRef.n++}">${esc(text.slice(idx, idx + qLower.length))}</mark>`;
      cur = idx + qLower.length;
    }
    return out;
  }

  function updateTranscriptFindCursor() {
    const hits = state.findHits;
    const countEl = $('tr-find-count');
    const q = state.findOpen ? state.findQuery.trim() : '';
    for (const h of hits) h.classList.remove('current');
    if (!hits.length) {
      if (countEl) countEl.textContent = q ? '0 of 0' : '';
      return;
    }
    state.findIndex = ((state.findIndex % hits.length) + hits.length) % hits.length;
    const cur = hits[state.findIndex];
    if (cur && cur.isConnected) {
      cur.classList.add('current');
      cur.scrollIntoView({ block: 'center' });
    }
    if (countEl) countEl.textContent = `${state.findIndex + 1} of ${hits.length}`;
  }

  // Incremental in-place transcript find: NEVER rebuilds the transcript DOM or destroys #tr-find-input while typing!
  function applyTranscriptFind() {
    const host = state.panelHosts.transcript;
    if (!host) return;
    const q = state.findOpen ? state.findQuery.trim() : '';
    const qLower = q.toLowerCase();

    // Clear previously highlighted segments back to plain text
    for (const segId of state.highlightedSegIds) {
      const wrap = state.segWrapById.get(segId);
      const span = wrap?.querySelector('.seg-text');
      const seg = state.segById.get(segId);
      if (span && seg && span.contentEditable !== 'plaintext-only') {
        span.textContent = seg.text;
      }
    }
    state.highlightedSegIds.clear();
    state.findHits = [];

    if (qLower) {
      const counterRef = { n: 0 };
      for (const seg of state.visibleSegments) {
        if (!seg.text.toLowerCase().includes(qLower)) continue;
        const wrap = state.segWrapById.get(seg.id);
        const span = wrap?.querySelector('.seg-text');
        if (!span || span.contentEditable === 'plaintext-only') continue;
        span.innerHTML = highlightTextHtml(seg.text, qLower, counterRef);
        state.highlightedSegIds.add(seg.id);
        for (const m of span.querySelectorAll('mark.find-hit')) state.findHits.push(m);
      }
    }
    updateTranscriptFindCursor();
  }

  function renderTranscriptToolbar(d, tools, single) {
    if (!tools) return;
    const canUndo = state.transcriptUndo.length > 0;
    const canRedo = state.transcriptRedo.length > 0;
    const showHistory = canUndo || canRedo;
    const btnCls = single ? 'icon-btn' : 'icon-btn-sm';

    tools.innerHTML = `
      <button id="btn-tr-undo" class="${btnCls}" type="button" title="Undo transcript edit (Ctrl+Z)" ${canUndo ? '' : 'disabled'} ${showHistory ? '' : 'hidden'}>${iconSvg('undo', 14)}</button>
      <button id="btn-tr-redo" class="${btnCls}" type="button" title="Redo transcript edit (Ctrl+Shift+Z)" ${canRedo ? '' : 'disabled'} ${showHistory ? '' : 'hidden'}>${iconSvg('redo', 14)}</button>
      ${d.hiddenCount > 0 ? `<button id="btn-toggle-echo" class="btn btn-ghost" style="height:26px;font-size:11px;padding:0 7px" type="button">${state.showHiddenEcho ? 'Hide' : 'Show'} echo (${d.hiddenCount})</button>` : ''}
      ${state.findOpen ? `
        <div class="tr-find-box">
          ${iconSvg('search', 13)}
          <input id="tr-find-input" type="text" value="${esc(state.findQuery)}" placeholder="Search transcript…" autocomplete="off" />
          <span id="tr-find-count" class="tr-find-count"></span>
          <button id="tr-find-prev" class="icon-btn-sm" type="button" title="Previous match">${iconSvg('chevronUp', 13)}</button>
          <button id="tr-find-next" class="icon-btn-sm" type="button" title="Next match">${iconSvg('chevronDown', 13)}</button>
          <button id="tr-find-close" class="icon-btn-sm" type="button" title="Close (Esc)">${iconSvg('x', 13)}</button>
        </div>
      ` : `<button id="btn-find-tr" class="${btnCls}" type="button" title="Search transcript (Ctrl+F)">${iconSvg('search', 14)}</button>`}
      ${single ? `<button id="btn-popout-active" class="icon-btn" type="button" title="Pop out Transcript (or drag any tab to snap split)">${iconSvg('popout', 15)}</button>` : ''}
    `;

    if ($('btn-popout-active')) {
      $('btn-popout-active').onclick = () => {
        const rect = clampFloatingRect(state.layout.floating.transcript, window.innerWidth, window.innerHeight, Object.keys(state.layout.floating).length);
        applyLayout(floatPanel(state.layout, 'transcript', rect));
      };
    }
    if ($('btn-tr-undo')) $('btn-tr-undo').onclick = () => undoTranscript();
    if ($('btn-tr-redo')) $('btn-tr-redo').onclick = () => redoTranscript();
    if ($('btn-toggle-echo')) {
      $('btn-toggle-echo').onclick = () => { state.showHiddenEcho = !state.showHiddenEcho; rerenderTranscript(); };
    }
    if ($('btn-find-tr')) {
      $('btn-find-tr').onclick = () => openTranscriptFind();
    }
    if (state.findOpen) {
      const input = $('tr-find-input');
      input.oninput = () => {
        state.findQuery = input.value;
        state.findIndex = 0;
        clearTimeout(trFindTimer);
        trFindTimer = setTimeout(() => applyTranscriptFind(), 70);
      };
      input.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          clearTimeout(trFindTimer);
          if (state.findQuery !== input.value) { state.findQuery = input.value; applyTranscriptFind(); }
          state.findIndex += e.shiftKey ? -1 : 1;
          updateTranscriptFindCursor();
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          closeTranscriptFind();
        }
      };
      $('tr-find-prev').onclick = () => { state.findIndex--; updateTranscriptFindCursor(); };
      $('tr-find-next').onclick = () => { state.findIndex++; updateTranscriptFindCursor(); };
      $('tr-find-close').onclick = () => closeTranscriptFind();
    }
  }

  function openTranscriptFind() {
    const host = state.panelHosts.transcript;
    if (!state.detail || !host) return;
    if (!state.findOpen) {
      state.findOpen = true;
      renderTranscriptToolbar(state.detail, host.toolsEl, host.single);
      applyTranscriptFind();
    }
    const inp = $('tr-find-input');
    if (inp) { inp.focus(); inp.select(); }
  }

  function closeTranscriptFind() {
    clearTimeout(trFindTimer);
    const host = state.panelHosts.transcript;
    state.findOpen = false;
    state.findQuery = '';
    state.findIndex = 0;
    applyTranscriptFind();
    if (state.detail && host) renderTranscriptToolbar(state.detail, host.toolsEl, host.single);
  }

  function renderTranscriptPanel(d, tools, body, single) {
    renderTranscriptToolbar(d, tools, single);

    const segs = d.segments.filter((s) => state.showHiddenEcho || !s.hidden);
    state.visibleSegments = segs;
    state.segById = new Map(d.segments.map((s) => [s.id, s]));
    state.segWrapById = new Map();
    state.highlightedSegIds.clear();
    state.findHits = [];

    if (!segs.length) {
      state.transcriptTurns = [];
      body.innerHTML = `<div class="empty-state" style="margin:48px auto"><div class="empty-tile">${iconSvg('audioLines', 24)}</div><p>No transcript lines saved for this meeting.</p></div>`;
      return;
    }

    // Group into turns (30s) and speech bubbles (1.5s pause) — exact match to app/src/shared/transcript.ts!
    const turns = [];
    for (const s of segs) {
      const prevTurn = turns[turns.length - 1];
      const prevLine = prevTurn ? prevTurn.lines[prevTurn.lines.length - 1] : null;
      const sameTurn = prevLine
        && prevLine.track === s.track
        && (prevLine.speaker || '') === (s.speaker || '')
        && (s.startMs - prevLine.endMs) < 30000;
      if (sameTurn) {
        prevTurn.lines.push(s);
      } else {
        turns.push({ track: s.track, speaker: s.speaker, speakerColor: s.speakerColor, startMs: s.startMs, lines: [s] });
      }
    }
    state.transcriptTurns = turns;

    const playable = !!(d.tracks && d.tracks.length);
    const myLabel = state.settings?.myName || 'You';
    const html = ['<ol class="transcript-list" id="transcript-list">'];

    turns.forEach((turn, turnIdx) => {
      const isMe = turn.track === 'me';
      const speakerLabel = isMe ? myLabel : (turn.speaker || 'Them');
      const colorName = !isMe && turn.speakerColor != null ? SPEAKER_COLORS[turn.speakerColor % SPEAKER_COLORS.length] : null;
      const turnSegIds = turn.lines.map((l) => l.id);

      // Group turn lines into bubbles (1.5s gap starts a new bubble)
      const bubbles = [];
      for (const l of turn.lines) {
        const curB = bubbles[bubbles.length - 1];
        const lastInB = curB ? curB[curB.length - 1] : null;
        if (lastInB && (l.startMs - lastInB.endMs) < 1500) curB.push(l);
        else bubbles.push([l]);
      }

      html.push(`<li class="transcript-turn${isMe ? ' me' : ''}" data-turn-idx="${turnIdx}">`);
      html.push(
        `<div class="turn-head">` +
          (!isMe
            ? `<button class="turn-speaker-btn" type="button" ${colorName ? `data-folder-color="${colorName}"` : ''} data-speaker-turn="${turnIdx}" data-seg-ids="${turnSegIds.join(',')}" title="Click to rename speaker">${esc(speakerLabel)}</button>`
            : `<span class="turn-speaker-btn me-speaker">${esc(speakerLabel)}</span>`) +
          `<button class="turn-time-btn${playable ? ' playable' : ''}" type="button" data-play-ms="${turn.startMs}" title="${playable ? `Play from ${formatClock(turn.startMs)}` : formatClock(turn.startMs)}">${formatClock(turn.startMs)}</button>` +
        `</div>`
      );

      for (const b of bubbles) {
        html.push(`<p class="bubble ${isMe ? 'bubble-me' : 'bubble-them'}">`);
        b.forEach((l, li) => {
          if (li > 0) html.push(' ');
          html.push(
            `<span class="seg-wrap${l.hidden ? ' hidden-echo' : ''}" data-seg-id="${l.id}" data-ms="${l.startMs}">` +
              `<span class="seg-text" data-seg-id="${l.id}" title="Click to edit${playable ? ' · Click time to play' : ''}">${esc(l.text)}</span>` +
              (playable ? `<button class="seg-play-time" type="button" data-play-ms="${l.startMs}" title="Play from ${formatClock(l.startMs)}">${formatClock(l.startMs)}</button>` : '') +
            `</span>`
          );
        });
        html.push('</p>');
      }
      html.push('</li>');
    });
    html.push('</ol>');
    body.innerHTML = html.join('');

    // Build O(1) DOM lookup map for playback highlight & incremental Ctrl+F
    for (const wrap of body.querySelectorAll('.seg-wrap')) {
      state.segWrapById.set(Number(wrap.dataset.segId), wrap);
    }

    // Attach 2 delegated listeners instead of thousands of per-segment closures!
    if (!body._trDelegated) {
      body._trDelegated = true;
      body.addEventListener('pointerup', (e) => {
        if (e.button !== 0) return;
        const span = e.target.closest('.seg-text');
        if (!span || !body.contains(span)) return;
        const canPlay = !!(state.detail?.tracks && state.detail.tracks.length);
        if (e.altKey && canPlay && state.audio) {
          const wrap = span.closest('.seg-wrap');
          if (wrap) state.audio.playFrom(Number(wrap.dataset.ms));
          return;
        }
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && (!span.contains(sel.anchorNode) || !span.contains(sel.focusNode))) return;
        enterInlineSegmentEdit(span, e);
      });
      body.addEventListener('click', (e) => {
        const playBtn = e.target.closest('[data-play-ms]');
        if (playBtn && body.contains(playBtn)) {
          const canPlay = !!(state.detail?.tracks && state.detail.tracks.length);
          if (canPlay && state.audio) {
            e.stopPropagation();
            state.audio.playFrom(Number(playBtn.dataset.playMs));
          }
          return;
        }
        const spBtn = e.target.closest('[data-speaker-turn]');
        if (spBtn && body.contains(spBtn)) {
          e.stopPropagation();
          const turnIdx = Number(spBtn.dataset.speakerTurn);
          const turn = state.transcriptTurns[turnIdx];
          if (!turn) return;
          const segIds = spBtn.dataset.segIds.split(',').map(Number).filter(Boolean);
          openSpeakerPopover(spBtn, turn, segIds);
        }
      });
    }

    if (state.findOpen && state.findQuery.trim()) applyTranscriptFind();
    if (state.audio) {
      state.audio.activeWrapEl = null;
      state.audio.activeTurnEl = null;
      state.audio.activeSegId = null;
      highlightPlayingSegment(state.audio.currentTime * 1000);
    }
  }

  // Click any transcript line -> immediate inline plaintext editing right at clicked caret!
  function enterInlineSegmentEdit(span, pointerEvent) {
    if (span.contentEditable === 'plaintext-only') return;
    const d = state.detail;
    const segId = Number(span.dataset.segId);
    const seg = state.segById.get(segId) || (d && d.segments.find((s) => s.id === segId));
    if (!seg) return;

    // Capture exact click caret offset inside span BEFORE toggling contentEditable
    const sel = window.getSelection();
    let savedOffset = seg.text.length;
    let measured = false;
    if (pointerEvent && document.caretRangeFromPoint) {
      try {
        const hit = document.caretRangeFromPoint(pointerEvent.clientX, pointerEvent.clientY);
        if (hit && span.contains(hit.startContainer)) {
          const r = document.createRange();
          r.selectNodeContents(span);
          r.setEnd(hit.startContainer, hit.startOffset);
          savedOffset = r.toString().length;
          measured = true;
        }
      } catch {}
    }
    if (!measured && sel && sel.rangeCount && span.contains(sel.anchorNode)) {
      try {
        const r = document.createRange();
        r.selectNodeContents(span);
        r.setEnd(sel.anchorNode, sel.anchorOffset);
        savedOffset = r.toString().length;
      } catch {}
    }

    // Replace any find <mark> wrappers with clean plain text for editing
    const origText = seg.text;
    span.textContent = origText;
    span.contentEditable = 'plaintext-only';
    span.spellcheck = true;
    span.focus({ preventScroll: true });

    // Restore caret right where the user clicked!
    try {
      const textNode = span.firstChild;
      if (textNode && sel) {
        const pos = Math.max(0, Math.min(textNode.textContent.length, savedOffset));
        sel.collapse(textNode, pos);
      }
    } catch {}

    let closed = false;
    let promptBar = null;

    const cleanup = (finalText) => {
      if (closed) return;
      closed = true;
      if (promptBar) { promptBar.remove(); promptBar = null; }
      span.contentEditable = 'false';
      span.textContent = finalText;
      span.onblur = null;
      span.onkeydown = null;
      span.onpaste = null;
    };

    const showEmptyRemovePrompt = () => {
      if (promptBar) return;
      promptBar = document.createElement('span');
      promptBar.className = 'seg-edit-bar';
      promptBar.innerHTML = `<span>Remove this line?</span><button type="button" class="btn btn-danger" data-rm-yes="1">Remove</button><button type="button" class="btn btn-ghost" data-rm-no="1">Cancel</button>`;
      promptBar.onmousedown = (e) => e.preventDefault();
      span.insertAdjacentElement('afterend', promptBar);
      promptBar.querySelector('[data-rm-no]').onclick = () => cleanup(origText);
      promptBar.querySelector('[data-rm-yes]').onclick = async () => {
        const res = await api(`/api/meeting/${encodeURIComponent(d.id)}/segment/${segId}`, { method: 'DELETE' });
        cleanup('');
        if (res.ok && res.deleted) {
          const deletedSeg = res.deleted;
          d.segments = d.segments.filter((s) => s.id !== segId);
          pushTranscriptUndo({ kind: 'delete', deleted: deletedSeg });
          rerenderTranscript();
          showToast('Line removed', {
            actionLabel: 'Undo',
            onAction: () => undoTranscript(),
          });
        }
      };
    };

    const commit = async () => {
      if (closed) return;
      const nextText = (span.innerText || span.textContent || '').replace(/[\r\n]+/g, ' ').trim();
      if (!nextText) {
        showEmptyRemovePrompt();
        return;
      }
      if (nextText === origText) {
        cleanup(origText);
        return;
      }
      cleanup(nextText);
      seg.text = nextText;
      state.saveStatus = 'saving';
      updateSaveStatusUI();
      try {
        await api(`/api/meeting/${encodeURIComponent(d.id)}/segment/${segId}`, {
          method: 'PATCH',
          body: { text: nextText },
        });
        pushTranscriptUndo({ kind: 'text', segId, before: origText, after: nextText });
        state.saveStatus = 'saved';
        updateSaveStatusUI();
        if (state.findOpen) applyTranscriptFind();
        updateTranscriptUndoButtons();
      } catch {
        seg.text = origText;
        span.textContent = origText;
        state.saveStatus = 'failed';
        updateSaveStatusUI();
        showToast("Couldn't save transcript edit");
      }
    };

    span.onpaste = (e) => {
      e.preventDefault();
      const plain = ((e.clipboardData && e.clipboardData.getData('text/plain')) || '').replace(/[\r\n]+/g, ' ');
      document.execCommand('insertText', false, plain);
    };
    span.onkeydown = (e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cleanup(origText);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        commit();
      }
    };
    span.onblur = () => {
      if (!promptBar) commit();
    };
  }

  function pushTranscriptUndo(op) {
    state.transcriptUndo.push(op);
    if (state.transcriptUndo.length > 60) state.transcriptUndo.shift();
    state.transcriptRedo = [];
    updateTranscriptUndoButtons();
  }

  function updateTranscriptUndoButtons() {
    if (!isPanelOpen(state.layout, 'transcript')) return;
    const u = $('btn-tr-undo');
    const r = $('btn-tr-redo');
    const show = state.transcriptUndo.length > 0 || state.transcriptRedo.length > 0;
    if (u) { u.hidden = !show; u.disabled = !state.transcriptUndo.length; }
    if (r) { r.hidden = !show; r.disabled = !state.transcriptRedo.length; }
  }

  async function undoTranscript() {
    const d = state.detail;
    if (!d || !state.transcriptUndo.length) return;
    const op = state.transcriptUndo.pop();
    if (op.kind === 'text') {
      await api(`/api/meeting/${encodeURIComponent(d.id)}/segment/${op.segId}`, {
        method: 'PATCH',
        body: { text: op.before },
      });
      const seg = d.segments.find((s) => s.id === op.segId);
      if (seg) seg.text = op.before;
      state.transcriptRedo.push(op);
    } else if (op.kind === 'delete') {
      const s = op.deleted;
      const res = await api(`/api/meeting/${encodeURIComponent(d.id)}/segment/restore`, {
        method: 'POST',
        body: { track: s.track, startMs: s.startMs, endMs: s.endMs, text: s.text, speaker: s.speaker, hidden: s.hidden },
      });
      if (res.ok && res.segment) {
        op.restoredId = res.segment.id;
        const fresh = await api(`/api/meeting/${encodeURIComponent(d.id)}`);
        d.segments = fresh.segments;
        state.transcriptRedo.push(op);
      }
    } else if (op.kind === 'speaker') {
      const res = await api(`/api/meeting/${encodeURIComponent(d.id)}/speaker`, {
        method: 'POST',
        body: { track: op.track, oldSpeaker: op.newSpeaker, newSpeaker: op.oldSpeaker, segmentIds: op.segmentIds },
      });
      if (res.segments) d.segments = res.segments;
      state.transcriptRedo.push(op);
    }
    rerenderTranscript();
  }

  async function redoTranscript() {
    const d = state.detail;
    if (!d || !state.transcriptRedo.length) return;
    const op = state.transcriptRedo.pop();
    if (op.kind === 'text') {
      await api(`/api/meeting/${encodeURIComponent(d.id)}/segment/${op.segId}`, {
        method: 'PATCH',
        body: { text: op.after },
      });
      const seg = d.segments.find((s) => s.id === op.segId);
      if (seg) seg.text = op.after;
      state.transcriptUndo.push(op);
    } else if (op.kind === 'delete' && op.restoredId) {
      const res = await api(`/api/meeting/${encodeURIComponent(d.id)}/segment/${op.restoredId}`, { method: 'DELETE' });
      if (res.ok && res.deleted) {
        op.deleted = res.deleted;
        d.segments = d.segments.filter((s) => s.id !== op.restoredId);
        state.transcriptUndo.push(op);
      }
    } else if (op.kind === 'speaker') {
      const res = await api(`/api/meeting/${encodeURIComponent(d.id)}/speaker`, {
        method: 'POST',
        body: { track: op.track, oldSpeaker: op.oldSpeaker, newSpeaker: op.newSpeaker, segmentIds: op.segmentIds },
      });
      if (res.segments) d.segments = res.segments;
      state.transcriptUndo.push(op);
    }
    rerenderTranscript();
  }

  // --- Inline Speaker Rename Popover ---
  let speakerPopoverEl = null;
  function closeSpeakerPopover() {
    if (speakerPopoverEl) {
      speakerPopoverEl.remove();
      speakerPopoverEl = null;
    }
  }

  function openSpeakerPopover(anchorBtn, turn, segIds) {
    closeAllPopovers();
    const d = state.detail;
    if (!d) return;
    const pop = document.createElement('div');
    pop.className = 'speaker-popover';
    pop.onclick = (e) => e.stopPropagation();

    const oldSpeaker = turn.speaker || '';
    const sugSet = new Set();
    for (const p of (d.attendees || [])) {
      const nm = displayPersonName(p);
      if (nm) sugSet.add(nm);
    }
    for (const s of (d.speakerOrder || [])) if (s) sugSet.add(s);
    sugSet.delete(oldSpeaker);
    const suggestions = [...sugSet].slice(0, 8);

    pop.innerHTML = `
      <h4>Rename speaker</h4>
      <input id="speaker-name-input" type="text" maxlength="120" value="${esc(oldSpeaker)}" placeholder="Speaker name (leave blank for Them)" />
      ${suggestions.length ? `
        <div class="speaker-suggestions">
          ${suggestions.map((s) => `<button class="speaker-sug-chip" type="button" data-sug="${esc(s)}">${esc(s)}</button>`).join('')}
        </div>
      ` : ''}
      <label class="speaker-scope-row">
        <input id="speaker-scope-all" type="checkbox" checked />
        <span>Apply to all turns by "${esc(oldSpeaker || 'Them')}"</span>
      </label>
      <div class="speaker-popover-actions">
        <button id="speaker-cancel" class="btn" type="button">Cancel</button>
        <button id="speaker-save" class="btn btn-primary" type="button">Save</button>
      </div>
    `;

    document.body.appendChild(pop);
    speakerPopoverEl = pop;

    const r = anchorBtn.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    const left = Math.max(12, Math.min(window.innerWidth - pr.width - 12, r.left));
    const top = r.bottom + pr.height + 12 < window.innerHeight ? r.bottom + 6 : Math.max(12, r.top - pr.height - 6);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;

    const inp = pop.querySelector('#speaker-name-input');
    inp.focus();
    inp.select();

    const applySave = async () => {
      const next = inp.value.trim();
      const applyAll = pop.querySelector('#speaker-scope-all').checked;
      closeSpeakerPopover();
      if (next === oldSpeaker) return;
      const body = {
        track: turn.track,
        oldSpeaker: oldSpeaker || null,
        newSpeaker: next || null,
        segmentIds: applyAll ? null : segIds,
      };
      const res = await api(`/api/meeting/${encodeURIComponent(d.id)}/speaker`, { method: 'POST', body });
      if (res.segments) d.segments = res.segments;
      if (res.speakerOrder) d.speakerOrder = res.speakerOrder;
      pushTranscriptUndo({ kind: 'speaker', track: turn.track, oldSpeaker: oldSpeaker || null, newSpeaker: next || null, segmentIds: applyAll ? null : segIds });
      rerenderTranscript();
      showToast(next ? `Speaker renamed to ${next}` : 'Speaker reset to Them');
    };

    pop.querySelector('#speaker-cancel').onclick = closeSpeakerPopover;
    pop.querySelector('#speaker-save').onclick = applySave;
    inp.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); applySave(); }
      if (e.key === 'Escape') { e.preventDefault(); closeSpeakerPopover(); }
    };
    for (const chip of pop.querySelectorAll('[data-sug]')) {
      chip.onclick = () => { inp.value = chip.dataset.sug; applySave(); };
    }
  }

  // --- Backup Import / Export ---
  async function runImport(fromFolder) {
    try {
      showToast(fromFolder ? 'Syncing from backup folder…' : 'Importing backup…', 8000);
      const res = await api('/api/backup/import', {
        method: 'POST',
        body: { fromFolder, updateExisting: state.settings?.updateExisting ?? true },
      });
      if (res.cancelled) { $('toast').hidden = true; return; }
      if (!res.ok) { showToast(res.error || 'Import failed', 5000); return; }
      const parts = [];
      if (res.added) parts.push(`${res.added} added`);
      if (res.updated) parts.push(`${res.updated} updated`);
      if (!res.added && !res.updated) parts.push('Already up to date');
      showToast(`Backup synced: ${parts.join(', ')}`, 4000);
      state.peopleLoaded = false;
      await refreshBootstrap();
      await loadCurrentView();
    } catch (e) {
      showToast(e.message || 'Import failed', 5000);
    }
  }

  async function runExport(toFolder) {
    try {
      showToast('Exporting backup…', 8000);
      const res = await api('/api/backup/export', {
        method: 'POST',
        body: { toFolder, includeAudio: state.settings?.includeAudio ?? false },
      });
      if (res.cancelled) { $('toast').hidden = true; return; }
      if (!res.ok) { showToast(res.error || 'Export failed', 5000); return; }
      showToast(`Exported ${res.meetings} meeting(s)`, 4000);
      await refreshBootstrap();
      if (state.route.view === 'settings') renderSettingsView();
    } catch (e) {
      showToast(e.message || 'Export failed', 5000);
    }
  }

  // --- Settings View (with Visual Theme Color Palettes including Pink & Pink Dark!) ---
  function renderSettingsView() {
    const s = state.settings;
    if (!s) return;
    const content = $('content');
    content.innerHTML = `
      <div class="settings-page">
        <h1>Settings</h1>

        <h2 class="settings-group-title">Appearance & Color Palettes</h2>
        <div class="settings-group">
          <div class="settings-row stacked">
            <div class="settings-row-copy">
              <span class="settings-label">Theme palette</span>
              <p class="settings-desc">Quiet layered surfaces following Yogurt's design philosophy — Light, Dark, Pink, or Pink Dark.</p>
            </div>
            <div class="theme-palette-grid" id="theme-palette-grid">
              ${THEME_PALETTES.map((tp) => `
                <button class="theme-card${s.theme === tp.id ? ' active' : ''}" data-theme-pick="${tp.id}" type="button" aria-pressed="${s.theme === tp.id}">
                  <div class="theme-preview" style="background:${tp.bg}">
                    <div class="theme-preview-side" style="background:${tp.split ? 'linear-gradient(135deg,#f3f3f3 50%,#242425 50%)' : tp.side};border-right:1px solid ${tp.line}"></div>
                    <div class="theme-preview-main" style="background:${tp.split ? 'linear-gradient(135deg,#ffffff 50%,#1b1b1d 50%)' : tp.bg}">
                      <span class="theme-preview-line" style="background:${tp.accent}"></span>
                      <span class="theme-preview-line short" style="background:${tp.line}"></span>
                    </div>
                  </div>
                  <div class="theme-card-meta">
                    <span class="theme-card-name">${esc(tp.name)}</span>
                    <span class="theme-dots">
                      ${tp.dots.map((c) => `<span class="theme-dot" style="background:${c}"></span>`).join('')}
                    </span>
                  </div>
                </button>
              `).join('')}
            </div>
          </div>
          <div class="settings-row">
            <div class="settings-row-copy">
              <span class="settings-label">Your display name</span>
              <p class="settings-desc">Label used for your own mic lines in transcripts and attendee cards.</p>
            </div>
            <input id="set-my-name" class="text-input" style="width:200px" type="text" value="${esc(s.myName)}" placeholder="You" />
          </div>
        </div>

        <h2 class="settings-group-title">Backup & Portable Library</h2>
        <div class="settings-group">
          <div class="settings-row">
            <div class="settings-row-copy">
              <span class="settings-label">Backup folder</span>
              <p class="settings-desc">${s.backupFolder ? esc(s.backupFolder) : 'Choose a synced folder (OneDrive, Google Drive, USB, NAS) for one-click backup sync.'}</p>
            </div>
            <div class="settings-actions">
              <button id="set-choose-folder" class="btn" type="button">${s.backupFolder ? 'Change' : 'Choose folder'}</button>
              ${s.backupFolder ? '<button id="set-open-folder" class="btn" type="button">Open</button><button id="set-clear-folder" class="btn btn-ghost" type="button">Clear</button>' : ''}
            </div>
          </div>
          <div class="settings-row">
            <div class="settings-row-copy">
              <span class="settings-label">Import & Export</span>
              <p class="settings-desc">Reads and writes standard Yogurt backup (.zip) files — 100% compatible with full Yogurt.</p>
            </div>
            <div class="settings-actions">
              ${s.folderHasBackup ? '<button id="set-sync-folder" class="btn btn-primary" type="button">Sync from folder</button>' : ''}
              <button id="set-import-file" class="btn" type="button">Import .zip…</button>
              ${s.backupFolder ? '<button id="set-export-folder" class="btn" type="button">Export to folder</button>' : ''}
              <button id="set-export-file" class="btn" type="button">Export .zip…</button>
            </div>
          </div>
          <div class="settings-row">
            <div class="settings-row-copy">
              <span class="settings-label">Update existing meetings on import</span>
              <p class="settings-desc">Update changed summaries, transcripts, and folders when syncing a newer backup.</p>
            </div>
            <button id="sw-update-existing" class="switch" role="switch" aria-checked="${s.updateExisting}" type="button"></button>
          </div>
          <div class="settings-row">
            <div class="settings-row-copy">
              <span class="settings-label">Include audio files when exporting</span>
              <p class="settings-desc">Off by default for fast, tiny text-only backups.</p>
            </div>
            <button id="sw-include-audio" class="switch" role="switch" aria-checked="${s.includeAudio}" type="button"></button>
          </div>
        </div>

        <h2 class="settings-group-title">Storage & About</h2>
        <div class="settings-group">
          <div class="settings-row">
            <div class="settings-row-copy">
              <span class="settings-label">Library data folder ${s.portableMode ? '<span class="brand-tag">Portable Mode</span>' : ''}</span>
              <p class="settings-desc">${esc(s.dataDir)}</p>
            </div>
            <div class="settings-actions">
              <button id="set-open-data" class="btn" type="button">Open folder</button>
            </div>
          </div>
          <div class="settings-row">
            <div class="settings-row-copy">
              <span class="settings-label">Yogurt Reader v${esc(state.version)}</span>
              <p class="settings-desc">Ultra-lightweight native Windows Yogurt Reader (Rust + system WebView2) with full inline editing, draggable notes, continuous audio playback, and zero AI/recording overhead.</p>
            </div>
          </div>
        </div>
      </div>
    `;

    for (const card of content.querySelectorAll('[data-theme-pick]')) {
      card.onclick = async () => {
        const theme = card.dataset.themePick;
        const res = await api('/api/settings', { method: 'POST', body: { theme } });
        state.settings = res.settings;
        applyTheme(state.settings.theme);
        renderSettingsView();
      };
    }
    $('set-my-name').onblur = async (e) => {
      const res = await api('/api/settings', { method: 'POST', body: { myName: e.target.value } });
      state.settings = res.settings;
    };
    $('sw-update-existing').onclick = async () => {
      const res = await api('/api/settings', { method: 'POST', body: { updateExisting: !state.settings.updateExisting } });
      state.settings = res.settings;
      renderSettingsView();
    };
    $('sw-include-audio').onclick = async () => {
      const res = await api('/api/settings', { method: 'POST', body: { includeAudio: !state.settings.includeAudio } });
      state.settings = res.settings;
      renderSettingsView();
    };
    $('set-choose-folder').onclick = async () => {
      const res = await api('/api/backup/choose-folder', { method: 'POST' });
      if (res.settings) { state.settings = res.settings; renderSidebar(); renderSettingsView(); }
    };
    if ($('set-open-folder')) $('set-open-folder').onclick = () => api('/api/backup/open-folder', { method: 'POST', body: {} });
    if ($('set-clear-folder')) $('set-clear-folder').onclick = async () => {
      const res = await api('/api/backup/clear-folder', { method: 'POST' });
      state.settings = res.settings; renderSidebar(); renderSettingsView();
    };
    if ($('set-sync-folder')) $('set-sync-folder').onclick = () => runImport(true);
    $('set-import-file').onclick = () => runImport(false);
    if ($('set-export-folder')) $('set-export-folder').onclick = () => runExport(true);
    $('set-export-file').onclick = () => runExport(false);
    $('set-open-data').onclick = () => api('/api/backup/open-folder', { method: 'POST', body: { dataDir: true } });
  }

  // --- Search Modal (Ctrl+K) ---
  let searchTimer = null;
  function openSearch() {
    state.searchOpen = true;
    $('search-modal').hidden = false;
    const input = $('search-input');
    input.value = '';
    input.focus();
    runSearch('');
  }
  function closeSearch() {
    state.searchOpen = false;
    $('search-modal').hidden = true;
  }
  async function runSearch(q) {
    const qs = new URLSearchParams({ q });
    if (state.route.view === 'folder' && state.route.id) qs.set('folder', state.route.id);
    const data = await api(`/api/search?${qs}`);
    state.searchHits = data.hits || [];
    state.searchSelected = 0;
    renderSearchResults();
  }
  function renderSearchResults() {
    const box = $('search-results');
    if (!state.searchHits.length) {
      box.innerHTML = '<div class="search-empty">No matching meetings found.</div>';
      return;
    }
    box.innerHTML = state.searchHits.map((h, i) => {
      const snip = (h.parts || []).map((p) => (p.hit ? `<mark>${esc(p.text)}</mark>` : esc(p.text))).join('');
      const badge = h.source && h.source !== 'recent' ? `<span class="search-hit-badge">${esc(h.source)}</span>` : '';
      return `
        <button class="search-hit${i === state.searchSelected ? ' selected' : ''}" data-idx="${i}" type="button">
          <div class="search-hit-top">
            <span class="search-hit-title">${esc(h.title || 'Untitled meeting')}</span>
            ${badge}
            <span class="search-hit-date">${esc(formatDayHeading(h.startedAt))}</span>
          </div>
          ${snip ? `<div class="search-hit-snippet">${snip}</div>` : ''}
        </button>
      `;
    }).join('');
    for (const btn of box.querySelectorAll('.search-hit')) {
      btn.onclick = () => {
        const hit = state.searchHits[Number(btn.dataset.idx)];
        closeSearch();
        if (hit) navigate({ view: 'note', id: hit.meetingId });
      };
    }
  }

  // --- Folder Create / Edit Icon & Color Modal ---
  let folderCreatedCallback = null;
  function openFolderModal(folder = null, onCreated = null) {
    state.editingFolderId = folder ? folder.id : null;
    state.selectedFolderIcon = folder ? (folder.icon || 'folder') : 'folder';
    state.selectedFolderColor = folder ? (folder.color || 'default') : 'violet';
    folderCreatedCallback = onCreated;
    $('folder-modal-title').textContent = folder ? 'Edit folder' : 'New folder';
    $('folder-name-input').value = folder ? folder.name : '';
    $('folder-modal-delete').hidden = !folder;
    renderFolderAppearancePickers();
    $('folder-modal').hidden = false;
    $('folder-name-input').focus();
  }
  function closeFolderModal() {
    $('folder-modal').hidden = true;
    folderCreatedCallback = null;
  }
  function renderFolderAppearancePickers() {
    const preview = $('folder-modal-preview-tile');
    preview.dataset.folderColor = state.selectedFolderColor;
    preview.innerHTML = iconSvg(state.selectedFolderIcon, 22);

    const iconBox = $('folder-icon-picker');
    iconBox.dataset.folderColor = state.selectedFolderColor;
    iconBox.innerHTML = FOLDER_ICON_LIST.map(([id, label]) => `
      <button class="folder-icon-btn${state.selectedFolderIcon === id ? ' selected' : ''}" data-icon="${id}" type="button" title="${esc(label)}">
        ${iconSvg(id, 18)}
      </button>
    `).join('');
    for (const b of iconBox.querySelectorAll('.folder-icon-btn')) {
      b.onclick = () => { state.selectedFolderIcon = b.dataset.icon; renderFolderAppearancePickers(); };
    }

    const colorBox = $('folder-color-picker');
    colorBox.innerHTML = FOLDER_COLOR_LIST.map(([id, label]) => `
      <button class="color-swatch${state.selectedFolderColor === id ? ' selected' : ''}" data-folder-color="${id}" data-color="${id}" type="button" title="${esc(label)}"></button>
    `).join('');
    for (const b of colorBox.querySelectorAll('.color-swatch')) {
      b.onclick = () => { state.selectedFolderColor = b.dataset.color; renderFolderAppearancePickers(); };
    }
  }

  // --- Shared Context Menu Portal ---
  function closeContextMenu() {
    const cm = $('context-menu');
    if (cm) cm.hidden = true;
  }

  function openContextMenu(x, y, items) {
    closeAllPopovers();
    const cm = $('context-menu');
    cm.innerHTML = '';
    for (const it of items) {
      if (it.sep) {
        const sep = document.createElement('div');
        sep.className = 'menu-sep';
        cm.appendChild(sep);
        continue;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `menu-item${it.danger ? ' danger' : ''}`;
      btn.disabled = !!it.disabled;
      btn.innerHTML = it.customHtml || `${iconSvg(it.icon, 14)}<span class="menu-label">${esc(it.label)}</span>`;
      btn.onclick = (e) => {
        e.stopPropagation();
        closeContextMenu();
        if (it.run) it.run();
      };
      cm.appendChild(btn);
    }
    cm.hidden = false;
    const r = cm.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - r.width - 8, x));
    const top = Math.max(8, Math.min(window.innerHeight - r.height - 8, y));
    cm.style.left = `${Math.round(left)}px`;
    cm.style.top = `${Math.round(top)}px`;
  }

  // --- Wire Static Chrome Icons & Global Events ---
  function wireStaticIcons() {
    $('brand-logo-slot').innerHTML = logoSvg(20);
    $('search-icon-slot').innerHTML = iconSvg('search', 14);
    $('search-modal-icon').innerHTML = iconSvg('search', 17);
    $('nav-home-icon').innerHTML = iconSvg('meetings', 15);
    $('btn-new-folder').innerHTML = iconSvg('folderPlus', 15);
    $('sync-icon-slot').innerHTML = iconSvg('sync', 14);
    $('nav-trash-icon').innerHTML = iconSvg('trash', 14);
    $('nav-settings-icon').innerHTML = iconSvg('settings', 14);
    $('btn-sidebar-toggle').innerHTML = iconSvg('sidebarToggle', 16);
    $('btn-back').innerHTML = iconSvg('chevronLeft', 15);
    $('btn-forward').innerHTML = iconSvg('chevronRight', 15);
    $('add-meetings-close').innerHTML = iconSvg('x', 15);
  }

  function wireEvents() {
    wireStaticIcons();

    $('btn-sidebar-toggle').onclick = () => {
      $('app').classList.toggle('sidebar-collapsed');
      setTimeout(positionTabIndicator, 190);
    };
    $('btn-back').onclick = goBack;
    $('btn-forward').onclick = goForward;
    $('nav-home').onclick = () => navigate({ view: 'home' });
    $('nav-trash').onclick = () => navigate({ view: 'trash' });
    $('nav-settings').onclick = () => navigate({ view: 'settings' });
    $('btn-search-open').onclick = openSearch;
    $('btn-new-folder').onclick = () => openFolderModal(null);
    $('btn-quick-sync').onclick = () => runImport(!!(state.settings && state.settings.folderHasBackup));
    $('btn-folders-toggle').onclick = () => {
      state.foldersExpanded = !state.foldersExpanded;
      try { localStorage.setItem('yogurtReader.foldersExpanded', String(state.foldersExpanded)); } catch {}
      renderSidebar();
    };

    // Search modal events
    $('search-modal').onclick = (e) => { if (e.target === $('search-modal')) closeSearch(); };
    $('search-input').oninput = (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => runSearch(e.target.value), 120);
    };
    $('search-input').onkeydown = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
      else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (state.searchHits.length) { state.searchSelected = (state.searchSelected + 1) % state.searchHits.length; renderSearchResults(); }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (state.searchHits.length) { state.searchSelected = (state.searchSelected - 1 + state.searchHits.length) % state.searchHits.length; renderSearchResults(); }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const hit = state.searchHits[state.searchSelected];
        closeSearch();
        if (hit) navigate({ view: 'note', id: hit.meetingId });
      }
    };

    // Folder modal events
    $('folder-modal').onclick = (e) => { if (e.target === $('folder-modal')) closeFolderModal(); };
    $('folder-modal-cancel').onclick = closeFolderModal;
    $('folder-modal-save').onclick = async () => {
      const name = $('folder-name-input').value.trim();
      if (!name) return;
      let made = null;
      if (state.editingFolderId) {
        await api(`/api/folders/${encodeURIComponent(state.editingFolderId)}`, {
          method: 'PATCH',
          body: { name, icon: state.selectedFolderIcon, color: state.selectedFolderColor },
        });
      } else {
        const res = await api('/api/folders', {
          method: 'POST',
          body: { name, icon: state.selectedFolderIcon, color: state.selectedFolderColor },
        });
        made = res.folder || null;
      }
      const cb = folderCreatedCallback;
      closeFolderModal();
      await refreshBootstrap();
      if (cb) await cb(made);
      else if (state.route.view === 'folder') await loadCurrentView();
      else if (state.route.view === 'note') renderNoteMetadata();
    };
    $('folder-modal-delete').onclick = async () => {
      if (!state.editingFolderId) return;
      if (!confirm('Delete this folder? Meetings inside will stay in Meetings.')) return;
      const fid = state.editingFolderId;
      await api(`/api/folders/${encodeURIComponent(fid)}`, { method: 'DELETE' });
      closeFolderModal();
      await refreshBootstrap();
      if (state.route.view === 'folder' && state.route.id === fid) navigate({ view: 'home' });
      else if (state.route.view === 'note') {
        const updated = await api(`/api/meeting/${encodeURIComponent(state.detail.id)}`);
        state.detail.folders = updated.folders;
        renderNoteMetadata();
      } else {
        await loadCurrentView();
      }
    };
    $('folder-name-input').onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); $('folder-modal-save').click(); }
      if (e.key === 'Escape') { e.preventDefault(); closeFolderModal(); }
    };

    // Outside clicks dismiss popovers & context menus
    document.addEventListener('click', () => {
      closeAllPopovers();
      closeContextMenu();
    });

    let resizeRaf = 0;
    window.addEventListener('resize', () => {
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        positionTabIndicator();
        clampAllFloatingPanes();
      });
    }, { passive: true });

    window.addEventListener('beforeunload', () => {
      // Flush any debounced editor text synchronously before beacon save
      flushEditorBuffers();
      for (const side of ['mine', 'enhanced']) {
        if (state.detail && state.dirtySides[side] !== undefined) {
          navigator.sendBeacon?.(
            `/api/meeting/${encodeURIComponent(state.detail.id)}/notes`,
            new Blob([JSON.stringify({ side, content: state.dirtySides[side] })], { type: 'application/json' }),
          );
        }
      }
    });

    // Global keyboard shortcuts (matching original Yogurt!)
    window.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      const inEditable = !!(document.activeElement && (
        document.activeElement.tagName === 'INPUT'
        || document.activeElement.tagName === 'TEXTAREA'
        || document.activeElement.isContentEditable
      ));

      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (state.searchOpen) closeSearch(); else openSearch();
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        $('app').classList.toggle('sidebar-collapsed');
        setTimeout(positionTabIndicator, 190);
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'c' && state.route.view === 'note' && state.detail) {
        e.preventDefault();
        flushAllNotes().then(() => {
          const text = state.layout.focused === 'mine' ? state.detail.notes.mine : (state.detail.notes.enhanced || state.detail.notes.mine);
          copyText(text, 'Copied notes');
        });
        return;
      }
      if (mod && e.key.toLowerCase() === 'f' && state.route.view === 'note' && isPanelOpen(state.layout, 'transcript')) {
        e.preventDefault();
        openTranscriptFind();
        return;
      }
      if (mod && !e.altKey && e.key.toLowerCase() === 'n' && (state.route.view === 'home' || state.route.view === 'folder') && !inEditable) {
        e.preventDefault();
        createNewNote(state.route.view === 'folder' ? state.route.id : null);
        return;
      }
      if (mod && !e.altKey && e.key.toLowerCase() === 'z' && state.route.view === 'note' && isPanelOpen(state.layout, 'transcript') && !inEditable) {
        e.preventDefault();
        if (e.shiftKey) redoTranscript(); else undoTranscript();
        return;
      }
      if ((e.altKey && e.key === 'ArrowLeft') || (mod && e.key === '[' && !inEditable)) { e.preventDefault(); goBack(); return; }
      if ((e.altKey && e.key === 'ArrowRight') || (mod && e.key === ']' && !inEditable)) { e.preventDefault(); goForward(); return; }
      if (e.key === 'Escape') {
        if (state.activePopover || speakerPopoverEl) { closeAllPopovers(); return; }
        if (!$('context-menu').hidden) { closeContextMenu(); return; }
        if (!state.searchOpen && $('folder-modal').hidden && $('add-meetings-modal').hidden && state.route.view === 'settings') {
          goBack();
        }
      }
    });
  }

  // --- Boot (parallel bootstrap + initial meetings fetch for 1-round-trip cold paint) ---
  async function boot() {
    wireEvents();
    const [bootData, listData] = await Promise.all([
      api('/api/bootstrap'),
      api('/api/meetings?limit=50'),
    ]);
    state.version = bootData.version;
    state.settings = bootData.settings;
    state.folders = bootData.folders || [];
    applyTheme(state.settings.theme);
    renderSidebar();
    $('topbar-title').textContent = 'Meetings';
    state.cards = listData.cards || [];
    state.cardsMore = !!listData.more;
    renderListView(null);
  }

  boot().catch((err) => {
    $('content').innerHTML = `<div class="empty-state"><h2>Could not load library</h2><p>${esc(err.message)}</p></div>`;
  });
})();
