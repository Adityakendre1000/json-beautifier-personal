import { helmManifest, helmValues, importedHelmValues, previewHelmJson, readHelmTemplate } from './json/helm.js';
import { button, checkbox, download, element, field } from './services.js';

const example = '{\n  "database": {\n    "host": "{{ DB_HOST }}",\n    "password": {{ .Values.db.password }}\n  },\n  "logging": "info"\n}';
let source = '';
let resourceName = 'app-config';
const variables = new Map();

export function renderHelm({ main, actions, results }, { input, copy, job, notify }) {
  const columns = element('div', undefined, 'helm-columns');
  const templatePanel = element('section', undefined, 'helm-panel');
  const variablePanel = element('section', undefined, 'helm-panel');
  const templateBox = element('textarea');
  templateBox.value = source;
  templateBox.rows = 11;
  templateBox.spellcheck = false;
  templateBox.maxLength = 256 * 1024;
  templateBox.placeholder = '{"password": "{{ DB_PASSWORD }}"}';
  const rows = element('div', undefined, 'helm-variables');
  const name = element('input');
  name.value = resourceName;
  name.maxLength = 63;
  const note = element('p', '', 'notice');
  note.setAttribute('role', 'status');
  note.hidden = true;
  let activeNames = [];
  let disposed = false;
  let importRevision = 0;
  const valuesFile = element('input');
  valuesFile.type = 'file';
  valuesFile.accept = '.yaml,.yml,.json';
  valuesFile.hidden = true;
  valuesFile.setAttribute('aria-label', 'Open local values file');

  function message(text) {
    note.textContent = text;
    note.hidden = !text;
  }

  function invalidate() {
    results.replaceChildren();
    message('');
  }

  function editorSource(value) {
    source = value;
    templateBox.value = value;
    scan();
  }

  function showVariables(names) {
    activeNames = names;
    const active = new Set(names);
    for (const key of variables.keys()) {
      if (variables.size <= 100) break;
      if (!active.has(key)) variables.delete(key);
    }
    rows.replaceChildren();
    if (!names.length) rows.append(element('p', 'Scan the template to list its variables.', 'tool-empty'));
    for (const key of names) {
      if (!variables.has(key)) variables.set(key, { value: '', private: true });
      const entry = variables.get(key);
      const item = element('div', undefined, 'helm-variable');
      const title = element('code', key);
      const confidential = checkbox(entry.private);
      confidential.setAttribute('aria-label', 'Private ' + key);
      const privateLabel = element('label', undefined, 'helm-private');
      privateLabel.append(confidential, 'Private');
      const valueMount = element('div', undefined, 'helm-value');
      let editing = false;
      const edit = button('Edit multiline', () => {
        editing = !editing;
        edit.textContent = editing ? 'Hide value' : 'Edit multiline';
        showValue();
        if (editing) valueMount.firstElementChild.focus();
      });
      function showValue() {
        const control = element(editing ? 'textarea' : 'input');
        if (editing) control.rows = 3;
        else control.type = entry.private ? 'password' : 'text';
        control.autocomplete = 'off';
        control.spellcheck = false;
        control.maxLength = 32 * 1024;
        control.placeholder = entry.value.includes('\n') && !editing ? 'Multiline value set' : 'Enter value';
        control.value = entry.value.includes('\n') && !editing ? '' : entry.value;
        control.setAttribute('aria-label', key + ' value');
        control.addEventListener('input', () => { entry.value = control.value; invalidate(); });
        valueMount.replaceChildren(control);
      }
      confidential.addEventListener('change', () => {
        entry.private = confidential.checked;
        editing = false;
        edit.textContent = 'Edit multiline';
        showValue();
        invalidate();
      });
      showValue();
      item.append(title, privateLabel, valueMount, edit);
      rows.append(item);
    }
  }

  function compile() {
    const template = readHelmTemplate(source);
    if (template.names.some((key, index) => key !== activeNames[index]) || template.names.length !== activeNames.length) {
      showVariables(template.names);
    }
    return template;
  }

  function run(operation) {
    invalidate();
    try { operation(compile()); }
    catch (error) { message(error.message); }
  }

  function scan() {
    run(template => message(template.names.length ? `${template.names.length} variables detected.` : 'No placeholders detected.'));
  }

  function showPreview(template) {
    const output = element('pre', undefined, 'helm-preview');
    const toolbar = element('div', undefined, 'tool-actions');
    const reveal = checkbox(false);
    const privateValues = template.names.some(key => variables.get(key)?.private);
    const render = () => {
      const rendered = previewHelmJson(template, variables, reveal.checked);
      output.textContent = rendered.output;
      message(rendered.missing.length ? 'Missing values: ' + rendered.missing.join(', ') : 'All variables resolved.');
    };
    reveal.addEventListener('change', () => {
      try { render(); }
      catch (error) { reveal.checked = false; message(error.message); }
    });
    if (privateValues) toolbar.append(field('Reveal private values', reveal));
    const resolved = previewHelmJson(template, variables, false);
    const copyJson = button('Copy resolved JSON', () => {
      if (privateValues && !confirm('Copy JSON containing private values to the clipboard?')) return;
      try { copy(previewHelmJson(template, variables, true).output); }
      catch (error) { message(error.message); }
    });
    copyJson.disabled = resolved.missing.length > 0;
    toolbar.append(copyJson);
    render();
    results.append(toolbar, output);
  }

  function showManifest(template) {
    const manifest = helmManifest(template, variables, name.value.trim());
    const toolbar = element('div', undefined, 'tool-actions');
    toolbar.append(button('Copy Helm template', () => copy(manifest.text)),
      button('Download ' + manifest.filename, () => download(manifest.text, manifest.filename)),
      button('Download example values', () => download(helmValues(template, variables), 'values.example.yaml')));
    if (template.names.length) toolbar.append(button('Download local values', () => {
      const missing = template.names.filter(key => !variables.get(key)?.value);
      if (missing.length) { message('Missing values: ' + missing.join(', ')); return; }
      if (template.names.some(key => variables.get(key)?.private) &&
          !confirm('Download a plaintext values file containing private credentials? Keep it out of Git.')) return;
      try { download(helmValues(template, variables, true), 'values.local.yaml'); }
      catch (error) { message(error.message); }
    }));
    message(manifest.filename === 'secret.yaml'
      ? 'Private variables detected. Helm will put the full config.json in a Kubernetes Secret.'
      : 'Helm will put config.json in a ConfigMap. Keep credentials in variables marked Private.');
    results.append(toolbar, element('pre', manifest.text, 'helm-preview'));
  }

  templateBox.addEventListener('input', () => { source = templateBox.value; invalidate(); });
  name.addEventListener('input', () => { resourceName = name.value; invalidate(); });
  valuesFile.addEventListener('change', async () => {
    const file = valuesFile.files[0];
    valuesFile.value = '';
    if (!file) return;
    const request = ++importRevision;
    invalidate();
    try {
      if (file.size > 1024 * 1024) throw new Error('Local values files are limited to 1 MiB.');
      const previous = source;
      const data = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (disposed || request !== importRevision || previous !== source) return;
      const { output } = await job('yaml-to-json', data);
      if (disposed || request !== importRevision || previous !== source) return;
      const template = compile();
      const imported = importedHelmValues(template, output);
      for (const [key, value] of imported) variables.set(key, { value, private: true });
      showVariables(template.names);
      message(imported.size ? `Imported ${imported.size} matching values as Private.` : 'No values matched the template variables.');
    } catch (error) {
      if (!disposed && request === importRevision && error.name !== 'AbortError') message(error.message);
    }
  });
  actions.append(button('Use editor input', () => editorSource(input.get())),
    button('Load example', () => editorSource(example)), button('Find variables', scan));
  templatePanel.append(element('h3', 'JSON template'),
    element('p', 'Use {{ NAME }} or {{ .Values.path.name }} in JSON values. Substitutions are JSON strings.'),
    field('Template', templateBox), field('Kubernetes resource name', name));
  variablePanel.append(element('h3', 'Variables'),
    element('p', 'Values stay in this tab until reload. Private values start masked and are excluded from history.'), rows,
    button('Import local values', () => valuesFile.click()), valuesFile,
    button('Clear all values', () => {
      importRevision++;
      for (const entry of variables.values()) entry.value = '';
      showVariables(activeNames);
      invalidate();
      notify('Helm variable values cleared.');
    }));
  columns.append(templatePanel, variablePanel);
  const generate = element('div', undefined, 'tool-actions helm-generate');
  generate.append(button('Preview JSON', () => run(showPreview), 'primary'),
    button('Generate Helm template', () => run(showManifest)));
  main.insertBefore(columns, results);
  main.insertBefore(generate, results);
  main.insertBefore(note, results);
  if (source) scan(); else showVariables([]);
  return () => { disposed = true; results.replaceChildren(); };
}
