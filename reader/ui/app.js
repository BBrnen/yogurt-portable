(() => {
  'use strict';

  const FOLDER_COLORS = ['default', 'violet', 'blue', 'teal', 'green', 'amber', 'orange', 'rose'];
  const SPEAKER_COLORS = ['violet', 'blue', 'teal', 'green', 'amber', 'orange', 'rose'];

  const state = {
    version: '',
    settings: null,
    folders: [],
    route: { view: 'home' }, // { view: 'home'|'folder'|'note'|'trash'|'settings', id? }
    history: [],
    future: [],
    cards: [],
    cardsMore: false,
    detail: null,
    activeTab: 'summary', // 'summary' | 'mine' | 'transcript'
    editing: false,
    dirtyContent: null,
    showHiddenEcho: false,
    findOpen: false,
    findQuery: '',
    findIndex: 0,
    searchOpen: false,
    searchHits: [],
    searchSelected: 0,
    folderPopoverOpen: false,
    editingFolderId: null,
    selectedFolderColor: 'default',
    audio: null,
  };

  const $ = (id) => document.getElementById(id);

  // --- API helper ---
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

  let toastTimer = null;
  function showToast(msg, ms = 3200) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  }

  // --- Escape & Lightweight Markdown Renderer (zero heavy deps!) ---
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderInline(raw) {
    // Preserve <mine>...</mine> markers safely before escaping
    const mineOpen = '\u0004MINE_O\u0004';
    const mineClose = '\u0004MINE_C\u0004';
    let s = String(raw || '').replace(/<mine>/g, mineOpen).replace(/<\/mine>/g, mineClose);
    s = esc(s);
    // Inline code
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    // Links [text](https://...)
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
    // Bold **text** or __text__
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    // Italic *text*
    s = s.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');
    // Restore <mine> spans
    s = s.replaceAll(mineOpen, '<span class="mine-span">').replaceAll(mineClose, '</span>');
    return s;
  }

  function renderMarkdown(md) {
    if (!md || !md.trim()) return '';
    const lines = md.replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let listType = null; // 'ul' | 'ol'
    let inCode = false;
    let codeBuf = [];

    const closeList = () => {
      if (listType) { out.push(`</${listType}>`); listType = null; }
    };

    for (const line of lines) {
      if (line.trim().startsWith('```')) {
        closeList();
        if (!inCode) { inCode = true; codeBuf = []; }
        else { out.push(`<pre><code>${esc(codeBuf.join('\n'))}</code></pre>`); inCode = false; }
        continue;
      }
      if (inCode) { codeBuf.push(line); continue; }

      const trimmed = line.trim();
      if (!trimmed) { closeList(); continue; }

      const h = /^(#{1,3})\s+(.*)$/.exec(trimmed);
      if (h) {
        closeList();
        const lvl = h[1].length;
        out.push(`<h${lvl}>${renderInline(h[2])}</h${lvl}>`);
        continue;
      }

      if (trimmed.startsWith('> ')) {
        closeList();
        out.push(`<blockquote>${renderInline(trimmed.slice(2))}</blockquote>`);
        continue;
      }

      const ul = /^[-*+]\s+(.*)$/.exec(trimmed);
      if (ul) {
        if (listType !== 'ul') { closeList(); listType = 'ul'; out.push('<ul>'); }
        out.push(`<li>${renderInline(ul[1])}</li>`);
        continue;
      }

      const ol = /^\d+[.)]\s+(.*)$/.exec(trimmed);
      if (ol) {
        if (listType !== 'ol') { closeList(); listType = 'ol'; out.push('<ol>'); }
        out.push(`<li>${renderInline(ol[1])}</li>`);
        continue;
      }

      closeList();
      out.push(`<p>${renderInline(trimmed)}</p>`);
    }
    if (inCode) out.push(`<pre><code>${esc(codeBuf.join('\n'))}</code></pre>`);
    closeList();
    return out.join('\n');
  }

  // --- Formatting helpers ---
  function formatDayHeading(ms) {
    const d = new Date(ms);
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((startOfToday - startOfDay) / 86400000);
    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
  }

  function formatTime(ms) {
    return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  function formatDuration(m) {
    const ms = m.durationMs != null ? m.durationMs : (m.endedAt ? m.endedAt - m.startedAt : null);
    if (!ms || ms < 30000) return '';
    const mins = Math.max(1, Math.round(ms / 60000));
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
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  // --- Theme ---
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme || 'system');
  }

  // --- Audio controller (dual-track me + them synced, zero cost when no audio) ---
  function destroyAudio() {
    if (!state.audio) return;
    for (const el of state.audio.els) {
      el.pause();
      el.removeAttribute('src');
      el.load();
    }
    state.audio = null;
  }

  function initAudio(meetingId, tracks) {
    destroyAudio();
    if (!tracks || !tracks.length) return;
    const els = tracks.map((t) => {
      const a = new Audio(`/audio/${encodeURIComponent(meetingId)}/${t}`);
      a.preload = 'metadata';
      return a;
    });
    const primary = els[0];
    const ctrl = {
      els,
      primary,
      playing: false,
      duration: 0,
      currentTime: 0,
      rate: 1,
      activeSegKey: null,
    };

    const syncUI = () => {
      const seek = $('audio-seek');
      const timeEl = $('audio-time');
      const playBtn = $('audio-play-btn');
      if (seek && ctrl.duration > 0) {
        seek.max = String(ctrl.duration);
        seek.value = String(Math.min(ctrl.currentTime, ctrl.duration));
      }
      if (timeEl) {
        timeEl.textContent = `${formatClock(ctrl.currentTime * 1000)} / ${formatClock(ctrl.duration * 1000)}`;
      }
      if (playBtn) {
        playBtn.innerHTML = ctrl.playing
          ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>'
          : '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>';
      }
      highlightPlayingSegment(ctrl.currentTime * 1000);
    };

    primary.addEventListener('loadedmetadata', () => {
      ctrl.duration = Math.max(ctrl.duration, Number.isFinite(primary.duration) ? primary.duration : 0);
      syncUI();
    });
    if (els[1]) {
      els[1].addEventListener('loadedmetadata', () => {
        ctrl.duration = Math.max(ctrl.duration, Number.isFinite(els[1].duration) ? els[1].duration : 0);
        syncUI();
      });
    }
    primary.addEventListener('timeupdate', () => {
      ctrl.currentTime = primary.currentTime;
      if (els[1] && ctrl.playing && Math.abs(els[1].currentTime - primary.currentTime) > 0.25) {
        if (!Number.isFinite(els[1].duration) || primary.currentTime < els[1].duration) {
          els[1].currentTime = primary.currentTime;
        }
      }
      syncUI();
    });
    primary.addEventListener('ended', () => {
      ctrl.playing = false;
      for (const el of els) el.pause();
      syncUI();
    });

    ctrl.play = () => {
      ctrl.playing = true;
      for (const el of els) {
        el.playbackRate = ctrl.rate;
        if (!Number.isFinite(el.duration) || ctrl.currentTime < el.duration) {
          el.currentTime = ctrl.currentTime;
          el.play().catch(() => {});
        }
      }
      syncUI();
    };
    ctrl.pause = () => {
      ctrl.playing = false;
      for (const el of els) el.pause();
      syncUI();
    };
    ctrl.toggle = () => (ctrl.playing ? ctrl.pause() : ctrl.play());
    ctrl.seek = (sec) => {
      const clamped = Math.max(0, ctrl.duration > 0 ? Math.min(sec, ctrl.duration) : sec);
      ctrl.currentTime = clamped;
      for (const el of els) {
        if (!Number.isFinite(el.duration) || clamped <= el.duration) el.currentTime = clamped;
      }
      syncUI();
    };
    ctrl.setRate = (r) => {
      ctrl.rate = r;
      for (const el of els) el.playbackRate = r;
    };

    state.audio = ctrl;
  }

  function highlightPlayingSegment(ms) {
    if (!state.detail || state.activeTab !== 'transcript') return;
    const prev = document.querySelector('.seg-line.playing');
    if (prev) prev.classList.remove('playing');
    if (!state.audio || (!state.audio.playing && ms === 0)) return;
    const segs = state.detail.segments.filter((s) => state.showHiddenEcho || !s.hidden);
    // Binary search for latest segment with startMs <= ms
    let lo = 0, hi = segs.length - 1, best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (segs[mid].startMs <= ms) { best = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    if (best >= 0) {
      const el = document.querySelector(`.seg-line[data-seg-id="${segs[best].id}"]`);
      if (el) el.classList.add('playing');
    }
  }

  // --- Navigation ---
  function routeKey(r) { return `${r.view}:${r.id || ''}`; }

  async function navigate(next, pushHistory = true) {
    if (state.editing && state.dirtyContent !== null) {
      await flushEdit();
    }
    if (pushHistory && routeKey(next) !== routeKey(state.route)) {
      state.history.push(state.route);
      if (state.history.length > 50) state.history.shift();
      state.future = [];
    }
    if (next.view !== 'note') {
      destroyAudio();
      state.detail = null;
      state.editing = false;
      state.dirtyContent = null;
      state.findOpen = false;
      state.folderPopoverOpen = false;
    }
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

    const list = $('folders-list');
    list.innerHTML = '';
    for (const f of state.folders) {
      const row = document.createElement('div');
      row.className = `folder-row c-${f.color || 'default'}${state.route.view === 'folder' && state.route.id === f.id ? ' active' : ''}`;
      row.innerHTML = `
        <button class="folder-main" type="button">
          <span class="folder-dot"></span>
          <span class="folder-name">${esc(f.name)}</span>
          <span class="nav-count">${f.count || ''}</span>
        </button>
        <button class="folder-edit" type="button" title="Edit folder">⋯</button>
      `;
      row.querySelector('.folder-main').onclick = () => navigate({ view: 'folder', id: f.id });
      row.querySelector('.folder-edit').onclick = (e) => { e.stopPropagation(); openFolderModal(f); };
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

  async function refreshBootstrap() {
    const data = await api('/api/bootstrap');
    state.version = data.version;
    state.settings = data.settings;
    state.folders = data.folders || [];
    applyTheme(state.settings.theme);
    renderSidebar();
  }

  // --- Load Views ---
  async function loadCurrentView() {
    const r = state.route;
    $('topbar-actions').innerHTML = '';
    if (r.view === 'home' || r.view === 'folder' || r.view === 'trash') {
      const folder = r.view === 'folder' ? state.folders.find((f) => f.id === r.id) : null;
      $('topbar-title').textContent = r.view === 'trash' ? 'Trash' : folder ? folder.name : 'Meetings';
      const qs = new URLSearchParams({ limit: '40' });
      if (r.view === 'folder' && r.id) qs.set('folder', r.id);
      if (r.view === 'trash') qs.set('trashed', '1');
      const data = await api(`/api/meetings?${qs}`);
      state.cards = data.cards || [];
      state.cardsMore = !!data.more;
      renderListView(folder);
    } else if (r.view === 'note' && r.id) {
      const detail = await api(`/api/meeting/${encodeURIComponent(r.id)}`);
      state.detail = detail;
      state.editing = false;
      state.dirtyContent = null;
      state.showHiddenEcho = false;
      state.findOpen = false;
      state.findQuery = '';
      state.folderPopoverOpen = false;
      const hasSummary = !!(detail.notes.enhanced && detail.notes.enhanced.trim());
      const hasMine = !!(detail.notes.mine && detail.notes.mine.trim());
      state.activeTab = hasSummary ? 'summary' : (hasMine ? 'mine' : (detail.segments.length ? 'transcript' : 'summary'));
      initAudio(detail.id, detail.tracks);
      renderNoteView();
    } else if (r.view === 'settings') {
      $('topbar-title').textContent = 'Settings';
      await refreshBootstrap();
      renderSettingsView();
    }
  }

  // --- Meetings List View ---
  function renderListView(folder) {
    const isTrash = state.route.view === 'trash';
    const content = $('content');
    const title = isTrash ? 'Trash' : (folder ? folder.name : 'Your meetings');

    if (isTrash && state.cards.length) {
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
      $('topbar-actions').appendChild(btn);
    }

    if (!state.cards.length) {
      content.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>
          </div>
          <h2>${isTrash ? 'Trash is empty' : (folder ? `No meetings in ${esc(folder.name)}` : 'No meetings yet')}</h2>
          <p>${isTrash ? 'Deleted meetings appear here until restored or permanently removed.' : 'Import a Yogurt backup (.zip) or choose your shared Backup Folder to read and search your summaries and transcripts.'}</p>
          ${!isTrash ? `
            <div class="empty-actions">
              <button id="empty-import-btn" class="btn btn-primary" type="button">Import backup (.zip)</button>
              <button id="empty-folder-btn" class="btn" type="button">Backup folder settings</button>
            </div>
          ` : ''}
        </div>
      `;
      if (!isTrash) {
        $('empty-import-btn').onclick = () => runImport(false);
        $('empty-folder-btn').onclick = () => navigate({ view: 'settings' });
      }
      return;
    }

    // Group by calendar day
    const groups = [];
    for (const c of state.cards) {
      const key = new Date(c.startedAt).toDateString();
      if (!groups.length || groups[groups.length - 1].key !== key) {
        groups.push({ key, label: formatDayHeading(c.startedAt), items: [c] });
      } else {
        groups[groups.length - 1].items.push(c);
      }
    }

    const html = [`<div class="list-page"><div class="page-head"><h1>${esc(title)}</h1></div>`];
    for (const g of groups) {
      html.push(`<section class="day-group"><h2 class="day-heading">${esc(g.label)}</h2><ul class="meeting-list">`);
      for (const c of g.items) {
        const dur = formatDuration(c);
        const people = (c.attendees || []).slice(0, 3).map((p) => p.name).filter(Boolean).join(', ');
        const extra = (c.attendees || []).length > 3 ? ` +${c.attendees.length - 3}` : '';
        const folderChips = (c.folders || []).map((f) => `<span class="chip c-${esc(f.color)}"><span class="folder-dot"></span>${esc(f.name)}</span>`).join('');
        html.push(`
          <li class="meeting-row" data-id="${esc(c.id)}">
            <div class="meeting-row-body">
              <div class="meeting-row-top">
                <span class="meeting-title">${esc(c.title || 'Untitled meeting')}</span>
                <span class="meeting-time">${esc(formatTime(c.startedAt))}${dur ? ` · ${esc(dur)}` : ''}</span>
              </div>
              ${c.preview ? `<p class="meeting-preview">${esc(c.preview)}</p>` : ''}
              <div class="meeting-meta-row">
                ${people ? `<span>${esc(people + extra)}</span>` : ''}
                ${folderChips}
                ${c.hasAudio ? '<span class="chip chip-audio">Audio</span>' : ''}
              </div>
            </div>
            <div class="row-actions">
              ${isTrash
                ? `<button class="btn" data-act="restore" type="button">Restore</button><button class="btn btn-danger" data-act="delete" type="button">Delete</button>`
                : `<button class="icon-btn" data-act="trash" type="button" title="Move to Trash"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg></button>`
              }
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

    for (const row of content.querySelectorAll('.meeting-row')) {
      const id = row.dataset.id;
      row.onclick = () => navigate({ view: 'note', id });
      const trashBtn = row.querySelector('[data-act="trash"]');
      if (trashBtn) trashBtn.onclick = async (e) => {
        e.stopPropagation();
        await api(`/api/meeting/${encodeURIComponent(id)}/trash`, { method: 'POST' });
        showToast('Moved to Trash');
        await refreshBootstrap();
        await loadCurrentView();
      };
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

    const moreBtn = $('btn-load-more');
    if (moreBtn) {
      moreBtn.onclick = async () => {
        const last = state.cards[state.cards.length - 1];
        if (!last) return;
        const qs = new URLSearchParams({ limit: '40', beforeAt: String(last.startedAt), beforeId: last.id });
        if (state.route.view === 'folder' && state.route.id) qs.set('folder', state.route.id);
        if (isTrash) qs.set('trashed', '1');
        const data = await api(`/api/meetings?${qs}`);
        state.cards = state.cards.concat(data.cards || []);
        state.cardsMore = !!data.more;
        renderListView(folder);
      };
    }
  }

  // --- Meeting Detail View ---
  function buildExportMarkdown(d) {
    const parts = [`# ${d.title || 'Untitled meeting'}`];
    const dateStr = new Date(d.startedAt).toLocaleString();
    const dur = formatDuration(d);
    parts.push(`*${dateStr}${dur ? ` · ${dur}` : ''}*`);
    if (d.attendees && d.attendees.length) {
      parts.push(`**Attendees:** ${d.attendees.map((p) => p.name).join(', ')}`);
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
      for (const s of visSegs) {
        const who = s.track === 'me' ? (state.settings?.myName || 'You') : (s.speaker || 'Them');
        parts.push(`**[${formatClock(s.startMs)}] ${who}:** ${s.text}`);
      }
    }
    return parts.join('\n') + '\n';
  }

  async function flushEdit() {
    if (!state.detail || state.dirtyContent === null) return;
    const side = state.activeTab === 'summary' ? 'enhanced' : 'mine';
    const content = state.dirtyContent;
    state.dirtyContent = null;
    await api(`/api/meeting/${encodeURIComponent(state.detail.id)}/notes`, {
      method: 'POST',
      body: { side, content },
    });
    if (side === 'enhanced') {
      state.detail.notes.enhanced = content;
      state.detail.notes.edited = true;
    } else {
      state.detail.notes.mine = content;
    }
    const ind = $('save-indicator');
    if (ind) ind.textContent = 'Saved';
  }

  function renderNoteView() {
    const d = state.detail;
    if (!d) return;
    $('topbar-title').textContent = d.title || 'Untitled meeting';

    const actions = $('topbar-actions');
    actions.innerHTML = `
      <button id="btn-copy-md" class="btn btn-ghost" type="button" title="Copy meeting as Markdown">Copy MD</button>
      <button id="btn-export-md" class="btn btn-ghost" type="button" title="Save meeting as .md file">Export .md</button>
      ${d.trashedAt == null
        ? '<button id="btn-trash-note" class="btn btn-ghost" type="button" title="Move to Trash">Trash</button>'
        : '<button id="btn-restore-note" class="btn btn-primary" type="button">Restore</button>'
      }
    `;
    $('btn-copy-md').onclick = async () => {
      const text = buildExportMarkdown(d);
      try {
        await navigator.clipboard.writeText(text);
        showToast('Copied meeting Markdown to clipboard');
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        showToast(ok ? 'Copied meeting Markdown to clipboard' : 'Could not access clipboard');
      }
    };
    $('btn-export-md').onclick = async () => {
      const safe = (d.title || 'meeting').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80);
      const res = await api('/api/export-markdown', {
        method: 'POST',
        body: { defaultName: `${safe}.md`, content: buildExportMarkdown(d) },
      });
      if (res.ok) showToast('Exported Markdown file');
    };
    if ($('btn-trash-note')) {
      $('btn-trash-note').onclick = async () => {
        await api(`/api/meeting/${encodeURIComponent(d.id)}/trash`, { method: 'POST' });
        showToast('Moved to Trash');
        await refreshBootstrap();
        navigate({ view: 'home' });
      };
    }
    if ($('btn-restore-note')) {
      $('btn-restore-note').onclick = async () => {
        await api(`/api/meeting/${encodeURIComponent(d.id)}/restore`, { method: 'POST' });
        showToast('Restored from Trash');
        await refreshBootstrap();
        await loadCurrentView();
      };
    }

    const dur = formatDuration(d);
    const dateLine = new Date(d.startedAt).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    const peopleText = (d.attendees || []).map((p) => p.name).filter(Boolean).join(', ');
    const memberIds = new Set((d.folders || []).map((f) => f.id));

    const content = $('content');
    content.innerHTML = `
      <div class="note-page">
        <div class="note-header">
          ${d.trashedAt != null ? `
            <div class="trash-banner">
              <span>This meeting is in the Trash.</span>
              <button id="banner-delete-forever" class="btn btn-danger" type="button">Delete permanently</button>
            </div>
          ` : ''}
          <input id="note-title-input" class="note-title-input" type="text" value="${esc(d.title)}" placeholder="Untitled meeting" />
          <div class="note-meta">
            <span>${esc(dateLine)}${dur ? ` · ${esc(dur)}` : ''}</span>
            ${d.app ? `<span>· ${esc(d.app)}</span>` : ''}
            ${peopleText ? `<span>· ${esc(peopleText)}</span>` : ''}
          </div>
          <div class="note-folders">
            ${(d.folders || []).map((f) => `<span class="chip c-${esc(f.color)}"><span class="folder-dot"></span>${esc(f.name)}</span>`).join('')}
            <div class="folder-picker-wrap">
              <button id="btn-folder-picker" class="chip" type="button">+ Folder</button>
              <div id="folder-popover" class="folder-popover" ${state.folderPopoverOpen ? '' : 'hidden'}>
                ${state.folders.length ? state.folders.map((f) => `
                  <button class="folder-check-row c-${esc(f.color)}" data-fid="${esc(f.id)}" type="button">
                    <span>${memberIds.has(f.id) ? '☑' : '☐'}</span>
                    <span class="folder-dot"></span>
                    <span>${esc(f.name)}</span>
                  </button>
                `).join('') : '<div style="padding:8px;font-size:12px;color:var(--muted)">No folders yet. Create one in the sidebar.</div>'}
              </div>
            </div>
          </div>
        </div>

        <div class="note-tabs-bar">
          <div class="tabs" role="tablist">
            <button class="tab-btn${state.activeTab === 'summary' ? ' active' : ''}" data-tab="summary" type="button">Summary</button>
            <button class="tab-btn${state.activeTab === 'mine' ? ' active' : ''}" data-tab="mine" type="button">My Notes</button>
            <button class="tab-btn${state.activeTab === 'transcript' ? ' active' : ''}" data-tab="transcript" type="button">Transcript${d.segments.length ? ` (${d.segments.filter((s) => !s.hidden).length})` : ''}</button>
          </div>
          <div class="tab-tools" id="tab-tools"></div>
        </div>

        <div class="note-body-scroll" id="note-body-scroll">
          <div class="note-body-inner" id="note-body-inner"></div>
        </div>

        ${d.tracks && d.tracks.length ? `
          <div class="audio-dock">
            <div class="audio-dock-inner">
              <button id="audio-play-btn" class="audio-play-btn" type="button" title="Play / Pause">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
              </button>
              <button id="audio-back-15" class="btn btn-ghost" type="button" title="Back 15s">-15s</button>
              <button id="audio-fwd-15" class="btn btn-ghost" type="button" title="Forward 15s">+15s</button>
              <input id="audio-seek" class="audio-seek" type="range" min="0" max="100" step="0.1" value="0" />
              <span id="audio-time" class="audio-time">00:00 / 00:00</span>
              <select id="audio-speed" class="audio-speed" title="Playback speed">
                <option value="1">1x</option>
                <option value="1.25">1.25x</option>
                <option value="1.5">1.5x</option>
                <option value="2">2x</option>
              </select>
              <button id="audio-delete-btn" class="btn btn-ghost" type="button" title="Delete local audio files to free space">Remove audio</button>
            </div>
          </div>
        ` : ''}
      </div>
    `;

    const titleInput = $('note-title-input');
    const saveTitle = async () => {
      const next = titleInput.value.trim();
      if (!next || next === d.title) { titleInput.value = d.title; return; }
      await api(`/api/meeting/${encodeURIComponent(d.id)}/rename`, { method: 'POST', body: { title: next } });
      d.title = next;
      $('topbar-title').textContent = next;
      showToast('Title updated');
    };
    titleInput.onblur = saveTitle;
    titleInput.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); titleInput.blur(); } };

    if ($('banner-delete-forever')) {
      $('banner-delete-forever').onclick = async () => {
        if (!confirm('Permanently delete this meeting and any local audio?')) return;
        await api(`/api/meeting/${encodeURIComponent(d.id)}`, { method: 'DELETE' });
        showToast('Deleted permanently');
        navigate({ view: 'trash' });
      };
    }

    $('btn-folder-picker').onclick = (e) => {
      e.stopPropagation();
      state.folderPopoverOpen = !state.folderPopoverOpen;
      $('folder-popover').hidden = !state.folderPopoverOpen;
    };
    for (const btn of content.querySelectorAll('.folder-check-row')) {
      btn.onclick = async (e) => {
        e.stopPropagation();
        const fid = btn.dataset.fid;
        const member = !memberIds.has(fid);
        await api(`/api/meeting/${encodeURIComponent(d.id)}/folder`, { method: 'POST', body: { folderId: fid, member } });
        await refreshBootstrap();
        const updated = await api(`/api/meeting/${encodeURIComponent(d.id)}`);
        d.folders = updated.folders;
        renderNoteView();
      };
    }

    for (const tabBtn of content.querySelectorAll('.tab-btn')) {
      tabBtn.onclick = async () => {
        if (state.editing && state.dirtyContent !== null) await flushEdit();
        state.editing = false;
        state.activeTab = tabBtn.dataset.tab;
        for (const b of content.querySelectorAll('.tab-btn')) b.classList.toggle('active', b === tabBtn);
        renderNoteBody();
      };
    }

    if (state.audio && $('audio-play-btn')) {
      $('audio-play-btn').onclick = () => state.audio.toggle();
      $('audio-back-15').onclick = () => state.audio.seek(state.audio.currentTime - 15);
      $('audio-fwd-15').onclick = () => state.audio.seek(state.audio.currentTime + 15);
      $('audio-seek').oninput = (e) => state.audio.seek(Number(e.target.value));
      $('audio-speed').value = String(state.audio.rate);
      $('audio-speed').onchange = (e) => state.audio.setRate(Number(e.target.value));
      $('audio-delete-btn').onclick = async () => {
        if (!confirm('Remove local audio files for this meeting? Your summary, notes, and transcript will stay intact.')) return;
        destroyAudio();
        await api(`/api/meeting/${encodeURIComponent(d.id)}/audio`, { method: 'DELETE' });
        d.tracks = [];
        showToast('Audio removed');
        renderNoteView();
      };
    }

    renderNoteBody();
  }

  function renderNoteBody() {
    const d = state.detail;
    if (!d) return;
    const tools = $('tab-tools');
    const body = $('note-body-inner');

    if (state.activeTab === 'summary' || state.activeTab === 'mine') {
      const isSummary = state.activeTab === 'summary';
      const md = isSummary ? (d.notes.enhanced || '') : (d.notes.mine || '');
      tools.innerHTML = state.editing
        ? `<span id="save-indicator" class="save-indicator"></span><button id="btn-done-edit" class="btn btn-primary" type="button">Done</button>`
        : `<button id="btn-start-edit" class="btn" type="button">Edit</button>`;

      if (state.editing) {
        body.innerHTML = `<textarea id="md-editor" class="md-editor" placeholder="Write Markdown notes…">${esc(md)}</textarea>`;
        const ta = $('md-editor');
        ta.focus();
        let saveTimer = null;
        ta.oninput = () => {
          state.dirtyContent = ta.value;
          const ind = $('save-indicator');
          if (ind) ind.textContent = 'Unsaved…';
          clearTimeout(saveTimer);
          saveTimer = setTimeout(() => { flushEdit().catch(() => {}); }, 700);
        };
        ta.onblur = () => { clearTimeout(saveTimer); flushEdit().catch(() => {}); };
        ta.onkeydown = (e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            clearTimeout(saveTimer);
            flushEdit().then(() => showToast('Saved')).catch(() => {});
          }
        };
        $('btn-done-edit').onclick = async () => {
          clearTimeout(saveTimer);
          await flushEdit();
          state.editing = false;
          renderNoteBody();
        };
      } else {
        const rendered = renderMarkdown(md);
        body.innerHTML = rendered
          ? `<div class="prose" id="prose-view" title="Double-click to edit">${rendered}</div>`
          : `<div class="prose-empty">${isSummary ? 'No summary yet for this meeting.' : 'No personal notes yet.'} <button id="btn-empty-edit" class="btn" style="margin-left:8px" type="button">Add text</button></div>`;
        $('btn-start-edit').onclick = () => { state.editing = true; renderNoteBody(); };
        if ($('btn-empty-edit')) $('btn-empty-edit').onclick = () => { state.editing = true; renderNoteBody(); };
        if ($('prose-view')) $('prose-view').ondblclick = () => { state.editing = true; renderNoteBody(); };
      }
      return;
    }

    // Transcript tab
    tools.innerHTML = `
      ${d.hiddenCount > 0 ? `<button id="btn-toggle-echo" class="btn btn-ghost" type="button">${state.showHiddenEcho ? 'Hide' : 'Show'} echo (${d.hiddenCount})</button>` : ''}
      <button id="btn-find-tr" class="btn" type="button" title="Find in transcript (Ctrl+F)">Find</button>
    `;
    if ($('btn-toggle-echo')) {
      $('btn-toggle-echo').onclick = () => { state.showHiddenEcho = !state.showHiddenEcho; renderNoteBody(); };
    }
    $('btn-find-tr').onclick = () => {
      state.findOpen = !state.findOpen;
      if (!state.findOpen) state.findQuery = '';
      renderNoteBody();
      if (state.findOpen && $('tr-find-input')) $('tr-find-input').focus();
    };

    const segs = d.segments.filter((s) => state.showHiddenEcho || !s.hidden);
    if (!segs.length) {
      body.innerHTML = '<div class="prose-empty">No transcript lines saved for this meeting.</div>';
      return;
    }

    // Group consecutive segments by speaker & track into clean turns
    const turns = [];
    for (const s of segs) {
      const key = `${s.track}:${s.speaker || ''}`;
      const prev = turns[turns.length - 1];
      if (prev && prev.key === key && s.startMs - prev.endMs < 60000) {
        prev.lines.push(s);
        prev.endMs = s.endMs;
      } else {
        turns.push({ key, track: s.track, speaker: s.speaker, speakerColor: s.speakerColor, startMs: s.startMs, endMs: s.endMs, lines: [s] });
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

    const playable = d.tracks && d.tracks.length > 0;
    const myLabel = state.settings?.myName || 'You';
    const html = [];
    if (state.findOpen) {
      html.push(`
        <div class="transcript-find-bar">
          <input id="tr-find-input" type="text" value="${esc(state.findQuery)}" placeholder="Find in transcript…" autocomplete="off" />
          <span id="tr-find-count" class="find-count"></span>
          <button id="tr-find-prev" class="icon-btn-sm" type="button" title="Previous">↑</button>
          <button id="tr-find-next" class="icon-btn-sm" type="button" title="Next">↓</button>
          <button id="tr-find-close" class="icon-btn-sm" type="button" title="Close">✕</button>
        </div>
      `);
    }
    html.push('<div class="turn-list">');
    for (const turn of turns) {
      const name = turn.track === 'me' ? myLabel : (turn.speaker || 'Them');
      const colorCls = turn.track === 'them' && turn.speakerColor != null ? ` c-${SPEAKER_COLORS[turn.speakerColor % SPEAKER_COLORS.length]}` : '';
      html.push(`
        <div class="turn${colorCls}">
          <div class="turn-head">
            <span class="turn-speaker${turn.track === 'me' ? ' me' : ''}">${esc(name)}</span>
            <span class="turn-time">${formatClock(turn.startMs)}</span>
          </div>
          <div class="turn-lines">
            ${turn.lines.map((l) => `<span class="seg-line${playable ? ' playable' : ''}${l.hidden ? ' hidden-echo' : ''}" data-seg-id="${l.id}" data-ms="${l.startMs}" title="${formatClock(l.startMs)}">${highlightText(l.text)}</span>`).join(' ')}
          </div>
        </div>
      `);
    }
    html.push('</div>');
    body.innerHTML = html.join('');

    if (playable) {
      for (const el of body.querySelectorAll('.seg-line.playable')) {
        el.onclick = () => {
          if (!state.audio) return;
          state.audio.seek(Number(el.dataset.ms) / 1000);
          state.audio.play();
        };
      }
    }

    if (state.findOpen) {
      const input = $('tr-find-input');
      const hits = [...body.querySelectorAll('mark.find-hit')];
      const updateHit = () => {
        for (const h of hits) h.classList.remove('current');
        if (!hits.length) {
          $('tr-find-count').textContent = q ? '0 matches' : '';
          return;
        }
        state.findIndex = ((state.findIndex % hits.length) + hits.length) % hits.length;
        const cur = hits[state.findIndex];
        cur.classList.add('current');
        cur.scrollIntoView({ block: 'center' });
        $('tr-find-count').textContent = `${state.findIndex + 1} / ${hits.length}`;
      };
      updateHit();
      input.oninput = () => { state.findQuery = input.value; state.findIndex = 0; renderNoteBody(); const i2 = $('tr-find-input'); if (i2) { i2.focus(); i2.setSelectionRange(i2.value.length, i2.value.length); } };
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
      showToast(`Backup imported: ${parts.join(', ')}`, 4000);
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

  // --- Settings View ---
  function renderSettingsView() {
    const s = state.settings;
    if (!s) return;
    const content = $('content');
    content.innerHTML = `
      <div class="settings-page">
        <h1>Settings</h1>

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
              <p class="settings-desc">When syncing a newer backup, update changed summaries, transcripts, and folders while keeping local-only items.</p>
            </div>
            <button id="sw-update-existing" class="switch" role="switch" aria-checked="${s.updateExisting}" type="button"></button>
          </div>
          <div class="settings-row">
            <div class="settings-row-copy">
              <span class="settings-label">Include audio files when exporting</span>
              <p class="settings-desc">Off by default for fast, tiny text-only backups (summaries, notes & transcripts).</p>
            </div>
            <button id="sw-include-audio" class="switch" role="switch" aria-checked="${s.includeAudio}" type="button"></button>
          </div>
        </div>

        <h2 class="settings-group-title">Appearance & Profile</h2>
        <div class="settings-group">
          <div class="settings-row">
            <div class="settings-row-copy">
              <span class="settings-label">Theme</span>
              <p class="settings-desc">Follow Windows dark/light mode or lock to one theme.</p>
            </div>
            <select id="set-theme" class="select-input">
              <option value="system">Match Windows</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </div>
          <div class="settings-row">
            <div class="settings-row-copy">
              <span class="settings-label">Your display name</span>
              <p class="settings-desc">Label used for your own mic lines in transcripts (defaults to "You").</p>
            </div>
            <input id="set-my-name" class="text-input" style="width:200px" type="text" value="${esc(s.myName)}" placeholder="You" />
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
              <p class="settings-desc">Ultra-lightweight native Windows Reader (Rust + system WebView2). Zero AI models, zero recording daemons, zero background processes.</p>
            </div>
          </div>
        </div>
      </div>
    `;

    $('set-theme').value = s.theme;
    $('set-theme').onchange = async (e) => {
      const res = await api('/api/settings', { method: 'POST', body: { theme: e.target.value } });
      state.settings = res.settings;
      applyTheme(state.settings.theme);
    };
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
      const snip = (h.parts || []).map((p) => p.hit ? `<mark>${esc(p.text)}</mark>` : esc(p.text)).join('');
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

  // --- Folder Modal ---
  function openFolderModal(folder = null) {
    state.editingFolderId = folder ? folder.id : null;
    state.selectedFolderColor = folder ? (folder.color || 'default') : 'violet';
    $('folder-modal-title').textContent = folder ? 'Edit folder' : 'New folder';
    $('folder-name-input').value = folder ? folder.name : '';
    $('folder-modal-delete').hidden = !folder;
    renderColorPicker();
    $('folder-modal').hidden = false;
    $('folder-name-input').focus();
  }
  function closeFolderModal() { $('folder-modal').hidden = true; }
  function renderColorPicker() {
    const box = $('folder-color-picker');
    box.innerHTML = FOLDER_COLORS.map((c) => `
      <button class="color-swatch c-${c}${state.selectedFolderColor === c ? ' selected' : ''}" data-color="${c}" type="button" title="${c}"></button>
    `).join('');
    for (const b of box.querySelectorAll('.color-swatch')) {
      b.onclick = () => { state.selectedFolderColor = b.dataset.color; renderColorPicker(); };
    }
  }

  // --- Wire global listeners ---
  function wireEvents() {
    $('btn-sidebar-toggle').onclick = () => $('app').classList.toggle('sidebar-collapsed');
    $('btn-back').onclick = goBack;
    $('btn-forward').onclick = goForward;
    $('nav-home').onclick = () => navigate({ view: 'home' });
    $('nav-trash').onclick = () => navigate({ view: 'trash' });
    $('nav-settings').onclick = () => navigate({ view: 'settings' });
    $('btn-search-open').onclick = openSearch;
    $('btn-new-folder').onclick = () => openFolderModal(null);
    $('btn-quick-sync').onclick = () => runImport(!!(state.settings && state.settings.folderHasBackup));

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
      if (state.editingFolderId) {
        await api(`/api/folders/${encodeURIComponent(state.editingFolderId)}`, {
          method: 'PATCH',
          body: { name, color: state.selectedFolderColor },
        });
      } else {
        await api('/api/folders', { method: 'POST', body: { name, color: state.selectedFolderColor } });
      }
      closeFolderModal();
      await refreshBootstrap();
      if (state.route.view === 'folder' || state.route.view === 'note') await loadCurrentView();
    };
    $('folder-modal-delete').onclick = async () => {
      if (!state.editingFolderId) return;
      if (!confirm('Delete this folder? Meetings inside will NOT be deleted.')) return;
      const fid = state.editingFolderId;
      await api(`/api/folders/${encodeURIComponent(fid)}`, { method: 'DELETE' });
      closeFolderModal();
      await refreshBootstrap();
      if (state.route.view === 'folder' && state.route.id === fid) navigate({ view: 'home' });
      else await loadCurrentView();
    };
    $('folder-name-input').onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); $('folder-modal-save').click(); }
      if (e.key === 'Escape') { e.preventDefault(); closeFolderModal(); }
    };

    // Close folder popover on outside click
    document.addEventListener('click', () => {
      if (state.folderPopoverOpen) {
        state.folderPopoverOpen = false;
        const pop = $('folder-popover');
        if (pop) pop.hidden = true;
      }
    });

    // Global keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (state.searchOpen) closeSearch(); else openSearch();
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        $('app').classList.toggle('sidebar-collapsed');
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
      if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); goBack(); return; }
      if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); goForward(); return; }
      if (e.key === 'Escape' && !state.searchOpen && $('folder-modal').hidden && state.route.view === 'settings') {
        goBack();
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
