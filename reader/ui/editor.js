/* Yogurt Reader — Always-Editable Rich Markdown Editor + Floating Bubble Toolbar
 * Zero heavy dependencies; faithful semantic parity with Yogurt's TipTap Editor + shared/markdown.ts
 */
(() => {
  'use strict';

  function escHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ---------- Markdown -> Rich HTML ----------
  const ESCAPABLE = '\\*_[]<#-+.)';

  function findClose(text, delim, from) {
    for (let i = text.indexOf(delim, from); i !== -1; i = text.indexOf(delim, i + 1)) {
      let slashes = 0;
      for (let j = i - 1; j >= 0 && text[j] === '\\'; j--) slashes++;
      if (slashes % 2 === 0) return i;
    }
    return -1;
  }

  function renderInline(text) {
    let out = '';
    const len = text.length;
    let i = 0;
    while (i < len) {
      const ch = text[i];
      const prev = i > 0 ? text[i - 1] : ' ';
      if (ch === '\\' && i + 1 < len && ESCAPABLE.includes(text[i + 1])) {
        out += escHtml(text[i + 1]);
        i += 2;
        continue;
      }
      if (ch === '<') {
        if (text.startsWith('<mine>', i)) {
          const end = findClose(text, '</mine>', i + 6);
          if (end !== -1) {
            out += `<span data-mine="" class="mine">${renderInline(text.slice(i + 6, end))}</span>`;
            i = end + 7;
            continue;
          }
          out += `<span data-mine="" class="mine">${renderInline(text.slice(i + 6))}</span>`;
          break;
        }
        if (text.startsWith('</mine>', i)) { i += 7; continue; }
      }
      if (ch === '`') {
        const end = text.indexOf('`', i + 1);
        if (end > i + 1) {
          out += `<code>${escHtml(text.slice(i + 1, end))}</code>`;
          i = end + 1;
          continue;
        }
      }
      if ((ch === '*' && text[i + 1] === '*') || (ch === '_' && text[i + 1] === '_' && !/\w/.test(prev))) {
        const d = ch + ch;
        const end = findClose(text, d, i + 2);
        if (end > i + 2) {
          out += `<strong>${renderInline(text.slice(i + 2, end))}</strong>`;
          i = end + 2;
          continue;
        }
      }
      if ((ch === '*' && text[i + 1] !== ' ' && text[i + 1] !== '*') || (ch === '_' && !/\w/.test(prev) && text[i + 1] !== '_')) {
        const d = ch;
        let end = findClose(text, d, i + 1);
        while (d === '_' && end !== -1 && /\w/.test(text[end + 1] ?? '')) end = findClose(text, d, end + 1);
        if (end > i + 1 && text[end - 1] !== ' ') {
          out += `<em>${renderInline(text.slice(i + 1, end))}</em>`;
          i = end + 1;
          continue;
        }
      }
      if (ch === '[') {
        const m = /^\[((?:\\.|[^\]\\])+)\]\((https?:\/\/[^)\s]+)\)/.exec(text.slice(i));
        if (m) {
          out += `<a href="${escHtml(m[2])}" target="_blank" rel="noreferrer">${renderInline(m[1])}</a>`;
          i += m[0].length;
          continue;
        }
      }
      out += escHtml(ch);
      i++;
    }
    return out;
  }

  function mdToHtml(md) {
    if (!md || !md.trim()) return '<p><br></p>';
    const rawLines = String(md).replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    // Stack of open lists: [{ indent, tag, htmlItems }]
    const stack = [];

    const closeListsTo = (targetIndent) => {
      while (stack.length && stack[stack.length - 1].indent > targetIndent) {
        const popped = stack.pop();
        const listHtml = `<${popped.tag}>${popped.items.map((it) => `<li>${it.text}${it.children.join('')}</li>`).join('')}</${popped.tag}>`;
        if (stack.length) {
          const parentList = stack[stack.length - 1];
          parentList.items[parentList.items.length - 1].children.push(listHtml);
        } else {
          blocks.push(listHtml);
        }
      }
    };
    const closeAllLists = () => closeListsTo(-1);

    for (const raw of rawLines) {
      const line = raw.replace(/\s+$/, '');
      if (!line.trim()) {
        closeAllLists();
        blocks.push('<p><br></p>');
        continue;
      }
      const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (item) {
        const indent = item[1].replace(/\t/g, '  ').length;
        const tag = /\d/.test(item[2]) ? 'ol' : 'ul';
        closeListsTo(indent);
        let top = stack[stack.length - 1];
        if (top && top.indent === indent && top.tag !== tag) {
          closeListsTo(indent - 1);
          top = stack[stack.length - 1];
        }
        const rendered = renderInline(item[3]) || '<br>';
        if (top && top.indent === indent) {
          top.items.push({ text: rendered, children: [] });
        } else {
          stack.push({ indent, tag, items: [{ text: rendered, children: [] }] });
        }
        continue;
      }
      closeAllLists();
      const h = /^(#{1,3})\s+(.*)$/.exec(line.trim());
      if (h) {
        const lvl = h[1].length;
        blocks.push(`<h${lvl}>${renderInline(h[2]) || '<br>'}</h${lvl}>`);
        continue;
      }
      blocks.push(`<p>${renderInline(line)}</p>`);
    }
    closeAllLists();
    return blocks.length ? blocks.join('') : '<p><br></p>';
  }

  // ---------- Rich HTML -> Markdown ----------
  function inlineFromNode(node, marks) {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = (node.nodeValue || '').replace(/\u00a0/g, ' ');
      if (!raw) return '';
      let s = raw;
      if (marks.code) return `\`${s}\``;
      if (marks.italic) s = `*${s}*`;
      if (marks.bold) s = `**${s}**`;
      if (marks.link) s = `[${s}](${marks.link})`;
      if (marks.mine) s = `<mine>${s}</mine>`;
      return s;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const tag = node.tagName.toLowerCase();
    if (tag === 'br') return '';
    if (tag === 'ul' || tag === 'ol') return ''; // handled by list walker
    const nextMarks = { ...marks };
    if (tag === 'strong' || tag === 'b') nextMarks.bold = true;
    if (tag === 'em' || tag === 'i') nextMarks.italic = true;
    if (tag === 'code') nextMarks.code = true;
    if (tag === 'a' && node.getAttribute('href')) nextMarks.link = node.getAttribute('href');
    if (tag === 'span' && (node.hasAttribute('data-mine') || node.classList.contains('mine'))) nextMarks.mine = true;

    let out = '';
    for (const child of node.childNodes) {
      out += inlineFromNode(child, nextMarks);
    }
    return out;
  }

  function cleanAdjacentMarks(s) {
    // Merge adjacent identical marks produced by split spans (e.g. **a****b** -> **ab**)
    return s
      .replace(/\*\*\*\*/g, '')
      .replace(/<\/mine><mine>/g, '');
  }

  function walkList(listEl, indent, outLines) {
    const ordered = listEl.tagName.toLowerCase() === 'ol';
    let idx = Number(listEl.getAttribute('start') || 1) || 1;
    for (const child of listEl.children) {
      const ctag = child.tagName.toLowerCase();
      if (ctag === 'ul' || ctag === 'ol') {
        walkList(child, indent + '  ', outLines);
        continue;
      }
      if (ctag !== 'li') continue;
      const prefix = ordered ? `${idx++}. ` : '- ';
      let textBuf = '';
      const subLists = [];
      for (const n of child.childNodes) {
        if (n.nodeType === Node.ELEMENT_NODE && (n.tagName === 'UL' || n.tagName === 'OL')) {
          subLists.push(n);
        } else if (n.nodeType === Node.ELEMENT_NODE && (n.tagName === 'P' || n.tagName === 'DIV')) {
          const piece = cleanAdjacentMarks(inlineFromNode(n, {})).trimEnd();
          if (piece) textBuf += (textBuf ? ' ' : '') + piece;
        } else {
          textBuf += inlineFromNode(n, {});
        }
      }
      outLines.push(`${indent}${prefix}${cleanAdjacentMarks(textBuf).trimEnd()}`);
      const subIndent = indent + ' '.repeat(prefix.length);
      for (const sub of subLists) {
        walkList(sub, subIndent, outLines);
      }
    }
  }

  function htmlToMd(root) {
    const lines = [];
    const walkBlock = (el) => {
      for (const node of el.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) {
          const t = (node.nodeValue || '').replace(/\u00a0/g, ' ').trim();
          if (t) lines.push(t);
          continue;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        const tag = node.tagName.toLowerCase();
        if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
          const lvl = Number(tag[1]);
          const txt = cleanAdjacentMarks(inlineFromNode(node, {})).trim();
          lines.push(txt ? `${'#'.repeat(lvl)} ${txt}` : '');
        } else if (tag === 'ul' || tag === 'ol') {
          walkList(node, '', lines);
        } else if (tag === 'p' || tag === 'div' || tag === 'blockquote') {
          // If div wraps nested blocks, walk recursively
          const hasBlockChild = Array.from(node.children).some((c) => /^(P|DIV|H1|H2|H3|UL|OL)$/.test(c.tagName));
          if (hasBlockChild) {
            walkBlock(node);
          } else {
            const txt = cleanAdjacentMarks(inlineFromNode(node, {})).trimEnd();
            lines.push(txt);
          }
        } else if (tag === 'br') {
          lines.push('');
        } else {
          const txt = cleanAdjacentMarks(inlineFromNode(node, {})).trimEnd();
          if (txt) lines.push(txt);
        }
      }
    };
    walkBlock(root);
    // Strip trailing empty lines if the whole document is empty
    while (lines.length && lines[lines.length - 1] === '' && lines.every((l) => l === '')) {
      lines.pop();
    }
    return lines.join('\n');
  }

  // ---------- Selection & Block Helpers ----------
  function closestBlock(node, root) {
    let cur = node && node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    while (cur && cur !== root) {
      if (/^(P|DIV|H1|H2|H3|LI)$/.test(cur.tagName)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function replaceTag(el, newTag) {
    const next = document.createElement(newTag);
    while (el.firstChild) next.appendChild(el.firstChild);
    if (!next.childNodes.length) next.appendChild(document.createElement('br'));
    el.parentNode.replaceChild(next, el);
    return next;
  }

  function setCaretStart(el) {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function setCaretEnd(el) {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function isAtStartOf(block) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    const probe = document.createRange();
    probe.selectNodeContents(block);
    probe.setEnd(range.startContainer, range.startOffset);
    return probe.toString().length === 0;
  }

  function ensureNonEmpty(root) {
    if (!root.firstChild) {
      root.innerHTML = '<p><br></p>';
    }
    const text = (root.textContent || '').trim();
    const hasList = !!root.querySelector('ul, ol, h1, h2, h3');
    root.dataset.empty = (!text && !hasList) ? 'true' : 'false';
  }

  // ---------- Floating Formatting Bubble Toolbar ----------
  let activeEditor = null;
  let toolbarDismissedKey = null;
  let toolbarEl = null;
  let toolbarRaf = 0;

  function scheduleToolbarUpdate() {
    if (!toolbarEl || !activeEditor) return;
    if (toolbarRaf) return;
    toolbarRaf = requestAnimationFrame(() => {
      toolbarRaf = 0;
      updateToolbar();
    });
  }

  function initToolbar() {
    toolbarEl = document.getElementById('editor-toolbar');
    if (!toolbarEl || toolbarEl.dataset.wired) return;
    toolbarEl.dataset.wired = '1';
    const { iconSvg } = window.YogurtIcons;
    const buttons = [
      { id: 'bold', label: 'Bold (Ctrl+B)', icon: 'bold' },
      { id: 'italic', label: 'Italic (Ctrl+I)', icon: 'italic' },
      { id: 'heading', label: 'Heading', icon: 'heading' },
      { id: 'ul', label: 'Bulleted list', icon: 'list' },
      { id: 'ol', label: 'Numbered list', icon: 'listOrdered' },
    ];
    toolbarEl.innerHTML = buttons
      .map((b) => `<button type="button" data-fmt="${b.id}" title="${b.label}" aria-label="${b.label}" aria-pressed="false">${iconSvg(b.icon, 15)}</button>`)
      .join('');

    // Prevent mousedown from stealing focus/selection from the editor
    toolbarEl.addEventListener('mousedown', (e) => {
      e.preventDefault();
    });
    toolbarEl.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-fmt]');
      if (!btn || !activeEditor) return;
      applyFormat(activeEditor, btn.dataset.fmt);
      updateToolbar();
    });

    document.addEventListener('selectionchange', () => {
      if (activeEditor) scheduleToolbarUpdate();
    });
    window.addEventListener('scroll', () => {
      // Only reposition on scroll when toolbar is actually visible — zero CPU cost while scrolling transcripts/lists
      if (activeEditor && toolbarEl && !toolbarEl.hidden) scheduleToolbarUpdate();
    }, { capture: true, passive: true });
    window.addEventListener('resize', () => {
      if (activeEditor && toolbarEl && !toolbarEl.hidden) scheduleToolbarUpdate();
    }, { passive: true });
  }

  function applyFormat(editorInst, fmt) {
    const root = editorInst.el;
    root.focus({ preventScroll: true });
    if (fmt === 'bold') {
      document.execCommand('bold', false);
    } else if (fmt === 'italic') {
      document.execCommand('italic', false);
    } else if (fmt === 'heading') {
      const sel = window.getSelection();
      const blk = sel && sel.rangeCount ? closestBlock(sel.anchorNode, root) : null;
      if (blk && blk.tagName === 'H2') {
        const p = replaceTag(blk, 'p');
        setCaretEnd(p);
      } else if (blk && (blk.tagName === 'P' || blk.tagName === 'DIV' || blk.tagName === 'H1' || blk.tagName === 'H3')) {
        const h2 = replaceTag(blk, 'h2');
        setCaretEnd(h2);
      } else {
        document.execCommand('formatBlock', false, '<h2>');
      }
    } else if (fmt === 'ul') {
      document.execCommand('insertUnorderedList', false);
    } else if (fmt === 'ol') {
      document.execCommand('insertOrderedList', false);
    }
    editorInst.emitChange();
  }

  function hideToolbar() {
    if (toolbarEl) toolbarEl.hidden = true;
  }

  function updateToolbar() {
    if (!toolbarEl) return;
    if (!activeEditor || !activeEditor.el.isConnected) {
      hideToolbar();
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      toolbarDismissedKey = null;
      hideToolbar();
      return;
    }
    const range = sel.getRangeAt(0);
    if (!activeEditor.el.contains(range.commonAncestorContainer)) {
      hideToolbar();
      return;
    }
    const txt = sel.toString().trim();
    if (!txt) {
      hideToolbar();
      return;
    }
    const selKey = `${range.startOffset}:${range.endOffset}:${txt.length}`;
    if (toolbarDismissedKey === selKey) {
      hideToolbar();
      return;
    }
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      hideToolbar();
      return;
    }

    // Update active pressed states
    const blk = closestBlock(sel.anchorNode, activeEditor.el);
    const states = {
      bold: document.queryCommandState('bold'),
      italic: document.queryCommandState('italic'),
      heading: !!(blk && blk.tagName === 'H2'),
      ul: document.queryCommandState('insertUnorderedList'),
      ol: document.queryCommandState('insertOrderedList'),
    };
    for (const btn of toolbarEl.querySelectorAll('button[data-fmt]')) {
      btn.setAttribute('aria-pressed', states[btn.dataset.fmt] ? 'true' : 'false');
    }

    toolbarEl.hidden = false;
    const tbRect = toolbarEl.getBoundingClientRect();
    const pad = 10;
    let left = rect.left + rect.width / 2 - tbRect.width / 2;
    left = Math.max(pad, Math.min(window.innerWidth - tbRect.width - pad, left));
    let top = rect.top - tbRect.height - 8;
    if (top < pad) top = rect.bottom + 8;
    toolbarEl.style.left = `${Math.round(left)}px`;
    toolbarEl.style.top = `${Math.round(top)}px`;
  }

  // ---------- Create Always-Editable Rich Editor Instance ----------
  function createRichEditor(container, opts) {
    initToolbar();
    const el = document.createElement('div');
    el.className = `note-prose${opts.enhanced ? ' enhanced' : ''}${opts.compact ? ' compact' : ''}`;
    el.contentEditable = 'true';
    el.spellcheck = true;
    el.setAttribute('role', 'textbox');
    el.setAttribute('aria-multiline', 'true');
    el.setAttribute('aria-label', opts.label || 'Notes');
    el.dataset.placeholder = opts.placeholder || '';

    let lastMd = opts.markdown || '';
    let emitTimer = null;
    el.innerHTML = mdToHtml(lastMd);
    ensureNonEmpty(el);

    const inst = {
      el,
      getMarkdown() {
        return htmlToMd(el);
      },
      setMarkdown(md) {
        const next = md || '';
        if (next === lastMd) return;
        clearTimeout(emitTimer);
        emitTimer = null;
        lastMd = next;
        el.innerHTML = mdToHtml(next);
        ensureNonEmpty(el);
      },
      emitChange() {
        clearTimeout(emitTimer);
        emitTimer = null;
        ensureNonEmpty(el);
        const md = htmlToMd(el);
        if (md === lastMd) return;
        lastMd = md;
        if (opts.onChange) opts.onChange(md);
      },
      scheduleChange() {
        ensureNonEmpty(el);
        clearTimeout(emitTimer);
        emitTimer = setTimeout(() => {
          emitTimer = null;
          inst.emitChange();
        }, 180);
      },
      destroy() {
        clearTimeout(emitTimer);
        emitTimer = null;
        if (activeEditor === inst) {
          activeEditor = null;
          hideToolbar();
        }
        el.remove();
      },
    };

    // Live Markdown input shortcuts on Space: # / ## / ### / - / * / 1.
    function tryMarkdownShortcut() {
      const sel = window.getSelection();
      if (!sel || !sel.isCollapsed || !sel.rangeCount) return false;
      const blk = closestBlock(sel.anchorNode, el);
      if (!blk || (blk.tagName !== 'P' && blk.tagName !== 'DIV')) return false;
      const raw = (blk.textContent || '').replace(/\u00a0/g, ' ');
      const h = /^(#{1,3})$/.exec(raw);
      if (h) {
        blk.textContent = '';
        const hEl = replaceTag(blk, `h${h[1].length}`);
        setCaretStart(hEl);
        inst.emitChange();
        return true;
      }
      if (raw === '-' || raw === '*') {
        blk.textContent = '';
        const ul = document.createElement('ul');
        const li = document.createElement('li');
        li.appendChild(document.createElement('br'));
        ul.appendChild(li);
        blk.parentNode.replaceChild(ul, blk);
        setCaretStart(li);
        inst.emitChange();
        return true;
      }
      if (/^1[.)]$/.test(raw)) {
        blk.textContent = '';
        const ol = document.createElement('ol');
        const li = document.createElement('li');
        li.appendChild(document.createElement('br'));
        ol.appendChild(li);
        blk.parentNode.replaceChild(ol, blk);
        setCaretStart(li);
        inst.emitChange();
        return true;
      }
      return false;
    }

    el.addEventListener('focus', () => {
      activeEditor = inst;
      updateToolbar();
    });
    el.addEventListener('blur', () => {
      setTimeout(() => {
        if (activeEditor === inst && !el.contains(document.activeElement)) {
          hideToolbar();
        }
      }, 60);
      inst.emitChange();
      if (opts.onBlur) opts.onBlur();
    });
    el.addEventListener('input', () => {
      inst.scheduleChange();
    });
    el.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === 'Escape' && toolbarEl && !toolbarEl.hidden) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount) {
          const r = sel.getRangeAt(0);
          toolbarDismissedKey = `${r.startOffset}:${r.endOffset}:${sel.toString().trim().length}`;
        }
        hideToolbar();
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (mod && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        document.execCommand('bold', false);
        inst.emitChange();
        updateToolbar();
        return;
      }
      if (mod && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        document.execCommand('italic', false);
        inst.emitChange();
        updateToolbar();
        return;
      }
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        inst.emitChange();
        if (opts.onFlush) opts.onFlush(true);
        return;
      }
      if (e.key === ' ' && !mod && !e.altKey) {
        if (tryMarkdownShortcut()) {
          e.preventDefault();
          return;
        }
      }
      if (e.key === 'Tab') {
        const sel = window.getSelection();
        const blk = sel && sel.rangeCount ? closestBlock(sel.anchorNode, el) : null;
        if (blk && blk.tagName === 'LI') {
          e.preventDefault();
          document.execCommand(e.shiftKey ? 'outdent' : 'indent', false);
          inst.emitChange();
          return;
        }
      }
      if (e.key === 'Backspace') {
        const sel = window.getSelection();
        const blk = sel && sel.rangeCount ? closestBlock(sel.anchorNode, el) : null;
        if (blk && /^H[1-3]$/.test(blk.tagName) && isAtStartOf(blk)) {
          e.preventDefault();
          const p = replaceTag(blk, 'p');
          setCaretStart(p);
          inst.emitChange();
          return;
        }
      }
    });

    // Clean paste: parse Markdown text cleanly without inheriting foreign fonts/backgrounds
    el.addEventListener('paste', (e) => {
      e.preventDefault();
      const plain = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
      if (!plain) return;
      document.execCommand('insertText', false, plain);
      inst.emitChange();
    });

    // Click links with Ctrl+Click to open externally without breaking inline editing
    el.addEventListener('click', (e) => {
      const a = e.target.closest('a[href]');
      if (a && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        window.open(a.href, '_blank', 'noreferrer');
      }
    });

    container.innerHTML = '';
    container.appendChild(el);
    return inst;
  }

  window.YogurtEditor = {
    mdToHtml,
    htmlToMd,
    createRichEditor,
    hideToolbar,
  };
})();
