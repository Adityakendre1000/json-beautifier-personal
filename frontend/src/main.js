import './styles.css';
import { createEditor, initShell } from './editors.js';
import { cancelJob, runJob, api, download, byteSize, readableBytes, element, button, field, select, checkbox } from './services.js';
import { disposeTool, renderTool, transformationOptions } from './tools.js';

const $ = id => document.getElementById(id);
const example = '{"name":"Aditya","active":true,"skills":["Python","Docker","APIs"],"project":{"name":"JSON Workbench","version":1}}';
const maxBytes = 10 * 1024 ** 2;
const storageKey = 'workbench-ui';
let preferences = { theme: 'dark', indent: '2', custom: 6, eol: 'lf', trailingNewline: false, autoFormat: false, highlightErrors: true, uploadMiB: 10 };
try { Object.assign(preferences, JSON.parse(localStorage.getItem(storageKey) || '{}')); } catch { /* Browser storage may be disabled. */ }
let settings = { privacy_mode: true, history_enabled: false, auto_save: false };
let settingsAvailable = false;
let activeView = 'editor';
let sequence = 0;
let formatTimer;
let metadataTimer;
let lastFormat;
let diagnostic;
let outputName = 'output.json';
let privacyPending = false;
const systemTheme = matchMedia('(prefers-color-scheme: dark)');

function applyPreferences() {
  document.documentElement.dataset.theme = preferences.theme === 'system' ? (systemTheme.matches ? 'dark' : 'light') : preferences.theme;
  try { localStorage.setItem(storageKey, JSON.stringify(preferences)); } catch { /* Preferences remain in memory. */ }
}
systemTheme.addEventListener('change', applyPreferences);
applyPreferences();

const input = createEditor($('input-editor'), {
  value: example,
  wrap: true,
  placeholder: 'Paste JSON here',
  onChange: updateInput,
  onCursor: showCursor,
  onLimit: showEditorLimit,
});
const output = createEditor($('output-editor'), {
  readOnly: true,
  placeholder: 'Processed JSON appears here',
  onCursor: showCursor,
});
initShell();

function showCursor(info) {
  $('position').textContent = `Ln ${info.line}, Col ${info.column}`;
}

function writeStatus(message, state = '') {
  const status = $('validation');
  status.dataset.state = state;
  status.classList.toggle('is-valid', state === 'success');
  status.classList.toggle('is-invalid', state === 'error');
  status.classList.toggle('is-warning', state === 'warning');
  const label = status.querySelector('[data-status-text]');
  (label || status).textContent = message;
}

function notify(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => { toast.hidden = true; }, 4200);
}

function showEditorLimit() {
  notify('The editor cannot hold this much text. Try a smaller document.');
}

function showError(error) {
  const message = error.line ? `${error.message} Line ${error.line}, column ${error.column}.` : error.message;
  const panel = $('error-message');
  panel.dataset.kind = 'error';
  panel.hidden = false;
  panel.replaceChildren(element('span', message));
  if (Number.isInteger(error.offset)) {
    diagnostic = { offset: error.offset, end: error.end, message };
    updateDiagnostic();
    panel.append(button('Go to error', () => input.locate(diagnostic.offset, preferences.highlightErrors ? diagnostic.end : undefined)));
  }
  writeStatus('1 error', 'error');
}

function updateDiagnostic() {
  input.mark(preferences.highlightErrors ? diagnostic : null);
}

function clearError() {
  const panel = $('error-message');
  panel.hidden = true;
  panel.replaceChildren();
  input.mark(null);
  diagnostic = undefined;
}

function showMetadata(name, editor, text) {
  const { lines } = editor.info();
  $(name + '-meta').textContent = `${lines} ${lines === 1 ? 'line' : 'lines'} · ${readableBytes(byteSize(text))}`;
}

function updateInput(source) {
  sequence++;
  cancelJob();
  cancel.hidden = true;
  $('processing').textContent = '';
  $('error-message').hidden = true;
  diagnostic = undefined;
  queueMicrotask(() => input.mark(null));
  $('empty-state').hidden = !!source;
  writeStatus(source ? 'Ready to validate' : 'Waiting for input');
  clearTimeout(metadataTimer);
  if (source.length > 128 * 1024) metadataTimer = setTimeout(() => showMetadata('input', input, source), 120);
  else showMetadata('input', input, source);
  clearTimeout(formatTimer);
  if (preferences.autoFormat && source && activeView === 'editor') {
    formatTimer = setTimeout(() => execute('beautify', {}, false), 350);
  }
}

function options(extra = {}) {
  const indent = preferences.indent === 'tab' ? '\t' : Number(preferences.indent === 'custom' ? preferences.custom : preferences.indent);
  return { indent, eol: preferences.eol, trailingNewline: preferences.trailingNewline, ...extra };
}

const cancel = button('Cancel', () => {
  cancelJob();
  writeStatus('Processing canceled');
});
cancel.hidden = true;
$('processing').after(cancel);

async function job(operation, source, extra = {}) {
  if (byteSize(source) > maxBytes || (extra.other && byteSize(extra.other) > maxBytes)) {
    throw new Error('Documents may be at most 10 MiB.');
  }
  const request = ++sequence;
  $('processing').textContent = byteSize(source) > 5 * 1024 ** 2 ? 'Processing large document…' : 'Processing…';
  cancel.hidden = false;
  try {
    const result = await runJob({ operation, input: source, ...extra, options: options(extra.options) });
    if (request !== sequence) throw new DOMException('Processing canceled.', 'AbortError');
    $('processing').textContent = result.elapsedMs == null ? '' : `${Math.round(result.elapsedMs)} ms`;
    return result;
  } finally {
    if (request === sequence) {
      cancel.hidden = true;
      if ($('processing').textContent.startsWith('Processing')) $('processing').textContent = '';
    }
  }
}

async function execute(operation, extra = {}, allowSave = true) {
  const source = input.get();
  clearTimeout(formatTimer);
  clearError();
  try {
    const result = await job(operation, source, extra);
    if (typeof result.output === 'string' && operation !== 'validate') {
      output.set(result.output);
      outputName = extra.options?.action === 'array-to-lines' ? 'output.jsonl' : 'output.json';
      lastFormat = operation === 'beautify' ? extra : undefined;
      showMetadata('output', output, result.output);
    }
    const warnings = result.warnings ?? [];
    const warningCount = result.duplicateCount || warnings.length;
    const completed = operation === 'transform' ? 'Transformation ready' : operation === 'repair' ? 'Repair preview' : 'Valid JSON';
    writeStatus(warningCount ? `${completed} · ${warningCount} ${warningCount === 1 ? 'warning' : 'warnings'}` : completed, warningCount ? 'warning' : 'success');
    const notes = [];
    if (warnings.length) {
      const warning = warnings[0];
      notes.push(typeof warning === 'string' ? warning : warning.message);
      if (Number.isInteger(warning.offset)) {
        diagnostic = { ...warning, severity: 'warning' };
        updateDiagnostic();
      }
    }
    if (operation === 'minify') {
      const original = byteSize(source);
      const compact = byteSize(result.output);
      notes.push(`${readableBytes(original)} → ${readableBytes(compact)} · ${readableBytes(original - compact)} saved (${((original - compact) * 100 / original).toFixed(1)}%)`);
    }
    if (operation === 'repair') notes.push(result.summary, 'Choose Use output as input to apply the preview.');
    if (operation === 'transform') notes.push(typeof result.summary === 'string' ? result.summary : 'Review the transformation in Output. Your input is preserved.');
    if (notes.length) {
      $('error-message').textContent = notes.filter(Boolean).join(' · ');
      $('error-message').hidden = false;
    }
    $('error-message').dataset.kind = warnings.length ? 'warning' : 'note';
    if (allowSave && operation !== 'validate' && operation !== 'repair' && settings.auto_save) {
      save(source, extra.options?.action ?? operation, extra.options).catch(error => notify(error.message));
    }
    return result;
  } catch (error) {
    if (error.name !== 'AbortError') showError(error);
  }
}

function updatePrivacy() {
  const label = $('privacy-status').querySelector('[data-privacy-text]') || $('privacy-status');
  label.textContent = settings.privacy_mode ? 'Privacy mode' : settings.history_enabled ? 'History enabled' : 'History off';
}

function setView(view) {
  if (view !== activeView) {
    cancelJob();
    clearTimeout(formatTimer);
  }
  activeView = view;
  $('editor-view').hidden = view !== 'editor';
  $('tool-view').hidden = view === 'editor';
  for (const item of document.querySelectorAll('[data-view]')) {
    const selected = item.dataset.view === view;
    item.classList.toggle('active', selected);
    item.classList.toggle('is-active', selected);
    if (selected) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  const labels = { editor: 'Editor', tree: 'Tree viewer', diff: 'JSON Diff', path: 'JSONPath', convert: 'Convert', helm: 'Helm Templates', statistics: 'Statistics', history: 'History' };
  if ($('view-title')) $('view-title').textContent = labels[view];
  if (view !== 'editor') {
    renderTool(view, $('tool-view'), {
      input, job, copy, notify, createEditor, showEditorLimit, settings: () => settings,
      openSettings, load: text => { input.set(text); setView('editor'); input.focus(); },
      locate: offset => { setView('editor'); input.locate(offset); },
    });
  } else disposeTool();
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    notify('Copied to clipboard.');
  } catch { notify('Clipboard access was unavailable. Select the text and use your system copy shortcut.'); }
}

async function save(source, operation = 'manual', extra) {
  if (privacyPending || settings.privacy_mode || !settings.history_enabled) {
    if (operation === 'manual') openSettings();
    return;
  }
  if (!source.trim()) throw new Error('Enter a document before saving.');
  const { indent, eol, trailingNewline, sort } = options(extra);
  const title = operation === 'manual' ? prompt('Document title', 'Untitled JSON') : 'Untitled JSON';
  if (title === null) return;
  settings = await api('settings');
  updatePrivacy();
  if (privacyPending || settings.privacy_mode || !settings.history_enabled || (operation !== 'manual' && !settings.auto_save)) return;
  if (byteSize(source) > settings.max_document_bytes) throw new Error('The document exceeds the history size limit.');
  await api('history', 'POST', { title: title.trim() || 'Untitled JSON', input: source, operation, options: { indent, lineEnding: eol, trailingNewline, sort } });
  notify('Saved to local history.');
}

function openSettings() {
  const content = $('settings-content');
  content.replaceChildren();
  const ui = element('div', undefined, 'settings-grid');
  const theme = select({ dark: 'Dark', light: 'Light', system: 'System' }, preferences.theme);
  const endings = select({ lf: 'LF', crlf: 'CRLF' }, preferences.eol);
  const newline = checkbox(preferences.trailingNewline);
  const autoFormat = checkbox(preferences.autoFormat);
  const uploadLimit = element('input');
  uploadLimit.type = 'number';
  uploadLimit.min = 1;
  uploadLimit.max = 10;
  uploadLimit.value = preferences.uploadMiB;
  ui.append(field('Theme', theme), field('Line endings', endings), field('Trailing newline', newline), field('Auto-format', autoFormat), field('Upload limit in MiB', uploadLimit));
  ui.addEventListener('change', () => {
    Object.assign(preferences, { theme: theme.value, eol: endings.value, trailingNewline: newline.checked, autoFormat: autoFormat.checked });
    if (uploadLimit.checkValidity() && uploadLimit.value) preferences.uploadMiB = Number(uploadLimit.value);
    applyPreferences();
    if (lastFormat) execute('beautify', lastFormat, false);
  });
  content.append(element('h3', 'Appearance and formatting'), ui, element('h3', 'Local history'));
  if (!settingsAvailable) {
    content.append(element('p', 'History is unavailable while the local API is offline.', 'notice'));
  } else {
    const controls = element('div', undefined, 'settings-grid');
    const privacy = checkbox(settings.privacy_mode);
    const history = checkbox(settings.history_enabled);
    const auto = checkbox(settings.auto_save);
    const limits = {};
    controls.append(field('Privacy mode', privacy), field('Enable SQLite history', history), field('Save after processing', auto));
    for (const [key, label] of Object.entries({ max_unpinned: 'Unpinned documents', retention_days: 'Retention in days', max_document_bytes: 'Document limit in bytes', max_total_bytes: 'Total limit in bytes' })) {
      const number = element('input');
      number.type = 'number';
      number.min = 1;
      number.value = settings[key];
      limits[key] = number;
      controls.append(field(label, number));
    }
    privacy.addEventListener('change', () => { if (privacy.checked) history.checked = auto.checked = false; });
    history.addEventListener('change', () => { if (history.checked) privacy.checked = false; else auto.checked = false; });
    auto.addEventListener('change', () => { if (auto.checked) { privacy.checked = false; history.checked = true; } });
    const saveSettings = button('Apply history settings', async () => {
      privacyPending = true;
      saveSettings.disabled = true;
      try {
        settings = await api('settings', 'PATCH', {
          privacy_mode: privacy.checked, history_enabled: history.checked, auto_save: auto.checked,
          ...Object.fromEntries(Object.entries(limits).map(([key, control]) => [key, Number(control.value)])),
        });
        updatePrivacy();
        if (activeView === 'history') setView('history');
        $('settings').close();
        notify('History settings saved.');
      } catch (error) {
        const message = element('p', error.message, 'notice');
        content.querySelector('[data-settings-error]')?.remove();
        message.dataset.settingsError = '';
        content.append(message);
      } finally { privacyPending = false; saveSettings.disabled = false; }
    }, 'primary');
    content.append(element('p', 'Privacy mode keeps documents in editor memory. Saved history is stored in SQLite.', 'notice'), controls, saveSettings);
  }
  if (!$('settings').open) $('settings').showModal();
}

function indents() {
  $('custom-indent').hidden = $('indent').value !== 'custom';
  preferences.indent = $('indent').value;
  const custom = Number($('custom-indent').value);
  if (!Number.isInteger(custom) || custom < 1 || custom > 16) return;
  preferences.custom = custom;
  applyPreferences();
  if (lastFormat) execute('beautify', lastFormat, false);
}

const wraps = { input: true, output: false };
const toggleWrap = (name, editor, control) => {
  wraps[name] = !wraps[name];
  editor.setWrap(wraps[name]);
  control.setAttribute('aria-pressed', wraps[name]);
};
const actions = {
  beautify: () => execute('beautify'), minify: () => execute('minify'), validate: () => execute('validate'),
  'sort-asc': () => execute('beautify', { options: { sort: 'asc' } }),
  'sort-desc': () => execute('beautify', { options: { sort: 'desc' } }),
  repair: () => execute('repair'),
  transform: () => {
    const dialog = element('dialog');
    dialog.append(element('h3', 'Transform JSON'));
    const choice = select(transformationOptions);
    const query = element('input');
    query.value = '$';
    const queryField = field('Extraction path', query);
    queryField.hidden = true;
    choice.addEventListener('change', () => { queryField.hidden = choice.value !== 'extract'; });
    dialog.append(field('Operation', choice), queryField, button('Preview in output', () => {
      execute('transform', { query: query.value, options: { action: choice.value } });
      dialog.close();
    }, 'primary'), button('Cancel', () => dialog.close()));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
  },
  'use-output': () => { if (output.get() && confirm('Replace the current input with this output?')) input.set(output.get()); },
  save: () => save(input.get()).catch(error => notify(error.message)),
  undo: () => input.undo(), redo: () => input.redo(),
  open: () => $('file-input').click(),
  'copy-input': () => copy(input.get()), 'copy-output': () => copy(output.get()),
  download: () => output.get() ? download(output.get(), outputName) : notify('Process a document before exporting output.'),
  'clear-input': () => { input.set(''); input.focus(); }, 'clear-output': () => {
    output.set('');
    lastFormat = undefined;
    showMetadata('output', output, '');
  },
  example: () => { input.set(example); execute('beautify', {}, false); },
  'search-input': () => input.search(), 'search-output': () => output.search(),
  'wrap-input': control => toggleWrap('input', input, control), 'wrap-output': control => toggleWrap('output', output, control),
};

document.addEventListener('click', event => {
  const control = event.target.closest('[data-action]');
  if (control && actions[control.dataset.action]) {
    actions[control.dataset.action](control);
  }
  const nav = event.target.closest('[data-view]');
  if (nav) setView(nav.dataset.view);
});
$('settings-toggle').addEventListener('click', openSettings);
$('highlight-errors').checked = preferences.highlightErrors;
$('highlight-errors').addEventListener('change', event => {
  preferences.highlightErrors = event.currentTarget.checked;
  applyPreferences();
  updateDiagnostic();
});
$('indent').value = preferences.indent;
$('custom-indent').value = preferences.custom;
$('custom-indent').hidden = preferences.indent !== 'custom';
$('indent').addEventListener('change', indents);
$('custom-indent').addEventListener('input', indents);
$('file-input').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    const limit = Math.max(1, Math.min(10, Number(preferences.uploadMiB) || 10));
    if (file.size > limit * 1024 ** 2) throw new Error(`Files may be at most ${limit} MiB.`);
    const bytes = await file.arrayBuffer();
    input.set(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    setView('editor');
    input.focus();
  } catch (error) { notify(error.message); }
});
document.addEventListener('keydown', event => {
  if (!(event.ctrlKey || event.metaKey) || activeView !== 'editor' || document.querySelector('dialog[open]')) return;
  if (event.key === 'Enter') { event.preventDefault(); execute('beautify'); }
  if (event.key.toLowerCase() === 's') { event.preventDefault(); actions.save(); }
});
showMetadata('input', input, input.get());
showMetadata('output', output, output.get());
showCursor(input.info());
updatePrivacy();
setView('editor');
execute('beautify', {}, false);
api('settings').then(result => {
  settings = result;
  settingsAvailable = true;
  updatePrivacy();
}).catch(() => { /* Offline editor works without the API. */ });
