/* Yogurt Reader — Locked Glug Brand Mark & Hugeicons-style rounded SVG icons */
(() => {
  'use strict';

  const GLUG_MARK = 'M61 170 C67 151 69 139 81 135 C93 130 103 138 106 149 C110 161 108 181 110 197 C111 208 116 215 122 212 C132 208 136 194 136 178 C136 150 133 126 135 101 C137 73 148 55 167 51 C184 47 199 56 205 71 C212 89 207 115 206 140 C204 162 205 180 215 188 C227 197 235 181 237 158 C240 130 235 102 237 73 C238 48 241 25 255 11 C271 -5 295 -3 311 14 C325 29 319 55 314 79 C308 105 302 126 303 151 C304 173 309 187 322 190 C340 194 350 177 358 151 C365 129 371 115 387 113 C403 110 415 124 415 142 C415 181 397 211 373 228 C354 242 329 246 307 235 C291 229 284 215 278 206 C273 199 268 200 264 205 C254 218 255 241 249 268 C244 297 229 324 205 325 C190 326 177 316 172 300 C166 282 170 254 169 231 C169 215 165 208 160 208 C150 208 144 224 135 240 C126 258 119 270 106 274 C92 280 73 272 64 260 C47 238 50 199 61 170 Z';
  const GLUG_FIT = 'translate(-7.91745179063361 9.81221083550003) scale(0.248412534435262)';

  const PATHS = {
    // Workspace & Navigation
    sidebarToggle: '<rect width="18" height="18" x="3" y="3" rx="2.5"/><path d="M9 3v18"/>',
    chevronLeft: '<path d="M15 18C15 18 9 13.58 9 12c0-1.58 6-6 6-6"/>',
    chevronRight: '<path d="M9 18s6-4.42 6-6c0-1.58-6-6-6-6"/>',
    chevronDown: '<path d="M18 9s-4.42 6-6 6c-1.58 0-6-6-6-6"/>',
    chevronUp: '<path d="M18 15s-4.42-6-6-6c-1.58 0-6 6-6 6"/>',
    search: '<circle cx="11" cy="11" r="7.5"/><path d="m20 20-3.8-3.8"/>',
    meetings: '<path d="M15 2.5H7.5A3 3 0 0 0 4.5 5.5v13a3 3 0 0 0 3 3h9a3 3 0 0 0 3-3V8.5L15 2.5Z"/><path d="M14.5 2.5v6h5"/><path d="M8.5 13h7"/><path d="M8.5 17h4.5"/>',
    trash: '<path d="M3.5 6h17"/><path d="M18.5 6v12.5A2.5 2.5 0 0 1 16 21H8a2.5 2.5 0 0 1-2.5-2.5V6"/><path d="M8.5 6V4.5A1.5 1.5 0 0 1 10 3h4a1.5 1.5 0 0 1 1.5 1.5V6"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1Z"/>',
    sync: '<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>',
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    folderPlus: '<path d="M12 10v6"/><path d="M9 13h6"/><path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3.5l2 2H18a2.5 2.5 0 0 1 2.5 2.5v8A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5v-10Z"/>',
    ellipsis: '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
    pencil: '<path d="M14.5 5.5 18.5 9.5"/><path d="M5 19l4.2-.9 9.4-9.4a2 2 0 0 0 0-2.8l-1.5-1.5a2 2 0 0 0-2.8 0L4.9 13.8 4 18a.8.8 0 0 0 1 1Z"/>',
    check: '<path d="M5 13.26 8.2 16.5a1.2 1.2 0 0 0 1.7 0L19 7"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2.5"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2.2"/><path d="M6 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1"/>',
    fileDown: '<path d="M14 2.5H7.5A2.5 2.5 0 0 0 5 5v14a2.5 2.5 0 0 0 2.5 2.5h9A2.5 2.5 0 0 0 19 19V7.5L14 2.5Z"/><path d="M14 2.5v5h5"/><path d="M12 11v6"/><path d="m9.5 14.5 2.5 2.5 2.5-2.5"/>',
    share: '<path d="M12 3v11"/><path d="m8 7 4-4 4 4"/><path d="M5 14v4a3 3 0 0 0 3 3h8a3 3 0 0 0 3-3v-4"/>',
    rotateCcw: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
    arrowUp: '<path d="M12 19V5"/><path d="m6 11 6-6 6 6"/>',
    arrowDown: '<path d="M12 5v14"/><path d="m18 13-6 6-6-6"/>',
    listChecks: '<path d="m4 7 2 2 4-4"/><path d="m4 17 2 2 4-4"/><path d="M13 7h7"/><path d="M13 17h7"/>',
    // Rich Editor Toolbar
    bold: '<path d="M13 4H8a2 2 0 0 0-2 2v6h7a4 4 0 0 0 0-8Z"/><path d="M14 12H6v6a2 2 0 0 0 2 2h6a4 4 0 0 0 0-8Z"/>',
    italic: '<path d="M19 4h-9"/><path d="M14 20H5"/><path d="M15 4 9 20"/>',
    heading: '<path d="M6 4v16"/><path d="M18 4v16"/><path d="M6 12h12"/>',
    list: '<path d="M9 6h11"/><path d="M9 12h11"/><path d="M9 18h11"/><circle cx="4.5" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="18" r="1.2" fill="currentColor" stroke="none"/>',
    listOrdered: '<path d="M10 6h10"/><path d="M10 12h10"/><path d="M10 18h10"/><path d="M4 6h1v4"/><path d="M4 10h2"/><path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/>',
    // Draggable / Split Notes Panel
    popout: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M12 4v16"/><path d="M15 9h3"/><path d="M15 13h3"/>',
    dockRight: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M14 4v16"/>',
    floatPanel: '<rect x="3" y="5" width="14" height="12" rx="2.2"/><rect x="9" y="9" width="12" height="10" rx="2" fill="var(--float)"/>',
    grip: '<circle cx="9" cy="7" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="7" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="17" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="17" r="1.2" fill="currentColor" stroke="none"/>',
    // Audio & Transcript
    play: '<polygon points="7 5 19 12 7 19 7 5" fill="currentColor" stroke="none"/>',
    pause: '<rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/>',
    audioLines: '<path d="M12 3v18"/><path d="M8 7v10"/><path d="M4 11v2"/><path d="M16 7v10"/><path d="M20 11v2"/>',
    // All 24 Original Yogurt Folder Icons
    folder: '<path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3.5l2 2H18a2.5 2.5 0 0 1 2.5 2.5v8A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5v-10Z"/>',
    star: '<path d="m12 3.5 2.7 5.5 6.1.9-4.4 4.3 1 6-5.4-2.9-5.4 2.9 1-6-4.4-4.3 6.1-.9L12 3.5Z"/>',
    heart: '<path d="M19.5 13.5 12 20.5l-7.5-7a4.95 4.95 0 0 1 7.5-6.4 4.95 4.95 0 0 1 7.5 6.4Z"/>',
    flag: '<path d="M5 21V4"/><path d="M5 5h12l-2 4.5 2 4.5H5"/>',
    bookmark: '<path d="M5.5 5.5A2.5 2.5 0 0 1 8 3h8a2.5 2.5 0 0 1 2.5 2.5V21L12 17l-6.5 4V5.5Z"/>',
    briefcase: '<rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M8.5 7V5.5A1.5 1.5 0 0 1 10 4h4a1.5 1.5 0 0 1 1.5 1.5V7"/><path d="M3 12.5h18"/>',
    users: '<circle cx="9" cy="8.5" r="3"/><path d="M3.5 19.5a5.5 5.5 0 0 1 11 0"/><circle cx="16.5" cy="9.5" r="2.3"/><path d="M16 14.5a4.5 4.5 0 0 1 4.5 5"/>',
    handshake: '<path d="m11 17 2 2a1.4 1.4 0 0 0 2-2l-3-3"/><path d="m14 14 2.5 2.5a1.4 1.4 0 0 0 2-2L14 10l-2 2-3-3-4 4 5 5"/><path d="m4 11 4-4 3 1 3-1 6 5"/>',
    message: '<path d="M20 11.5c0 4.4-3.6 8-8 8-1.4 0-2.7-.3-3.9-1L4 20l1.2-3.7A7.9 7.9 0 0 1 4 11.5c0-4.4 3.6-8 8-8s8 3.6 8 8Z"/><path d="M8.5 10.5h7"/><path d="M8.5 14h4.5"/>',
    video: '<rect x="3" y="6.5" width="13" height="11" rx="2.5"/><path d="m16 10.5 5-3v9l-5-3"/>',
    calendar: '<rect x="3" y="4.5" width="18" height="16.5" rx="2.5"/><path d="M16 2.5v4"/><path d="M8 2.5v4"/><path d="M3 10h18"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/>',
    lightbulb: '<path d="M9 18h6"/><path d="M10 21h4"/><path d="M12 3a6.5 6.5 0 0 0-4 11.6c.7.6 1 1.4 1 2.4h6c0-1 .3-1.8 1-2.4A6.5 6.5 0 0 0 12 3Z"/>',
    rocket: '<path d="M12 3c4 2.5 6 7 6 11l-4 2-2-2-2 2-4-2c0-4 2-8.5 6-11Z"/><circle cx="12" cy="10" r="1.5"/><path d="M9.5 18.5 8 21"/><path d="M14.5 18.5 16 21"/>',
    code: '<path d="m8 8-4 4 4 4"/><path d="m16 8 4 4-4 4"/><path d="m14 5-4 14"/>',
    palette: '<path d="M12 3a9 9 0 1 0 0 18h1.5a2.5 2.5 0 0 0 0-5H13a2 2 0 0 1-2-2 2 2 0 0 1 2-2h4a4 4 0 0 0 4-4 5 5 0 0 0-9-5Z"/><circle cx="7.5" cy="10.5" r="1" fill="currentColor" stroke="none"/><circle cx="10.5" cy="7.5" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="7.5" r="1" fill="currentColor" stroke="none"/>',
    megaphone: '<path d="m3 11 15-6v14L3 13v-2Z"/><path d="M7 14v4.5A1.5 1.5 0 0 0 8.5 20h1a1.5 1.5 0 0 0 1.5-1.5V15.5"/>',
    graduation: '<path d="m2 10 10-5 10 5-10 5-10-5Z"/><path d="M6 12v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5"/><path d="M22 10v6"/>',
    book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H12v17H6.5A2.5 2.5 0 0 1 4 17.5v-12Z"/><path d="M20 5.5A2.5 2.5 0 0 0 17.5 3H12v17h5.5A2.5 2.5 0 0 0 20 17.5v-12Z"/>',
    flask: '<path d="M9 3h6"/><path d="M10 3v5.5L5.2 17.2A2.5 2.5 0 0 0 7.4 21h9.2a2.5 2.5 0 0 0 2.2-3.8L14 8.5V3"/><path d="M7.5 15h9"/>',
    coffee: '<path d="M4 9h12v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9Z"/><path d="M16 10h2a2.5 2.5 0 0 1 0 5h-2"/><path d="M7 5v1.5"/><path d="M11 4v2.5"/>',
    house: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5v-9"/><path d="M10 20.5v-5.5h4v5.5"/>',
    plane: '<path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5 5.4 3.4-2.5 2.5-2.8-.6-1 1 2.2 2.2 2.2 2.2 1-1-.6-2.8 2.5-2.5 3.4 5.4.5-.3c.4-.2.6-.6.5-1.1Z"/>',
  };

  const FOLDER_ICON_LIST = [
    ['folder', 'Folder'], ['star', 'Star'], ['heart', 'Heart'], ['flag', 'Flag'],
    ['bookmark', 'Bookmark'], ['briefcase', 'Briefcase'], ['users', 'People'], ['handshake', 'Handshake'],
    ['message', 'Conversation'], ['video', 'Video'], ['calendar', 'Calendar'], ['clock', 'Clock'],
    ['target', 'Target'], ['lightbulb', 'Idea'], ['rocket', 'Rocket'], ['code', 'Code'],
    ['palette', 'Palette'], ['megaphone', 'Megaphone'], ['graduation', 'Graduation cap'], ['book', 'Book'],
    ['flask', 'Flask'], ['coffee', 'Coffee'], ['house', 'House'], ['plane', 'Plane'],
  ];

  const FOLDER_COLOR_LIST = [
    ['default', 'Default'], ['violet', 'Purple'], ['blue', 'Blue'], ['teal', 'Teal'],
    ['green', 'Green'], ['amber', 'Amber'], ['orange', 'Orange'], ['rose', 'Pink'],
  ];

  function iconSvg(name, size = 16, cls = '') {
    const body = PATHS[name] || PATHS.folder;
    const classAttr = cls ? ` class="${cls}"` : '';
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${classAttr}>${body}</svg>`;
  }

  function folderGlyphHtml(folder, size = 15) {
    const color = (folder && folder.color) || 'default';
    const icon = (folder && folder.icon) || 'folder';
    return `<span class="folder-glyph" data-folder-color="${color}" aria-hidden="true">${iconSvg(icon, size)}</span>`;
  }

  function logoSvg(size = 20) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 100 100" class="brand-logo" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" transform="${GLUG_FIT}" d="${GLUG_MARK}"/></svg>`;
  }

  window.YogurtIcons = {
    iconSvg,
    folderGlyphHtml,
    logoSvg,
    FOLDER_ICON_LIST,
    FOLDER_COLOR_LIST,
  };
})();
