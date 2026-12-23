import { parse } from './parser.js';

const keyPattern = '[A-Za-z_][A-Za-z0-9_-]*(?:\\.[A-Za-z_][A-Za-z0-9_-]*)*';
const placeholder = () => new RegExp('\\{\\{[ \\t]*(?:\\.Values\\.)?(' + keyPattern + ')[ \\t]*\\}\\}', 'g');
const bareOrString = () => new RegExp('"(?:[^"\\\\\\r\\n]|\\\\[^\\r\\n])*"|' + placeholder().source, 'g');

export function readHelmTemplate(source) {
  if (source.length > 256 * 1024) throw new Error('Helm templates are limited to 256 KiB of text.');
  if (!source.trim()) throw new Error('Enter a JSON template.');
  const bareOffsets = new Set();
  let cursor = 0;
  let normalized = 0;
  const pieces = [];
  for (const match of source.matchAll(bareOrString())) {
    const staticText = source.slice(cursor, match.index);
    pieces.push(staticText);
    normalized += staticText.length;
    if (match[1]) {
      bareOffsets.add(normalized);
      const quoted = JSON.stringify(match[0]);
      pieces.push(quoted);
      normalized += quoted.length;
    } else {
      pieces.push(match[0]);
      normalized += match[0].length;
    }
    cursor = match.index + match[0].length;
  }
  pieces.push(source.slice(cursor));
  const { root } = parse(pieces.join(''));
  const names = new Set();
  const substitutions = new Map();

  function visit(node) {
    if (node.kind === 'object') {
      for (const { key, offset, value } of node.entries) {
        if (bareOffsets.has(offset) || [...key.matchAll(placeholder())].length) {
          throw new Error('Use placeholders in JSON values. Keep property names fixed.');
        }
        visit(value);
      }
    } else if (node.kind === 'array') {
      node.items.forEach(visit);
    } else if (node.kind === 'string') {
      const text = JSON.parse(node.raw);
      const segments = [];
      let position = 0;
      for (const match of text.matchAll(placeholder())) {
        if (match.index > position) segments.push(text.slice(position, match.index));
        const name = match[1];
        if (name.length > 100) throw new Error('Placeholder names are limited to 100 characters.');
        names.add(name);
        if (names.size > 100) throw new Error('A template may use up to 100 placeholders.');
        segments.push({ name });
        position = match.index + match[0].length;
      }
      if (!segments.length) return;
      if (position < text.length) segments.push(text.slice(position));
      substitutions.set(node, segments);
    }
  }
  visit(root);
  return { root, names: [...names], substitutions };
}

function writeJson(template, stringValue, literal = text => text) {
  let length = 0;
  const chunks = [];
  function write(chunk) {
    length += chunk.length;
    if (length > 1024 * 1024) throw new Error('The generated file exceeds the workspace output limit.');
    chunks.push(chunk);
  }
  function walk(node, depth) {
    const parts = template.substitutions.get(node);
    if (parts) { write(stringValue(parts)); return; }
    if (node.raw !== undefined) { write(literal(node.raw)); return; }
    const object = node.kind === 'object';
    const children = object ? node.entries : node.items;
    write(object ? '{' : '[');
    for (const [index, child] of children.entries()) {
      write((index ? ',\n' : '\n') + '  '.repeat(depth + 1));
      if (object) write(literal(child.rawKey) + ': ');
      walk(object ? child.value : child, depth + 1);
    }
    if (children.length) write('\n' + '  '.repeat(depth));
    write(object ? '}' : ']');
  }
  walk(template.root, 0);
  return chunks.join('');
}

export function previewHelmJson(template, variables, reveal = false) {
  const missing = template.names.filter(name => !variables.get(name)?.value);
  return {
    missing,
    output: writeJson(template, segments => {
      let value = '';
      for (const segment of segments) {
        const entry = variables.get(segment.name);
        const next = typeof segment === 'string' ? segment
          : !entry?.value ? '{{ ' + segment.name + ' }}'
          : entry.private && !reveal ? '••••••' : entry.value;
        if (value.length + next.length > 1024 * 1024) throw new Error('A substituted value exceeds the workspace output limit.');
        value += next;
      }
      return JSON.stringify(value);
    }),
  };
}

function manifestLiteral(text) {
  return text.includes('{{') ? '{{ print ' + JSON.stringify(text) + ' }}' : text;
}

export function helmManifest(template, variables, resourceName) {
  if (resourceName.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(resourceName)) {
    throw new Error('Enter a resource name of up to 63 lowercase letters, digits or hyphens.');
  }
  const secret = template.names.some(name => variables.get(name)?.private !== false);
  const body = writeJson(template, segments => {
    const parts = segments.map(segment => {
      if (typeof segment === 'string') {
        if (/[\uD800-\uDFFF]/u.test(segment)) throw new Error('Helm cannot render an unpaired UTF-16 surrogate inside an interpolated string.');
        return JSON.stringify(segment);
      }
      return '(required "Set workbench.variables.' + segment.name + '" (index $variables "' + segment.name + '") | toString)';
    });
    return '{{ printf "' + '%s'.repeat(parts.length) + '" ' + parts.join(' ') + ' | toRawJson }}';
  }, manifestLiteral);
  const definitions = template.names.length ? '{{- $variables := (default dict (get (default dict .Values.workbench) "variables")) -}}\n' : '';
  const header = `apiVersion: v1\nkind: ${secret ? 'Secret' : 'ConfigMap'}\nmetadata:\n  name: "${resourceName}"\n`;
  const data = secret ? 'type: Opaque\nstringData:' : 'data:';
  return { filename: secret ? 'secret.yaml' : 'configmap.yaml',
    text: definitions + header + data + '\n  config.json: |-\n' + body.split('\n').map(line => '    ' + line).join('\n') + '\n' };
}

export function helmValues(template, variables, filled = false) {
  const entries = Object.fromEntries(template.names.map(name => [name, filled ? (variables.get(name)?.value ?? '') : '']));
  const text = JSON.stringify({ workbench: { variables: entries } }, null, 2) + '\n';
  if (new TextEncoder().encode(text).length > 1024 * 1024) throw new Error('The values file would exceed 1 MiB.');
  return text;
}

export function importedHelmValues(template, json) {
  const document = JSON.parse(json);
  const own = (object, key) => object && typeof object === 'object' && !Array.isArray(object) && Object.hasOwn(object, key)
    ? object[key] : undefined;
  const root = own(own(document, 'workbench'), 'variables') ?? document;
  const values = new Map();
  for (const key of template.names) {
    const exact = own(root, key);
    const value = exact === undefined ? key.split('.').reduce(own, root) : exact;
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > 32 * 1024) {
      throw new Error('Imported values must be strings of at most 32 KiB of text. Check ' + key + '.');
    }
    values.set(key, value);
  }
  return values;
}
