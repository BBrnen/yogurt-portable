(() => {
  'use strict';

  const { iconSvg, folderGlyphHtml, logoSvg, FOLDER_ICON_LIST, FOLDER_COLOR_LIST } = window.YogurtIcons;
  const { createRichEditor, hideToolbar } = window.YogurtEditor;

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

  const NOTES_PANEL_KEY = 'yogurtReader.notesPanel.v1';

  function loadNotesPanelPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(NOTES_PANEL_KEY) || '{}');
      return {
        mode: raw.mode === 'docked' || raw.mode === 'floating' ? raw.mode : 'tab',
        x: Number.isFinite(raw.x) ? raw.x : null,
        y: Number.isFinite(raw.y) ? raw.y : null,
        w: Number.isFinite(raw.w) ? Math.max(280, Math.min(720, raw.w)) : 400,
        h: Number.isFinite(raw.h) ? Math.max(240, Math.min(820, raw.h)) : 480,
        dockWidth: Number.isFinite(raw.dockWidth) ? Math.max(260, Math.min(640, raw.dockWidth)) : 380,
      };
    } catch {
      return { mode: 'tab', x: null, y: null, w: 400, h: 480, dockWidth: 380 };
    }
  }

  function saveNotesPanelPrefs() {
    try {
      localStorage.setItem(NOTES_PANEL_KEY, JSON.stringify({
        mode: state.notesPanel.mode,
        x: state.notesPanel.x,
        y: state.notesPanel.y,
        w: state.notesPanel.w,
        h: state.notesPanel.h,
        dockWidth: state.notesPanel.dockWidth,
      }));
    } catch {}
  }

  const state = {
    version: '',
    settings: null,
    folders: [],
    foldersExpanded: localStorage.getItem('yogurtReader.foldersExpanded') !== 'false',
    knownPeople: [],
    route: { view: 'home' },
    history: [],
    future: [],
    cards: [],
    cardsMore: false,
    selectedIds: new Set(),
    detail: null,
    activeTab: 'summary', // 'transcript' | 'mine' | 'summary'
    saveStatus: 'saved', // 'saved' | 'saving' | 'failed'
    dirtySides: {}, // { mine?: string, enhanced?: string }
    saveTimers: {},
    editors: { tab: null, panel: null },
    notesPanel: loadNotesPanelPrefs(), // mode: 'tab' | 'floating' | 'docked'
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
  function destroyAudio() {
    if (!state.audio) return;
    for (const el of state.audio.els) {
      el.pause();
      el.removeAttribute('src');
      el.load();
    }
    state.audio = null;
  }

  function syncAudioDOM() {
    const ctrl = state.audio;
    if (!ctrl) return;
    const scrubber = $('player-scrubber');
    const curEl = $('player-time-cur');
    const durEl = $('player-time-dur');
    const playBtn = $('player-play-btn');
    const speedBtn = $('player-speed-btn');

    const fill = ctrl.duration > 0 ? Math.min(100, (ctrl.currentTime / ctrl.duration) * 100) : 0;
    if (scrubber) {
      if (ctrl.duration > 0) scrubber.max = String(ctrl.duration);
      scrubber.value = String(Math.min(ctrl.currentTime, ctrl.duration || ctrl.currentTime));
      scrubber.style.setProperty('--fill', `${fill}%`);
    }
    if (curEl) curEl.textContent = formatClock(ctrl.currentTime * 1000);
    if (durEl) durEl.textContent = formatClock(ctrl.duration * 1000);
    if (playBtn) {
      playBtn.setAttribute('aria-label', ctrl.playing ? 'Pause' : 'Play');
      playBtn.title = ctrl.playing ? 'Pause' : 'Play';
      playBtn.innerHTML = ctrl.playing ? iconSvg('pause', 13) : iconSvg('play', 13);
    }
    if (speedBtn) {
      speedBtn.textContent = `${ctrl.rate}×`;
    }
    highlightPlayingSegment(ctrl.currentTime * 1000);
  }

  function initAudio(meetingId, tracks) {
    if (state.audio && state.audio.meetingId === meetingId) {
      syncAudioDOM();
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
      syncAudioDOM();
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

  function highlightPlayingSegment(ms) {
    if (!state.detail || state.activeTab !== 'transcript') return;
    const ctrl = state.audio;
    const prev = document.querySelector('.seg-wrap[data-playing="true"]');
    if (!ctrl || (!ctrl.playing && !ctrl.touched)) {
      if (prev) prev.removeAttribute('data-playing');
      return;
    }
    const segs = state.detail.segments.filter((s) => state.showHiddenEcho || !s.hidden);
    let lo = 0, hi = segs.length - 1, best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (segs[mid].startMs <= ms) { best = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    const nextId = best >= 0 ? segs[best].id : null;
    if (prev && Number(prev.dataset.segId) !== nextId) prev.removeAttribute('data-playing');
    if (nextId != null) {
      const el = document.querySelector(`.seg-wrap[data-seg-id="${nextId}"]`);
      if (el) {
        el.setAttribute('data-playing', 'true');
        if (ctrl.activeSegId !== nextId) {
          ctrl.activeSegId = nextId;
          if (ctrl.playing && !state.userScrolledAway && !state.findOpen) {
            scrollPlayingIntoView(false);
          } else if (ctrl.playing && state.userScrolledAway) {
            checkAwayDirection(el);
          }
        }
      }
    }
  }

  function scrollPlayingIntoView(force) {
    const scroll = $('note-body-scroll');
    const el = document.querySelector('.seg-wrap[data-playing="true"]');
    if (!scroll || !el) return;
    const sRect = scroll.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const bottomSafe = sRect.bottom - 88;
    const inView = r.top >= sRect.top + 24 && r.bottom <= bottomSafe;
    if (!inView || force) {
      const target = scroll.scrollTop + (r.top - sRect.top) - (sRect.height - 96) * 0.36;
      scroll.scrollTo({ top: Math.max(0, target), behavior: force ? 'smooth' : 'smooth' });
    }
  }

  function checkAwayDirection(el) {
    const scroll = $('note-body-scroll');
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
    const show = !!(state.activeTab === 'transcript' && state.audio && state.audio.playing && state.userScrolledAway && state.awayDir && !state.findOpen);
    btn.hidden = !show;
    if (show) {
      btn.innerHTML = `${iconSvg(state.awayDir === 'up' ? 'arrowUp' : 'arrowDown', 13)}<span>Back to playing</span>`;
    }
  }

  // --- Notes Autosave (Summary & My notes, synchronized across tabs & draggable Notes panel) ---
  function updateSaveStatusUI() {
    const footerStatus = $('note-save-status-text');
    const panelStatus = $('floating-notes-status');
    const dockedStatus = $('docked-notes-status');
    const text = state.saveStatus === 'saving' ? 'Saving…'
      : state.saveStatus === 'failed' ? 'Could not save'
      : 'Saved on this computer';
    if (footerStatus) footerStatus.textContent = text;
    const short = state.saveStatus === 'saving' ? 'Saving…' : state.saveStatus === 'failed' ? 'Error' : '';
    if (panelStatus) panelStatus.textContent = short;
    if (dockedStatus) dockedStatus.textContent = short;
  }

  function scheduleNoteSave(side, content, sourceEditor) {
    if (!state.detail) return;
    if (side === 'mine') {
      state.detail.notes.mine = content;
      // Live sync between tab editor and floating/docked panel editor!
      if (state.editors.tab && state.editors.tab !== sourceEditor && state.activeTab === 'mine') {
        state.editors.tab.setMarkdown(content);
      }
      if (state.editors.panel && state.editors.panel !== sourceEditor) {
        state.editors.panel.setMarkdown(content);
      }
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

  async function flushAllNotes() {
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
      hideFloatingNotesPanel();
      if (state.editors.tab) { state.editors.tab.destroy(); state.editors.tab = null; }
      if (state.editors.panel) { state.editors.panel.destroy(); state.editors.panel = null; }
      state.detail = null;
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
    } catch {}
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
        state.activeTab = hasSummary ? 'summary' : (detail.segments.length ? 'transcript' : (hasMine ? 'mine' : 'summary'));
        // If floating/docked notes panel was open and activeTab is 'mine', show Transcript beside it
        if (state.notesPanel.mode !== 'tab' && state.activeTab === 'mine') {
          state.activeTab = detail.segments.length ? 'transcript' : 'summary';
        }
        initAudio(detail.id, detail.tracks);
      }
      refreshKnownPeople();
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
      state.activeTab = 'mine';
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

    for (const row of content.querySelectorAll('.meeting-row')) {
      const id = row.dataset.id;
      const card = state.cards.find((c) => c.id === id);
      const cb = row.querySelector('.meeting-checkbox');
      if (cb) {
        cb.onclick = (e) => {
          e.stopPropagation();
          if (cb.checked) state.selectedIds.add(id);
          else state.selectedIds.delete(id);
          renderListView(folder);
        };
      }
      row.onclick = (e) => {
        if (selCount > 0 && !isTrash) {
          if (state.selectedIds.has(id)) state.selectedIds.delete(id);
          else state.selectedIds.add(id);
          renderListView(folder);
          return;
        }
        navigate({ view: 'note', id });
      };
      if (!isTrash) {
        row.ondragstart = (e) => {
          const ids = state.selectedIds.has(id) ? [...state.selectedIds] : [id];
          e.dataTransfer.effectAllowed = 'link';
          e.dataTransfer.setData('application/x-yogurt-meetings', JSON.stringify(ids));
        };
        row.oncontextmenu = (e) => {
          e.preventDefault();
          openMeetingRowMenu(card, e.clientX, e.clientY, folder);
        };
        const moreBtn = row.querySelector('[data-act="more"]');
        if (moreBtn) {
          moreBtn.onclick = (e) => {
            e.stopPropagation();
            const r = moreBtn.getBoundingClientRect();
            openMeetingRowMenu(card, r.right - 210, r.bottom + 4, folder);
          };
        }
      } else {
        const restoreBtn = row.querySelector('[data-act="restore"]');
        if (restoreBtn) restoreBtn.onclick = async (e) => {
          e.stopPropagation();
          await api(`/api/meeting/${encodeURIComponent(id)}/restore`, { method: 'POST' });
          showToast('Restored');
          await refreshBootstrap();
          await loadCurrentView();
        };
        const delBtn = row.querySelector('[data-act="delete"]');
        if (delBtn) delBtn.onclick = async (e) => {
          e.stopPropagation();
          if (!confirm('Delete this meeting permanently?')) return;
          await api(`/api/meeting/${encodeURIComponent(id)}`, { method: 'DELETE' });
          showToast('Deleted permanently');
          await loadCurrentView();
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
              <button id="tab-transcript" class="note-tab-btn${state.activeTab === 'transcript' ? ' active' : ''}" data-tab="transcript" role="tab" type="button">Transcript</button>
              <button id="tab-mine" class="note-tab-btn draggable-tab${state.activeTab === 'mine' ? ' active' : ''}${state.notesPanel.mode !== 'tab' ? ' detached' : ''}" data-tab="mine" role="tab" type="button" title="Click to open, or drag out to float beside Transcript">
                <span>My notes</span>
                <span class="tab-drag-hint">${iconSvg('grip', 12)}</span>
              </button>
              <button id="tab-summary" class="note-tab-btn${state.activeTab === 'summary' ? ' active' : ''}" data-tab="summary" role="tab" type="button">Summary</button>
            </div>
            <div class="note-tab-tools" id="note-tab-tools"></div>
            <span class="note-tab-indicator" id="note-tab-indicator" aria-hidden="true"></span>
          </div>
        </header>

        <div class="note-workspace" id="note-workspace">
          <div class="note-reading-col" id="note-reading-col">
            <div class="note-body-scroll" id="note-body-scroll">
              <div class="note-body-inner note-page-width" id="note-body-inner"></div>
            </div>

            <button id="btn-back-to-playing" class="btn back-to-playing" type="button" hidden></button>

            <!-- Persistent Continuous Audio Player Pill (NEVER stops or resets across tabs!) -->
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

          <div id="docked-splitter" class="docked-splitter" hidden></div>
          <aside id="docked-notes-pane" class="docked-notes-pane" aria-label="My notes" hidden>
            <div class="docked-notes-header">
              <span class="docked-notes-title">My notes</span>
              <span id="docked-notes-status" class="floating-notes-status"></span>
              <div class="floating-notes-actions">
                <button id="btn-docked-to-float" class="icon-btn-sm" type="button" title="Pop out as floating window">${iconSvg('floatPanel', 14)}</button>
                <button id="btn-docked-close" class="icon-btn-sm" type="button" title="Return to tab bar">${iconSvg('x', 14)}</button>
              </div>
            </div>
            <div id="docked-notes-body" class="docked-notes-body"></div>
          </aside>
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
    wireTabsAndDragNotes();
    wireAudioPlayerUI();
    wireDockedSplitter();

    // Track user manual scroll on Transcript so auto-follow stays respectful
    const bodyScroll = $('note-body-scroll');
    bodyScroll.addEventListener('wheel', () => {
      if (state.activeTab === 'transcript' && state.audio && state.audio.playing) {
        state.userScrolledAway = true;
        checkAwayDirection(document.querySelector('.seg-wrap[data-playing="true"]'));
      }
    }, { passive: true });
    $('btn-back-to-playing').onclick = () => {
      state.userScrolledAway = false;
      state.awayDir = null;
      updateBackToPlayingBtn();
      scrollPlayingIntoView(true);
    };

    renderNoteBody();
    positionTabIndicator();
    syncNotesPanelVisibility();
    syncAudioDOM();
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
        await api(`/api/meeting/${encodeURIComponent(d.id)}/folder`, { method: 'POST', body: { folderId: fid, member } });
        await refreshBootstrap();
        const updated = await api(`/api/meeting/${encodeURIComponent(d.id)}`);
        d.folders = updated.folders;
        // Only refresh metadata chips + popover — NEVER tear down audio or active editor!
        renderNoteMetadata();
        if (state.activePopover === 'noteMenu') renderNoteMenuPopover();
      };
    }
    container.querySelector('[data-new-folder]').onclick = () => {
      closeAllPopovers();
      openFolderModal(null, async (made) => {
        if (made && state.detail && state.detail.id === d.id) {
          await api(`/api/meeting/${encodeURIComponent(d.id)}/folder`, { method: 'POST', body: { folderId: made.id, member: true } });
          await refreshBootstrap();
          const updated = await api(`/api/meeting/${encodeURIComponent(d.id)}`);
          d.folders = updated.folders;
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

  // --- Tabs + Sliding Indicator + DRAGGABLE 'My notes' TAB (Feature #1!) ---
  function positionTabIndicator() {
    const bar = $('note-primary-tabs');
    if (!bar) return;
    const activeBtn = bar.querySelector(`.note-tab-btn[data-tab="${state.activeTab}"]`);
    if (!activeBtn) return;
    const barRect = bar.getBoundingClientRect();
    const btnRect = activeBtn.getBoundingClientRect();
    bar.style.setProperty('--tab-x', `${btnRect.left - barRect.left}px`);
    bar.style.setProperty('--tab-width', `${btnRect.width}px`);
  }

  function switchTab(nextTab) {
    if (state.activeTab === nextTab) return;
    flushAllNotes().catch(() => {});
    hideToolbar();
    state.activeTab = nextTab;
    const bar = $('note-primary-tabs');
    if (bar) {
      for (const b of bar.querySelectorAll('.note-tab-btn')) {
        b.classList.toggle('active', b.dataset.tab === nextTab);
      }
    }
    positionTabIndicator();
    renderNoteBody();
    updateBackToPlayingBtn();
    // Audio NEVER stops or resets here — just syncs transcript highlight if returning to transcript!
    if (state.audio && nextTab === 'transcript') {
      highlightPlayingSegment(state.audio.currentTime * 1000);
    }
  }

  function wireTabsAndDragNotes() {
    const bar = $('note-primary-tabs');
    if (!bar) return;
    for (const btn of bar.querySelectorAll('.note-tab-btn')) {
      const tab = btn.dataset.tab;
      if (tab !== 'mine') {
        btn.onclick = () => switchTab(tab);
        continue;
      }
      // Make 'My notes' tab BOTH clickable AND draggable right off the tab bar!
      let pointerMoved = false;
      btn.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const startX = e.clientX;
        const startY = e.clientY;
        pointerMoved = false;
        const ghost = $('notes-drag-ghost');

        const onMove = (ev) => {
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          if (!pointerMoved && Math.hypot(dx, dy) > 14) {
            pointerMoved = true;
            ghost.hidden = false;
          }
          if (pointerMoved) {
            ghost.style.left = `${ev.clientX + 12}px`;
            ghost.style.top = `${ev.clientY + 12}px`;
          }
        };
        const onUp = (ev) => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          ghost.hidden = true;
          if (pointerMoved) {
            // Dropped near far right edge -> snap docked; otherwise float right where dropped!
            const nearRightEdge = ev.clientX > window.innerWidth - 70;
            if (nearRightEdge) {
              setNotesPanelMode('docked');
            } else {
              const w = state.notesPanel.w || 400;
              const h = state.notesPanel.h || 480;
              state.notesPanel.x = Math.max(24, Math.min(window.innerWidth - w - 16, ev.clientX - w / 2));
              state.notesPanel.y = Math.max(56, Math.min(window.innerHeight - h - 20, Math.max(ev.clientY - 20, 120)));
              setNotesPanelMode('floating');
            }
          }
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
      btn.onclick = () => {
        if (pointerMoved) { pointerMoved = false; return; }
        switchTab('mine');
      };
    }
  }

  function setNotesPanelMode(mode) {
    if (state.editors.panel && state.detail) {
      const md = state.editors.panel.getMarkdown();
      if (md !== (state.detail.notes.mine || '')) scheduleNoteSave('mine', md, state.editors.panel);
      flushNoteSide('mine').catch(() => {});
    }
    state.notesPanel.mode = mode;
    saveNotesPanelPrefs();
    // If popping out while currently viewing My notes tab, switch main view to Transcript so user sees both!
    if (mode !== 'tab' && state.activeTab === 'mine' && state.detail) {
      switchTab(state.detail.segments.length ? 'transcript' : 'summary');
    }
    syncNotesPanelVisibility();
  }

  function hideFloatingNotesPanel() {
    $('floating-notes').hidden = true;
  }

  function clampFloatingNotesRect() {
    const panel = $('floating-notes');
    const w = Math.max(280, Math.min(window.innerWidth - 32, state.notesPanel.w));
    const h = Math.max(220, Math.min(window.innerHeight - 72, state.notesPanel.h));
    let x = state.notesPanel.x;
    let y = state.notesPanel.y;
    if (x == null || y == null) {
      // Default right-side overlay matching Image #1!
      x = Math.max(24, window.innerWidth - w - 36);
      y = Math.max(72, Math.min(180, window.innerHeight - h - 56));
    }
    x = Math.max(12, Math.min(window.innerWidth - w - 12, x));
    y = Math.max(52, Math.min(window.innerHeight - h - 12, y));
    state.notesPanel.x = x;
    state.notesPanel.y = y;
    state.notesPanel.w = w;
    state.notesPanel.h = h;
    panel.style.left = `${Math.round(x)}px`;
    panel.style.top = `${Math.round(y)}px`;
    panel.style.width = `${Math.round(w)}px`;
    panel.style.height = `${Math.round(h)}px`;
  }

  function syncNotesPanelVisibility() {
    const d = state.detail;
    const floatEl = $('floating-notes');
    const dockedEl = $('docked-notes-pane');
    const splitterEl = $('docked-splitter');
    const mineTabBtn = $('tab-mine');

    if (mineTabBtn) mineTabBtn.classList.toggle('detached', state.notesPanel.mode !== 'tab');

    if (state.editors.panel) {
      state.editors.panel.destroy();
      state.editors.panel = null;
    }
    if (!d || state.route.view !== 'note' || state.notesPanel.mode === 'tab') {
      floatEl.hidden = true;
      if (dockedEl) dockedEl.hidden = true;
      if (splitterEl) splitterEl.hidden = true;
      positionTabIndicator();
      return;
    }

    if (state.notesPanel.mode === 'floating') {
      if (dockedEl) dockedEl.hidden = true;
      if (splitterEl) splitterEl.hidden = true;
      clampFloatingNotesRect();
      floatEl.hidden = false;
      state.editors.panel = createRichEditor($('floating-notes-body'), {
        markdown: d.notes.mine || '',
        label: 'My notes',
        placeholder: 'Write notes while reading the transcript…',
        compact: true,
        onChange: (md) => scheduleNoteSave('mine', md, state.editors.panel),
        onBlur: () => flushNoteSide('mine'),
        onFlush: (notify) => flushNoteSide('mine', notify),
      });
    } else if (state.notesPanel.mode === 'docked' && dockedEl && splitterEl) {
      floatEl.hidden = true;
      dockedEl.style.width = `${state.notesPanel.dockWidth}px`;
      dockedEl.hidden = false;
      splitterEl.hidden = false;
      state.editors.panel = createRichEditor($('docked-notes-body'), {
        markdown: d.notes.mine || '',
        label: 'My notes',
        placeholder: 'Write notes while reading the transcript…',
        compact: true,
        onChange: (md) => scheduleNoteSave('mine', md, state.editors.panel),
        onBlur: () => flushNoteSide('mine'),
        onFlush: (notify) => flushNoteSide('mine', notify),
      });
      $('btn-docked-to-float').onclick = () => setNotesPanelMode('floating');
      $('btn-docked-close').onclick = () => setNotesPanelMode('tab');
    }
    positionTabIndicator();
  }

  function wireDockedSplitter() {
    const splitter = $('docked-splitter');
    const pane = $('docked-notes-pane');
    if (!splitter || !pane) return;
    splitter.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      splitter.classList.add('active');
      const startX = e.clientX;
      const startW = pane.getBoundingClientRect().width;
      const onMove = (ev) => {
        const nextW = Math.max(260, Math.min(window.innerWidth * 0.6, startW + (startX - ev.clientX)));
        state.notesPanel.dockWidth = Math.round(nextW);
        pane.style.width = `${state.notesPanel.dockWidth}px`;
      };
      const onUp = () => {
        splitter.classList.remove('active');
        saveNotesPanelPrefs();
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  }

  function wireFloatingNotesChrome() {
    const panel = $('floating-notes');
    const header = $('floating-notes-header');
    $('floating-notes-grip').innerHTML = iconSvg('grip', 14);
    $('btn-notes-dock-right').innerHTML = iconSvg('dockRight', 14);
    $('btn-notes-close').innerHTML = iconSvg('x', 14);

    $('btn-notes-dock-right').onclick = () => setNotesPanelMode('docked');
    $('btn-notes-close').onclick = () => setNotesPanelMode('tab');

    // Drag floating Notes panel smoothly anywhere inside window
    header.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      e.preventDefault();
      panel.classList.add('dragging');
      const startX = e.clientX;
      const startY = e.clientY;
      const origX = state.notesPanel.x ?? panel.getBoundingClientRect().left;
      const origY = state.notesPanel.y ?? panel.getBoundingClientRect().top;

      const onMove = (ev) => {
        const w = panel.offsetWidth;
        const h = panel.offsetHeight;
        state.notesPanel.x = Math.max(8, Math.min(window.innerWidth - w - 8, origX + (ev.clientX - startX)));
        state.notesPanel.y = Math.max(48, Math.min(window.innerHeight - h - 8, origY + (ev.clientY - startY)));
        panel.style.left = `${Math.round(state.notesPanel.x)}px`;
        panel.style.top = `${Math.round(state.notesPanel.y)}px`;
      };
      const onUp = (ev) => {
        panel.classList.remove('dragging');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        // Dragging header back onto the tab bar returns Notes to tab; dragging to far right docks split!
        const tabsBar = $('note-primary-tabs');
        if (tabsBar) {
          const tr = tabsBar.getBoundingClientRect();
          if (ev.clientY >= tr.top - 10 && ev.clientY <= tr.bottom + 14 && ev.clientX >= tr.left && ev.clientX <= tr.right) {
            setNotesPanelMode('tab');
            return;
          }
        }
        saveNotesPanelPrefs();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    // Edge & corner resizing
    for (const handle of panel.querySelectorAll('.floating-notes-resize')) {
      handle.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const dir = handle.dataset.resize;
        const startX = e.clientX;
        const startY = e.clientY;
        const rect = panel.getBoundingClientRect();
        const onMove = (ev) => {
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          let { left, top, width, height } = rect;
          if (dir.includes('e')) width = Math.max(260, Math.min(window.innerWidth - left - 12, rect.width + dx));
          if (dir.includes('w')) {
            const newW = Math.max(260, Math.min(rect.right - 12, rect.width - dx));
            left = rect.right - newW;
            width = newW;
          }
          if (dir.includes('s')) height = Math.max(220, Math.min(window.innerHeight - top - 12, rect.height + dy));
          state.notesPanel.x = Math.round(left);
          state.notesPanel.y = Math.round(top);
          state.notesPanel.w = Math.round(width);
          state.notesPanel.h = Math.round(height);
          panel.style.left = `${state.notesPanel.x}px`;
          panel.style.width = `${state.notesPanel.w}px`;
          panel.style.height = `${state.notesPanel.h}px`;
        };
        const onUp = () => {
          saveNotesPanelPrefs();
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
    }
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
      if (state.activeTab === 'transcript') renderNoteBody();
    };
  }

  // --- Note Body Renderer (Always-Editable Summary/Notes OR Click-to-Edit Transcript) ---
  function renderNoteBody() {
    const d = state.detail;
    if (!d) return;
    const tools = $('note-tab-tools');
    const body = $('note-body-inner');

    if (state.editors.tab) {
      state.editors.tab.destroy();
      state.editors.tab = null;
    }

    const popoutTitle = state.notesPanel.mode === 'tab' ? 'Pop out My notes beside transcript (or drag the My notes tab)' : 'Return My notes to tab bar';
    const popoutBtnHtml = `<button id="btn-toggle-notes-panel" class="icon-btn" type="button" title="${popoutTitle}">${iconSvg(state.notesPanel.mode === 'tab' ? 'popout' : 'dockRight', 15)}</button>`;

    // Summary or My notes -> ALWAYS EDITABLE RICH EDITOR (ZERO "Edit" button!)
    if (state.activeTab === 'summary' || state.activeTab === 'mine') {
      const isSummary = state.activeTab === 'summary';
      tools.innerHTML = popoutBtnHtml;
      $('btn-toggle-notes-panel').onclick = () => {
        setNotesPanelMode(state.notesPanel.mode === 'tab' ? 'floating' : 'tab');
      };
      state.editors.tab = createRichEditor(body, {
        markdown: isSummary ? (d.notes.enhanced || '') : (d.notes.mine || ''),
        enhanced: isSummary,
        label: isSummary ? 'Summary' : 'My notes',
        placeholder: isSummary ? 'Click here to write or edit the summary…' : 'You can add notes here to guide the summary.',
        onChange: (md) => scheduleNoteSave(isSummary ? 'enhanced' : 'mine', md, state.editors.tab),
        onBlur: () => flushNoteSide(isSummary ? 'enhanced' : 'mine'),
        onFlush: (notify) => flushNoteSide(isSummary ? 'enhanced' : 'mine', notify),
      });
      return;
    }

    // Transcript Tab: Speech Bubbles + Click Text to Edit Right Away + Speaker Rename + Undo/Redo + Find!
    renderTranscriptTab(d, tools, body, popoutBtnHtml);
  }

  // --- Transcript Inline Editing + Undo/Redo + Speaker Rename ---
  function renderTranscriptTab(d, tools, body, popoutBtnHtml) {
    const canUndo = state.transcriptUndo.length > 0;
    const canRedo = state.transcriptRedo.length > 0;
    const showHistory = canUndo || canRedo;

    tools.innerHTML = `
      <button id="btn-tr-undo" class="icon-btn" type="button" title="Undo transcript edit (Ctrl+Z)" ${canUndo ? '' : 'disabled'} ${showHistory ? '' : 'hidden'}>${iconSvg('undo', 14)}</button>
      <button id="btn-tr-redo" class="icon-btn" type="button" title="Redo transcript edit (Ctrl+Shift+Z)" ${canRedo ? '' : 'disabled'} ${showHistory ? '' : 'hidden'}>${iconSvg('redo', 14)}</button>
      ${d.hiddenCount > 0 ? `<button id="btn-toggle-echo" class="btn btn-ghost" style="height:28px;font-size:11.5px" type="button">${state.showHiddenEcho ? 'Hide' : 'Show'} echo (${d.hiddenCount})</button>` : ''}
      ${state.findOpen ? `
        <div class="tr-find-box">
          ${iconSvg('search', 14)}
          <input id="tr-find-input" type="text" value="${esc(state.findQuery)}" placeholder="Search transcript…" autocomplete="off" />
          <span id="tr-find-count" class="tr-find-count"></span>
          <button id="tr-find-prev" class="icon-btn-sm" type="button" title="Previous match">${iconSvg('chevronUp', 13)}</button>
          <button id="tr-find-next" class="icon-btn-sm" type="button" title="Next match">${iconSvg('chevronDown', 13)}</button>
          <button id="tr-find-close" class="icon-btn-sm" type="button" title="Close (Esc)">${iconSvg('x', 13)}</button>
        </div>
      ` : `<button id="btn-find-tr" class="icon-btn" type="button" title="Search transcript (Ctrl+F)">${iconSvg('search', 15)}</button>`}
      ${popoutBtnHtml}
    `;

    $('btn-toggle-notes-panel').onclick = () => {
      setNotesPanelMode(state.notesPanel.mode === 'tab' ? 'floating' : 'tab');
    };
    if ($('btn-tr-undo')) $('btn-tr-undo').onclick = () => undoTranscript();
    if ($('btn-tr-redo')) $('btn-tr-redo').onclick = () => redoTranscript();
    if ($('btn-toggle-echo')) {
      $('btn-toggle-echo').onclick = () => { state.showHiddenEcho = !state.showHiddenEcho; renderNoteBody(); };
    }
    if ($('btn-find-tr')) {
      $('btn-find-tr').onclick = () => {
        state.findOpen = true;
        renderNoteBody();
        const inp = $('tr-find-input');
        if (inp) { inp.focus(); inp.select(); }
      };
    }

    const segs = d.segments.filter((s) => state.showHiddenEcho || !s.hidden);
    if (!segs.length) {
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

    const q = state.findOpen ? state.findQuery.trim() : '';
    const qLower = q.toLowerCase();
    let matchCounter = 0;
    const highlightText = (text) => {
      if (!qLower) return esc(text);
      const lower = text.toLowerCase();
      if (lower.length !== text.length) return esc(text);
      let out = '', cur = 0;
      while (true) {
        const idx = lower.indexOf(qLower, cur);
        if (idx < 0) { out += esc(text.slice(cur)); break; }
        out += esc(text.slice(cur, idx));
        out += `<mark class="find-hit" data-hit="${matchCounter++}">${esc(text.slice(idx, idx + qLower.length))}</mark>`;
        cur = idx + qLower.length;
      }
      return out;
    };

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
      html.push(`
        <div class="turn-head">
          ${!isMe
            ? `<button class="turn-speaker-btn" type="button" ${colorName ? `data-folder-color="${colorName}"` : ''} data-speaker-turn="${turnIdx}" data-seg-ids="${turnSegIds.join(',')}" title="Click to rename speaker">${esc(speakerLabel)}</button>`
            : `<span class="turn-speaker-btn me-speaker">${esc(speakerLabel)}</span>`
          }
          <button class="turn-time-btn${playable ? ' playable' : ''}" type="button" data-play-ms="${turn.startMs}" title="${playable ? `Play from ${formatClock(turn.startMs)}` : formatClock(turn.startMs)}">${formatClock(turn.startMs)}</button>
        </div>
      `);

      for (const b of bubbles) {
        html.push(`<p class="bubble ${isMe ? 'bubble-me' : 'bubble-them'}">`);
        b.forEach((l, li) => {
          if (li > 0) html.push(' ');
          html.push(
            `<span class="seg-wrap${l.hidden ? ' hidden-echo' : ''}" data-seg-id="${l.id}" data-ms="${l.startMs}">` +
              `<span class="seg-text" data-seg-id="${l.id}" title="Click to edit${playable ? ' · Click time to play' : ''}">${highlightText(l.text)}</span>` +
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

    // Wire click-to-edit on every transcript text span (EXACT Yogurt TranscriptWording UX: click text -> edit right away at caret!)
    for (const span of body.querySelectorAll('.seg-text')) {
      span.addEventListener('pointerup', (e) => {
        if (e.button !== 0) return;
        // Alt+Click plays audio from this segment immediately
        if (e.altKey && playable && state.audio) {
          const wrap = span.closest('.seg-wrap');
          if (wrap) state.audio.playFrom(Number(wrap.dataset.ms));
          return;
        }
        // If user dragged a multi-word selection across lines to copy, don't hijack
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && (!span.contains(sel.anchorNode) || !span.contains(sel.focusNode))) return;
        enterInlineSegmentEdit(span, e);
      });
    }

    // Wire click-to-play on turn timestamps and inline line timestamps
    if (playable) {
      for (const btn of body.querySelectorAll('[data-play-ms]')) {
        btn.onclick = (e) => {
          e.stopPropagation();
          if (state.audio) state.audio.playFrom(Number(btn.dataset.playMs));
        };
      }
    }

    // Wire click-to-rename on speaker names
    for (const btn of body.querySelectorAll('[data-speaker-turn]')) {
      btn.onclick = (e) => {
        e.stopPropagation();
        const turnIdx = Number(btn.dataset.speakerTurn);
        const turn = turns[turnIdx];
        const segIds = btn.dataset.segIds.split(',').map(Number).filter(Boolean);
        openSpeakerPopover(btn, turn, segIds);
      };
    }

    // Wire Find bar
    if (state.findOpen) {
      const input = $('tr-find-input');
      const hits = [...body.querySelectorAll('mark.find-hit')];
      const updateHit = () => {
        for (const h of hits) h.classList.remove('current');
        const countEl = $('tr-find-count');
        if (!hits.length) {
          if (countEl) countEl.textContent = q ? '0 of 0' : '';
          return;
        }
        state.findIndex = ((state.findIndex % hits.length) + hits.length) % hits.length;
        const cur = hits[state.findIndex];
        cur.classList.add('current');
        cur.scrollIntoView({ block: 'center' });
        if (countEl) countEl.textContent = `${state.findIndex + 1} of ${hits.length}`;
      };
      updateHit();
      input.oninput = () => {
        state.findQuery = input.value;
        state.findIndex = 0;
        renderNoteBody();
        const i2 = $('tr-find-input');
        if (i2) { i2.focus(); i2.setSelectionRange(i2.value.length, i2.value.length); }
      };
      input.onkeydown = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); state.findIndex += e.shiftKey ? -1 : 1; updateHit(); }
        if (e.key === 'Escape') { e.preventDefault(); state.findOpen = false; state.findQuery = ''; renderNoteBody(); }
      };
      $('tr-find-prev').onclick = () => { state.findIndex--; updateHit(); };
      $('tr-find-next').onclick = () => { state.findIndex++; updateHit(); };
      $('tr-find-close').onclick = () => { state.findOpen = false; state.findQuery = ''; renderNoteBody(); };
    }

    if (state.audio) highlightPlayingSegment(state.audio.currentTime * 1000);
  }

  // Click any transcript line -> immediate inline plaintext editing right at clicked caret!
  function enterInlineSegmentEdit(span, pointerEvent) {
    if (span.contentEditable === 'plaintext-only') return;
    const d = state.detail;
    const segId = Number(span.dataset.segId);
    const seg = d && d.segments.find((s) => s.id === segId);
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
          renderNoteBody();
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
        if (state.findOpen) renderNoteBody();
        else updateTranscriptUndoButtons();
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
    if (state.activeTab !== 'transcript') return;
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
    renderNoteBody();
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
    renderNoteBody();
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
      renderNoteBody();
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
    wireFloatingNotesChrome();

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

    window.addEventListener('resize', () => {
      positionTabIndicator();
      if (state.notesPanel.mode === 'floating' && !$('floating-notes').hidden) {
        clampFloatingNotesRect();
      }
    });

    window.addEventListener('beforeunload', () => {
      // Best-effort flush if user closes window right after typing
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
          const text = state.activeTab === 'mine' ? state.detail.notes.mine : (state.detail.notes.enhanced || state.detail.notes.mine);
          copyText(text, 'Copied notes');
        });
        return;
      }
      if (mod && e.key.toLowerCase() === 'f' && state.route.view === 'note' && state.activeTab === 'transcript') {
        e.preventDefault();
        state.findOpen = true;
        renderNoteBody();
        const inp = $('tr-find-input');
        if (inp) { inp.focus(); inp.select(); }
        return;
      }
      if (mod && !e.altKey && e.key.toLowerCase() === 'n' && (state.route.view === 'home' || state.route.view === 'folder') && !inEditable) {
        e.preventDefault();
        createNewNote(state.route.view === 'folder' ? state.route.id : null);
        return;
      }
      if (mod && !e.altKey && e.key.toLowerCase() === 'z' && state.route.view === 'note' && state.activeTab === 'transcript' && !inEditable) {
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

  // --- Boot ---
  async function boot() {
    wireEvents();
    await refreshBootstrap();
    await loadCurrentView();
  }

  boot().catch((err) => {
    $('content').innerHTML = `<div class="empty-state"><h2>Could not load library</h2><p>${esc(err.message)}</p></div>`;
  });
})();
