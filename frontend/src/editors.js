import { Compartment, EditorState } from '@codemirror/state';
import {
  EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter,
  keymap, lineNumbers,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import {
  HighlightStyle, bracketMatching, foldGutter, foldKeymap, syntaxHighlighting,
} from '@codemirror/language';
import {
  SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel,
  replaceAll, replaceNext, search, searchKeymap, setSearchQuery,
} from '@codemirror/search';
import { json } from '@codemirror/lang-json';
import { lintGutter, setDiagnostics } from '@codemirror/lint';
import { tags } from '@lezer/highlight';
import { initIcons, setIcon } from './icons.js';

const tokenColors = HighlightStyle.define([
  { tag: tags.propertyName, class: 'token-property' },
  { tag: tags.string, class: 'token-string' },
  { tag: tags.number, class: 'token-number' },
  { tag: [tags.bool, tags.null], class: 'token-literal' },
  { tag: tags.punctuation, class: 'token-punctuation' },
]);

function literalSearchPanel(view) {
  const dom = document.createElement('div');
  dom.className = 'literal-search';
  const queryInput = document.createElement('input');
  queryInput.type = 'search';
  queryInput.placeholder = 'Find text';
  queryInput.setAttribute('aria-label', 'Find text');
  queryInput.setAttribute('main-field', 'true');
  const replaceInput = document.createElement('input');
  replaceInput.placeholder = 'Replace with';
  replaceInput.setAttribute('aria-label', 'Replace with');
  const caseInput = document.createElement('input');
  caseInput.type = 'checkbox';
  const caseLabel = document.createElement('label');
  caseLabel.append(caseInput, ' Match case');
  const button = (label, command) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.addEventListener('click', () => command(view));
    return element;
  };
  const sync = () => {
    const query = getSearchQuery(view.state);
    queryInput.value = query.search;
    replaceInput.value = query.replace;
    caseInput.checked = query.caseSensitive;
  };
  const updateQuery = () => {
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({
      search: queryInput.value,
      replace: replaceInput.value,
      caseSensitive: caseInput.checked,
      literal: true,
    })) });
  };
  dom.append(queryInput, button('Previous', findPrevious), button('Next', findNext), caseLabel);
  if (!view.state.readOnly) {
    dom.append(replaceInput, button('Replace', replaceNext), button('Replace all', replaceAll));
  }
  dom.append(button('Close', closeSearchPanel));
  dom.addEventListener('input', updateQuery);
  dom.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    if (event.target === queryInput) (event.shiftKey ? findPrevious : findNext)(view);
    if (event.target === replaceInput) replaceNext(view);
    event.preventDefault();
  });
  sync();
  return { dom, update(update) {
    if (getSearchQuery(update.startState) !== getSearchQuery(update.state)) sync();
  } };
}

export function createEditor(parent, {
  value = '', readOnly = false, wrap = false, onChange, onCursor, onLimit, placeholder, label,
} = {}) {
  const wrapping = new Compartment();
  // CodeMirror normalizes line separators for editing. Retain the original
  // loaded text until the first edit, and preserve worker output on export.
  let originalText = value;
  let settingText;
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: value,
      extensions: [
        EditorState.readOnly.of(readOnly),
        ...(readOnly ? [] : [EditorState.transactionFilter.of(transaction => {
          if (!transaction.docChanged || transaction.newDoc.length <= 10 * 1024 ** 2) return transaction;
          if (onLimit) queueMicrotask(onLimit);
          return [];
        })]),
        EditorView.contentAttributes.of({
          'aria-label': label ?? parent.getAttribute('aria-label') ?? (readOnly ? 'JSON output' : 'JSON input'),
          'aria-placeholder': placeholder ?? '',
          spellcheck: 'false',
          autocapitalize: 'off',
        }),
        lineNumbers(), highlightActiveLineGutter(), history(), drawSelection(), bracketMatching(),
        foldGutter(), highlightActiveLine(), lintGutter(), json(), syntaxHighlighting(tokenColors),
        search({ createPanel: literalSearchPanel }),
        wrapping.of(wrap ? EditorView.lineWrapping : []),
        keymap.of([...searchKeymap, ...foldKeymap, ...defaultKeymap, ...historyKeymap]),
        EditorView.updateListener.of(update => {
          if (update.docChanged) {
            originalText = settingText;
            onChange?.(originalText ?? update.state.doc.toString());
          }
          if (update.docChanged || update.selectionSet || update.focusChanged) onCursor?.(info(update.state));
        }),
      ],
    }),
  });

  function info(state = view.state) {
    const cursor = state.selection.main.head;
    const line = state.doc.lineAt(cursor);
    return { line: line.number, column: cursor - line.from + 1, lines: state.doc.lines, length: state.doc.length };
  }

  function locate(offset, selectionEnd = offset) {
    const length = view.state.doc.length;
    const anchor = Math.max(0, Math.min(length, positionInEditor(offset)));
    const head = Math.max(0, Math.min(length, positionInEditor(selectionEnd)));
    view.dispatch({ selection: { anchor, head }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) });
    view.focus();
  }

  function positionInEditor(offset) {
    if (!originalText?.includes('\r\n')) return offset;
    return originalText.slice(0, offset).replaceAll('\r\n', '\n').length;
  }

  function mark(diagnostic) {
    const length = view.state.doc.length;
    if (!diagnostic) {
      view.dispatch(setDiagnostics(view.state, []));
      return;
    }
    const from = Math.max(0, Math.min(length, positionInEditor(diagnostic.offset)));
    const to = Math.min(length, from + (diagnostic.length ?? 1));
    view.dispatch(setDiagnostics(view.state, [{ from, to, message: diagnostic.message, severity: diagnostic.severity ?? 'error' }]));
  }

  return {
    view,
    info,
    locate,
    mark,
    focus: () => view.focus(),
    get: () => originalText ?? view.state.doc.toString(),
    set(text) {
      if (text === (originalText ?? view.state.doc.toString())) return;
      if (text.replace(/\r\n?/g, '\n') === view.state.doc.toString()) {
        originalText = text;
        onChange?.(text);
        return;
      }
      settingText = text;
      try { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }); }
      finally { settingText = undefined; }
    },
    setWrap: wrap => view.dispatch({ effects: wrapping.reconfigure(wrap ? EditorView.lineWrapping : []) }),
    search: () => openSearchPanel(view),
    destroy: () => view.destroy(),
  };
}

export function initShell() {
  initIcons();
  const workspace = document.getElementById('workspace');
  const sidebar = document.getElementById('sidebar-toggle');
  const panels = document.getElementById('panels');
  const splitter = document.getElementById('splitter');
  const layout = document.querySelector('[data-action="layout"]');
  const compact = matchMedia('(max-width: 720px)');
  let isStacked = compact.matches;
  let sidebarCollapsed = compact.matches;
  let fullscreenButton = null;

  function setSidebar() {
    workspace.classList.toggle('sidebar-collapsed', sidebarCollapsed);
    sidebar.setAttribute('aria-expanded', String(!sidebarCollapsed));
    const label = sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar';
    sidebar.setAttribute('aria-label', label);
    sidebar.title = label;
  }

  function setRatio(ratio) {
    const percent = Math.min(80, Math.max(20, Math.round(ratio)));
    panels.style.setProperty('--split', percent + '%');
    splitter.setAttribute('aria-valuenow', String(percent));
  }

  function setLayout() {
    panels.classList.toggle('stacked', isStacked);
    splitter.setAttribute('aria-orientation', isStacked ? 'horizontal' : 'vertical');
    setRatio(50);
    const label = isStacked ? 'Switch to side-by-side layout' : 'Switch to stacked layout';
    layout.setAttribute('aria-label', label);
    layout.title = label;
    setIcon(layout, isStacked ? 'stacked' : 'layout');
  }

  function toggleFullscreen(button) {
    const panel = button.closest('.editor-panel');
    const active = panel.classList.toggle('editor-fullscreen');
    fullscreenButton = active ? button : null;
    const editorName = panel.id === 'input-panel' ? 'input' : 'output';
    const label = active ? 'Exit fullscreen' : 'Fullscreen ' + editorName;
    button.setAttribute('aria-label', label);
    button.title = label;
    setIcon(button, active ? 'shrink' : 'expand');
    document.body.classList.toggle('fullscreen-active', active);
  }

  sidebar.addEventListener('click', () => {
    sidebarCollapsed = !sidebarCollapsed;
    setSidebar();
  });
  layout.addEventListener('click', () => {
    isStacked = !isStacked;
    setLayout();
  });
  splitter.addEventListener('pointerdown', event => {
    splitter.setPointerCapture(event.pointerId);
    splitter.focus();
  });
  splitter.addEventListener('pointermove', event => {
    if (!splitter.hasPointerCapture(event.pointerId)) return;
    const bounds = panels.getBoundingClientRect();
    const ratio = isStacked ? (event.clientY - bounds.top) / bounds.height : (event.clientX - bounds.left) / bounds.width;
    setRatio(ratio * 100);
  });
  splitter.addEventListener('keydown', event => {
    const keys = isStacked ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
    if (!keys.includes(event.key) && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    if (event.key === 'Home') setRatio(20);
    else if (event.key === 'End') setRatio(80);
    else setRatio(Number(splitter.getAttribute('aria-valuenow')) + (event.key === keys[0] ? -4 : 4));
  });
  document.querySelectorAll('[data-action^="fullscreen-"]').forEach(button => {
    button.addEventListener('click', () => toggleFullscreen(button));
  });
  document.querySelectorAll('#navigation button').forEach(button => {
    button.title = button.textContent.trim();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && fullscreenButton && !event.defaultPrevented) toggleFullscreen(fullscreenButton);
  });
  const menu = document.querySelector('.action-menu');
  menu.addEventListener('click', event => {
    if (event.target.closest('button')) menu.open = false;
  });
  document.addEventListener('click', event => {
    if (!menu.contains(event.target)) menu.open = false;
  });
  compact.addEventListener('change', event => {
    isStacked = event.matches;
    sidebarCollapsed = event.matches;
    setLayout();
    setSidebar();
  });
  setLayout();
  setSidebar();
}
