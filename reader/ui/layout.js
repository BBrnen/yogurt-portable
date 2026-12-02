/* Yogurt Reader — Unified 3-panel layout & Windows-11 snap-zone math (pure, DOM-free) */
(() => {
  'use strict';

  const PANEL_IDS = ['transcript', 'mine', 'summary'];
  const PANEL_TITLES = { transcript: 'Transcript', mine: 'My notes', summary: 'Summary' };
  const MIN_W = 280;
  const MIN_H = 220;

  const isValidId = (id) => PANEL_IDS.includes(id);

  // Keep floating z-indices bounded to 66..68 so popovers/toolbars (85+) always stay above
  function compactFloatingZ(floating) {
    const entries = Object.entries(floating).sort((a, b) => (a[1].z || 66) - (b[1].z || 66));
    const out = {};
    entries.forEach(([id, rect], idx) => { out[id] = { ...rect, z: 66 + idx }; });
    return out;
  }

  function nextZ(layout) {
    let max = 65;
    for (const r of Object.values(layout.floating || {})) {
      if (r && Number.isFinite(r.z) && r.z > max) max = r.z;
    }
    return max + 1;
  }

  function companionOrder(excluded) {
    return excluded === 'transcript' ? ['summary', 'mine'] : ['transcript', 'summary', 'mine'];
  }

  function sanitizeRect(r, zDefault = 66) {
    return {
      x: Number.isFinite(r?.x) ? Math.round(r.x) : null,
      y: Number.isFinite(r?.y) ? Math.round(r.y) : null,
      w: Number.isFinite(r?.w) ? Math.max(MIN_W, Math.min(900, Math.round(r.w))) : 400,
      h: Number.isFinite(r?.h) ? Math.max(MIN_H, Math.min(900, Math.round(r.h))) : 480,
      z: Number.isFinite(r?.z) ? r.z : zDefault,
    };
  }

  function normalizeLayout(raw, fallback = 'summary') {
    const safeFallback = isValidId(fallback) ? fallback : 'summary';
    const docked = [];
    const seen = new Set();
    for (const id of Array.isArray(raw?.docked) ? raw.docked : []) {
      if (isValidId(id) && !seen.has(id)) {
        seen.add(id);
        docked.push(id);
      }
    }

    const floating = {};
    let zSeed = 66;
    if (raw?.floating && typeof raw.floating === 'object') {
      for (const id of PANEL_IDS) {
        if (!seen.has(id) && raw.floating[id]) {
          floating[id] = sanitizeRect(raw.floating[id], zSeed++);
          seen.add(id);
        }
      }
    }

    if (!docked.length) {
      const candidate = [safeFallback, ...PANEL_IDS].find((id) => !floating[id]);
      if (candidate) {
        docked.push(candidate);
      } else {
        // Every panel was floating: pull the lowest-z one into docked so workspace is never blank
        const oldest = Object.keys(floating).sort((a, b) => floating[a].z - floating[b].z)[0] || safeFallback;
        delete floating[oldest];
        docked.push(oldest);
      }
    }

    let weights = Array.isArray(raw?.weights) && raw.weights.length === docked.length
      ? raw.weights.map((w) => (Number.isFinite(w) && w > 0.05 ? w : 1))
      : docked.map(() => 1);
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    weights = weights.map((w) => +(w / total * docked.length).toFixed(4));

    const compactFloat = compactFloatingZ(floating);
    const open = (id) => docked.includes(id) || Boolean(compactFloat[id]);
    const focused = isValidId(raw?.focused) && open(raw.focused) ? raw.focused : docked[0];
    return { docked, weights, floating: compactFloat, focused };
  }

  function isPanelOpen(layout, id) {
    return layout.docked.includes(id) || Boolean(layout.floating[id]);
  }

  function clickTab(layout, id) {
    if (!isValidId(id)) return layout;
    if (layout.docked.includes(id)) return { ...layout, focused: id };
    if (layout.floating[id]) {
      return normalizeLayout({
        ...layout,
        floating: { ...layout.floating, [id]: { ...layout.floating[id], z: nextZ(layout) } },
        focused: id,
      });
    }
    const docked = layout.docked.slice();
    const focusedIdx = docked.indexOf(layout.focused);
    const slot = focusedIdx >= 0 ? focusedIdx : docked.length - 1;
    docked[slot] = id;
    return normalizeLayout({ ...layout, docked, focused: id });
  }

  function focusPanel(layout, id) {
    if (!isPanelOpen(layout, id)) return layout;
    if (layout.floating[id]) {
      return normalizeLayout({
        ...layout,
        floating: { ...layout.floating, [id]: { ...layout.floating[id], z: nextZ(layout) } },
        focused: id,
      });
    }
    return { ...layout, focused: id };
  }

  function dockPanel(layout, id, insertIndex) {
    if (!isValidId(id)) return layout;
    const prevCount = layout.docked.length;
    const docked = layout.docked.filter((p) => p !== id);
    const floating = { ...layout.floating };
    delete floating[id];
    const idx = Math.max(0, Math.min(docked.length, insertIndex ?? docked.length));
    docked.splice(idx, 0, id);
    const weights = docked.length === prevCount ? layout.weights.slice() : docked.map(() => 1);
    return normalizeLayout({ docked, weights, floating, focused: id });
  }

  function floatPanel(layout, id, rect) {
    if (!isValidId(id)) return layout;
    const prevCount = layout.docked.length;
    const docked = layout.docked.filter((p) => p !== id);
    const floating = { ...layout.floating };
    if (!docked.length) {
      const closed = companionOrder(id).find((p) => p !== id && !floating[p]);
      if (closed) {
        docked.push(closed);
      } else {
        const oldest = Object.keys(floating).filter((p) => p !== id).sort((a, b) => floating[a].z - floating[b].z)[0];
        if (oldest) { delete floating[oldest]; docked.push(oldest); }
      }
    }
    floating[id] = sanitizeRect({ ...(layout.floating[id] || {}), ...(rect || {}), z: nextZ(layout) });
    const weights = docked.length === prevCount ? layout.weights.slice() : docked.map(() => 1);
    return normalizeLayout({ docked, weights, floating, focused: id });
  }

  function closePanel(layout, id) {
    if (!isValidId(id)) return layout;
    if (layout.floating[id]) {
      const floating = { ...layout.floating };
      delete floating[id];
      const focused = layout.focused === id ? layout.docked[0] : layout.focused;
      return normalizeLayout({ ...layout, floating, focused });
    }
    const idx = layout.docked.indexOf(id);
    if (idx < 0 || layout.docked.length <= 1) return layout;
    const docked = layout.docked.filter((p) => p !== id);
    const weights = layout.weights.filter((_, i) => i !== idx);
    const focused = layout.focused === id ? docked[0] : layout.focused;
    return normalizeLayout({ ...layout, docked, weights, focused });
  }

  function clampFloatingRect(rect, vw, vh, cascadeIdx = 0) {
    const w = Math.max(MIN_W, Math.min(Math.max(MIN_W, vw - 24), rect?.w || 400));
    const h = Math.max(MIN_H, Math.min(Math.max(MIN_H, vh - 68), rect?.h || 480));
    let x = rect?.x;
    let y = rect?.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      x = Math.max(24, vw - w - 36 - cascadeIdx * 28);
      y = Math.max(68, Math.min(160 + cascadeIdx * 28, vh - h - 52));
    }
    return {
      x: Math.round(Math.max(12, Math.min(Math.max(12, vw - w - 12), x))),
      y: Math.round(Math.max(52, Math.min(Math.max(52, vh - h - 12), y))),
      w: Math.round(w),
      h: Math.round(h),
    };
  }

  // Windows-11 style snap zones: Left / Middle (for 3-way split) / Right / Return to tab bar.
  // Returns null when pointer is in open middle space (drop floats the panel there).
  function computeSnapTarget(x, y, wsRect, tabsRect, docked, draggedId, fromFloating = false) {
    const others = (docked || []).filter((id) => id !== draggedId);
    if (
      tabsRect && others.length >= 1
      && y >= tabsRect.top - 14 && y <= tabsRect.bottom + 14
      && x >= tabsRect.left - 12 && x <= tabsRect.right + 12
    ) {
      return {
        kind: 'tab',
        label: 'Return to tab bar',
        preview: { left: tabsRect.left, top: tabsRect.top, width: tabsRect.width, height: tabsRect.height },
      };
    }

    if (!wsRect || wsRect.width < 120 || wsRect.height < 120 || others.length === 0) return null;
    if (x < wsRect.left - 16 || x > wsRect.right + 16 || y < wsRect.top - 10 || y > wsRect.bottom + 16) return null;

    const rx = (x - wsRect.left) / wsRect.width;
    const ry = (y - wsRect.top) / wsRect.height;
    const edge = fromFloating ? 0.14 : 0.28;
    const count = others.length + 1;
    const colW = wsRect.width / count;
    const pad = 8;

    if (rx < edge) {
      return {
        kind: 'dock', index: 0, count,
        label: `Snap left · ${count} panels`,
        preview: { left: wsRect.left + pad, top: wsRect.top + pad, width: colW - pad * 1.5, height: wsRect.height - pad * 2 },
      };
    }
    if (rx > 1 - edge) {
      return {
        kind: 'dock', index: others.length, count,
        label: `Snap right · ${count} panels`,
        preview: { left: wsRect.left + colW * others.length + pad * 0.5, top: wsRect.top + pad, width: colW - pad * 1.5, height: wsRect.height - pad * 2 },
      };
    }
    // 3rd panel dropped near top-center between 2 docked columns snaps into the middle slot
    if (others.length === 2 && rx >= 0.34 && rx <= 0.66 && ry < (fromFloating ? 0.18 : 0.38)) {
      return {
        kind: 'dock', index: 1, count: 3,
        label: 'Snap center · 3 panels',
        preview: { left: wsRect.left + colW + pad * 0.5, top: wsRect.top + pad, width: colW - pad, height: wsRect.height - pad * 2 },
      };
    }
    return null;
  }

  const api = {
    PANEL_IDS,
    PANEL_TITLES,
    normalizeLayout,
    isPanelOpen,
    clickTab,
    focusPanel,
    dockPanel,
    floatPanel,
    closePanel,
    clampFloatingRect,
    computeSnapTarget,
  };

  if (typeof window !== 'undefined') window.YogurtLayout = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
