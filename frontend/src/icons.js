const shapes = {
  code: '<path d="M8 4H6a2 2 0 0 0-2 2v3l-2 3 2 3v3a2 2 0 0 0 2 2h2m8-16h2a2 2 0 0 1 2 2v3l2 3-2 3v3a2 2 0 0 1-2 2h-2"/>',
  settings: '<path d="M10 4h4l.7 2.2 2 .9 2.1-.8 2 3.4-1.4 1.8v2l1.4 1.8-2 3.4-2.1-.8-2 .9-.7 2.2h-4l-.7-2.2-2-.9-2.1.8-2-3.4 1.4-1.8v-2L3.2 9.7l2-3.4 2.1.8 2-.9z"/><circle cx="12" cy="12" r="3"/>',
  sidebar: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M9 5v14"/>',
  tree: '<path d="M4 5h5m-5 0v12a2 2 0 0 0 2 2h3m-5-7h5m4-7h7m-7 7h7m-7 7h7"/>',
  diff: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="19" r="2"/><path d="M6 7v10m7-12h2a3 3 0 0 1 3 3v9m-7-14 2 2-2 2"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 5 5"/>',
  convert: '<path d="M4 8h16m-4-4 4 4-4 4m4 4H4m4-4-4 4 4 4"/>',
  chart: '<path d="M4 4v16h16M8 15h6m-6-4h10M8 7h4"/>',
  history: '<path d="M3 12a9 9 0 1 1 2.6 6.4M3 5v7h7m2-5v5l3 2"/>',
  sparkle: '<path d="M12 2c0 6-4 10-10 10 6 0 10 4 10 10 0-6 4-10 10-10-6 0-10-4-10-10Z"/>',
  compress: '<path d="M9 3v6H3m12-6v6h6m0 6h-6v6m-6 0v-6H3"/>',
  'check-circle': '<circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16 9"/>',
  layout: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12 5v14"/>',
  stacked: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 12h18"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v5h4"/>',
  output: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 8 4 4-4 4m6 0h4"/>',
  upload: '<path d="M12 16V4m-4 4 4-4 4 4M5 13v6h14v-6"/>',
  download: '<path d="M12 4v12m-4-4 4 4 4-4M5 14v6h14v-6"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>',
  expand: '<path d="M8 4H4v4m12-4h4v4m0 8v4h-4m-12-4v4h4"/>',
  shrink: '<path d="M4 8h4V4m12 4h-4V4m0 16v-4h4m-12 4v-4H4"/>',
  shield: '<path d="M12 3 5 6v5c0 4 2.5 8 7 10 4.5-2 7-6 7-10V6z"/><path d="m9 12 2 2 4-4"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};

export function setIcon(element, name) {
  const shape = shapes[name];
  if (!shape) return;
  // The icon paths are static application assets.
  element.innerHTML = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${shape}</svg>`;
}

export function initIcons() {
  document.querySelectorAll('[data-icon]').forEach(element => setIcon(element, element.dataset.icon));
}
