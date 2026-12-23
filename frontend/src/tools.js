import { api, button, cancelJob, checkbox, download, element, field, select } from './services.js';
import { renderHelm } from './helm-view.js';

export const transformationOptions = {
  'sort-asc': 'Sort keys ascending', 'sort-desc': 'Sort keys descending',
  'remove-null': 'Remove null values', 'remove-empty-string': 'Remove empty strings',
  'remove-empty-array': 'Remove empty arrays', 'remove-empty-object': 'Remove empty objects',
  flatten: 'Flatten object', unflatten: 'Unflatten object', extract: 'Extract by JSONPath',
  escape: 'Escape as a JSON string', unescape: 'Unescape a JSON string',
  'lines-to-array': 'JSON Lines to array', 'array-to-lines': 'Array to JSON Lines',
};

const titles = { tree: 'Tree viewer', diff: 'JSON Diff', path: 'JSONPath', convert: 'Convert', helm: 'Helm Templates', statistics: 'Statistics', history: 'History' };
const number = value => Number(value ?? 0).toLocaleString();
const pathKey = (path, key) => /^[A-Za-z_$][\w$]*$/.test(key) ? path + '.' + key : path + '[' + JSON.stringify(key) + ']';
const inputField = (placeholder, value = '') => {
  const control = element('input');
  control.type = 'text';
  control.placeholder = placeholder;
  control.value = value;
  return control;
};

function toolLayout(view, host) {
  const main = element('section', undefined, 'tool-workspace');
  const header = element('div', undefined, 'tool-heading');
  const actions = element('div', undefined, 'tool-actions');
  const results = element('div', undefined, 'tool-results');
  results.setAttribute('aria-live', 'polite');
  header.append(element('h2', titles[view]), actions);
  main.append(header, results);
  host.replaceChildren(main);
  return { main, actions, results };
}

function perform(results, process, render) {
  return async () => {
    const progress = element('p', 'Processing…', 'notice');
    results.replaceChildren(progress, button('Cancel', cancelJob));
    try {
      const result = await process();
      if (progress.isConnected) render(result);
    } catch (error) {
      if (!progress.isConnected) return;
      if (error.name === 'AbortError') {
        results.replaceChildren(element('p', 'Processing canceled.', 'notice'));
        return;
      }
      const location = error.line ? ` Line ${error.line}, column ${error.column}.` : '';
      results.replaceChildren(element('p', error.message + location, 'notice'));
    }
  };
}

function showMatches(result, results, context, copyAll) {
  const matches = result.matches ?? [];
  let current = 0;
  results.replaceChildren();
  const tools = element('div', undefined, 'tool-actions');
  const total = number(result.count ?? matches.length);
  const counter = element('span', `${total} matches${result.truncated ? ' · result limit reached' : ''}`);
  const list = element('ol', undefined, 'match-list');
  tools.append(counter);
  if (matches.length) {
    const move = direction => {
      current = (current + direction + matches.length) % matches.length;
      list.children[current]?.querySelector('button')?.focus();
      counter.textContent = `${current + 1} of ${total} matches`;
    };
    current = -1;
    tools.append(button('Previous', () => move(current < 0 ? 0 : -1)), button('Next', () => move(1)),
      button('Copy results', copyAll ?? (() => context.copy(matches.map(item => `${item.path}\t${item.value}`).join('\n')))));
  }
  for (const item of matches) {
    const line = element('li');
    line.append(button(item.path, () => context.locate(item.offset), 'path-button'), element('pre', item.value));
    list.append(line);
  }
  results.append(tools, list);
}

function tree({ actions, results }, context) {
  const query = inputField('Search keys or values');
  const caseSensitive = checkbox();
  const regex = checkbox();
  const target = select({ both: 'Keys and values', keys: 'Keys', values: 'Values' });
  const search = perform(results, () => context.job('search', context.input.get(), {
    query: query.value,
    options: { keys: target.value !== 'values', values: target.value !== 'keys', caseSensitive: caseSensitive.checked, regex: regex.checked },
  }), result => showMatches(result, results, context));
  actions.append(field('Search JSON', query), field('Match', target), field('Match case', caseSensitive), field('Regex', regex), button('Find', search));
  query.addEventListener('keydown', event => { if (event.key === 'Enter') search(); });
  const source = context.input.get();
  const renderTree = perform(results, () => context.job('tree', source), ({ tree: root }) => {
    results.replaceChildren();
    const toolbar = element('div', undefined, 'tool-actions');
    const list = element('div', undefined, 'json-tree');
    let expandBudget = 0;
    function renderNode(node, name, path, remainingDepth) {
      const children = node.kind === 'array' ? node.items : node.kind === 'object' ? node.entries : null;
      const row = element('div', undefined, 'tree-row');
      row.append(element('code', name), element('span', children ? `${node.kind} · ${children.length}` : node.kind, 'tree-type'));
      if (!children) row.append(element('code', node.raw.length > 180 ? node.raw.slice(0, 180) + '…' : node.raw, 'tree-value'));
      const menu = element('details', undefined, 'tree-menu');
      menu.append(element('summary', 'Actions'), button('Copy key', () => context.copy(name)),
        button(children ? 'Copy subtree' : 'Copy value', () => context.copy(source.slice(node.offset, node.end))),
        button('Copy path', () => context.copy(path)), button('Go to source', () => context.locate(node.offset)));
      row.append(menu);
      if (!children?.length) return row;
      const branch = element('details', undefined, 'tree-branch');
      const summary = element('summary');
      summary.append(row);
      const nested = element('div', undefined, 'tree-nested');
      let rendered = 0;
      const more = button('Show more children', () => fill(false));
      function fill(automatic) {
        more.remove();
        const limit = Math.min(children.length, rendered + (automatic ? Math.min(expandBudget, 80) : 100));
        while (rendered < limit) {
          const index = rendered++;
          const entry = children[index];
          if (automatic) expandBudget--;
          nested.append(node.kind === 'array'
            ? renderNode(entry, String(index), `${path}[${index}]`, remainingDepth - 1)
            : renderNode(entry.value, entry.key, pathKey(path, entry.key), remainingDepth - 1));
        }
        if (rendered < children.length) nested.append(more);
      }
      branch.append(summary, nested);
      branch.addEventListener('toggle', () => { if (branch.open && !nested.childNodes.length) fill(false); });
      if (remainingDepth > 0 && expandBudget > 0) {
        branch.open = true;
        fill(true);
      }
      return branch;
    }
    function render(depth, budget) {
      expandBudget = budget;
      list.replaceChildren(renderNode(root, '$', '$', depth));
    }
    toolbar.append(button('Expand all', () => render(128, 600)), button('Collapse all', () => render(0, 0)));
    results.append(toolbar, list);
    render(1, 80);
  });
  actions.append(button('Show tree', renderTree));
  if (source.trim()) renderTree();
  else results.append(element('p', 'Paste JSON in the editor to inspect its tree.', 'tool-empty'));
}

function queryTool({ actions, results }, context) {
  const query = inputField('Enter a JSONPath expression', '$.skills[*]');
  let executedQuery;
  const search = perform(results, () => {
    executedQuery = query.value;
    return context.job('jsonpath', context.input.get(), { query: executedQuery });
  }, result => showMatches(result, results, context, async () => {
    try {
      const full = await context.job('jsonpath', context.input.get(), { query: executedQuery, options: { fullResults: true } });
      await context.copy(full.copyText);
    } catch (error) { if (error.name !== 'AbortError') context.notify(error.message); }
  }));
  actions.append(field('Expression', query), button('Run query', search, 'primary'));
  query.addEventListener('keydown', event => { if (event.key === 'Enter') search(); });
  const examples = element('div', undefined, 'tool-actions');
  for (const example of ['$', '$.skills[*]', '$..name', '$["project"]']) {
    examples.append(button(example, () => { query.value = example; search(); }));
  }
  actions.append(examples);
  results.append(element('p', 'Enter a path to find values in the editor input.', 'tool-empty'));
}

function diff({ main, actions, results }, context) {
  const panes = element('div', undefined, 'tool-grid diff-editors');
  function editor(label, value) {
    const pane = element('section', undefined, 'tool-editor');
    const mount = element('div', undefined, 'tool-editor-mount');
    pane.append(element('h3', label), mount);
    panes.append(pane);
    return context.createEditor(mount, { value, placeholder: 'Paste JSON to compare', label, onLimit: context.showEditorLimit });
  }
  const left = editor('Original', context.input.get());
  const right = editor('Modified', '');
  main.insertBefore(panes, results);
  const mode = select({ structural: 'Structural', text: 'Textual' });
  const order = checkbox(true);
  const whitespace = checkbox(false);
  const adjust = () => {
    order.disabled = mode.value !== 'structural';
    whitespace.disabled = mode.value !== 'text';
  };
  mode.addEventListener('change', adjust);
  adjust();
  const compare = perform(results, () => context.job('diff', left.get(), {
    other: right.get(), options: { mode: mode.value, ignoreKeyOrder: order.checked, ignoreWhitespace: whitespace.checked },
  }), result => {
    const { added, removed, modified } = result.summary;
    results.replaceChildren(element('p', `${number(added)} added · ${number(removed)} removed · ${number(modified)} modified${result.truncated ? ' · result limit reached' : ''}`, 'notice'));
    for (const change of result.changes) {
      const row = element('article', undefined, 'diff-change');
      row.dataset.change = change.type;
      row.append(element('strong', `${change.type} · ${change.path}`));
      if (change.before != null) row.append(element('pre', `− ${change.before}`));
      if (change.after != null) row.append(element('pre', `+ ${change.after}`));
      results.append(row);
    }
  });
  actions.append(field('Comparison', mode), field('Ignore key order', order), field('Ignore whitespace', whitespace), button('Compare', compare, 'primary'));
  return () => { left.destroy(); right.destroy(); };
}

function conversions({ actions, results }, context) {
  const format = select({ 'json-to-yaml': 'JSON → YAML', 'yaml-to-json': 'YAML → JSON', 'json-to-csv': 'JSON → CSV', 'csv-to-json': 'CSV → JSON' });
  const safe = checkbox(true);
  const safeField = field('Escape spreadsheet formulas', safe);
  const description = element('p', '', 'notice');
  const descriptions = {
    'json-to-yaml': 'Convert editor input to a YAML document.',
    'yaml-to-json': 'Paste YAML in the editor. Aliases, explicit tags, and non-string keys are restricted.',
    'json-to-csv': 'Export an array of flat objects. CSV represents cell values as text.',
    'csv-to-json': 'The first CSV row supplies keys. Cell values are imported as strings.',
  };
  const refresh = () => {
    safeField.hidden = format.value !== 'json-to-csv';
    description.textContent = descriptions[format.value];
  };
  format.addEventListener('change', refresh);
  const convert = perform(results, () => context.job(format.value, context.input.get(), { options: { safeCsv: safe.checked } }), result => {
    const extension = format.value.endsWith('yaml') ? 'yaml' : format.value.endsWith('csv') ? 'csv' : 'json';
    const exportActions = element('div', undefined, 'tool-actions');
    exportActions.append(button('Copy result', () => context.copy(result.output)),
      button('Download', () => download(result.output, 'converted.' + extension)));
    const preview = result.output.length > 100000 ? result.output.slice(0, 100000) + '\n… Preview limited. Copy or download for the full output.' : result.output;
    results.replaceChildren(exportActions);
    if (result.summary) results.append(element('p', result.summary, 'notice'));
    results.append(element('pre', preview, 'conversion-result'));
  });
  actions.append(field('Conversion', format), safeField, button('Convert input', convert, 'primary'), description);
  refresh();
}

function statistics({ actions, results }, context) {
  const inspect = perform(results, () => context.job('statistics', context.input.get()), result => {
    const stats = element('dl', undefined, 'statistics-grid');
    for (const [key, value] of Object.entries({ ...result.stats, processingTime: `${Math.round(result.elapsedMs ?? 0)} ms` })) {
      const title = key.replace(/([a-z])([A-Z])/g, '$1 $2');
      const group = element('div');
      group.append(element('dt', title[0].toUpperCase() + title.slice(1)), element('dd', typeof value === 'number' ? number(value) : String(value)));
      stats.append(group);
    }
    results.replaceChildren(stats);
  });
  actions.append(button('Analyze input', inspect, 'primary'));
  if (context.input.get().trim()) inspect();
}

function history({ actions, results }, context) {
  const settings = context.settings();
  const search = inputField('Search document titles');
  const pageSize = 20;
  let offset = 0;
  async function list() {
    try {
      const query = new URLSearchParams({ q: search.value, limit: pageSize, offset });
      const page = await api('history?' + query);
      if (!results.isConnected) return;
      results.replaceChildren();
      if (!page.items.length) results.append(element('p', 'No saved documents match this search.', 'tool-empty'));
      for (const item of page.items) {
        const row = element('article', undefined, 'tool-row history-row');
        const summary = element('div');
        summary.append(element('strong', item.title), element('small', `${item.pinned ? 'Pinned · ' : ''}${number(item.size_bytes)} B · ${new Date(item.updated_at).toLocaleString()}`));
        const run = fn => async () => { try { await fn(); } catch (error) { context.notify(error.message); } };
        const rowActions = element('div', undefined, 'tool-actions');
        if (!settings.privacy_mode && settings.history_enabled) rowActions.append(button('Load', run(async () => {
          const document = await api('history/' + item.id);
          if (results.isConnected) context.load(document.input);
        })));
        rowActions.append(button('Rename', run(async () => {
          const title = prompt('Document title', item.title);
          if (title?.trim()) { await api('history/' + item.id, 'PATCH', { title: title.trim() }); list(); }
        })), button(item.pinned ? 'Unpin' : 'Pin', run(async () => {
          await api('history/' + item.id, 'PATCH', { pinned: !item.pinned });
          list();
        })), button('Delete', run(async () => {
          if (confirm('Delete this saved document?')) { await api('history/' + item.id, 'DELETE'); offset = 0; list(); }
        })));
        row.append(summary, rowActions);
        results.append(row);
      }
      if (page.total > pageSize) {
        const pagination = element('div', undefined, 'tool-actions');
        const prev = button('Previous page', () => { offset -= pageSize; list(); });
        const next = button('Next page', () => { offset += pageSize; list(); });
        prev.disabled = offset === 0;
        next.disabled = offset + pageSize >= page.total;
        pagination.append(prev, element('span', `Page ${Math.floor(offset / pageSize) + 1}`), next);
        results.append(pagination);
      }
    } catch (error) {
      if (results.isConnected) results.replaceChildren(element('p', error.message, 'notice'));
    }
  }
  async function clear(includePinned) {
    if (!confirm(includePinned ? 'Delete all saved documents, including pinned entries?' : 'Delete all unpinned documents?')) return;
    try { await api('history?include_pinned=' + includePinned, 'DELETE'); offset = 0; list(); }
    catch (error) { context.notify(error.message); }
  }
  const find = () => { offset = 0; list(); };
  actions.append(field('Search history', search), button('Search', find), button('History settings', context.openSettings),
    button('Clear unpinned', () => clear(false)), button('Clear all', () => clear(true)));
  search.addEventListener('keydown', event => { if (event.key === 'Enter') find(); });
  if (settings.privacy_mode || !settings.history_enabled) {
    results.replaceChildren(element('p', 'Enable history to view saved documents. You can clear existing history here.', 'tool-empty'));
  } else list();
}

const tools = { tree, diff, path: queryTool, convert: conversions, helm: renderHelm, statistics, history };
let cleanup;

export function renderTool(view, host, context) {
  disposeTool();
  cleanup = tools[view]?.(toolLayout(view, host), context);
}

export function disposeTool() {
  cleanup?.();
  cleanup = undefined;
}
