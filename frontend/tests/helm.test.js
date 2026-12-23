import assert from 'node:assert/strict';
import test from 'node:test';
import { helmManifest, helmValues, importedHelmValues, previewHelmJson, readHelmTemplate } from '../src/json/helm.js';
import { parse } from '../src/json/parser.js';

test('substitutes bare and quoted values while preserving source numbers and escapes', () => {
  const source = '{"big":9007199254740993,"a":{{ DB_HOST }},"b":"user:{{ .Values.db.password }}@{{DB_HOST}}"}';
  const template = readHelmTemplate(source);
  const password = 'quote" backslash\\\nline $& {{ DB_HOST }}';
  const variables = new Map([
    ['DB_HOST', { value: 'local.test', private: false }],
    ['db.password', { value: password, private: true }],
  ]);
  assert.deepEqual(template.names, ['DB_HOST', 'db.password']);
  const masked = previewHelmJson(template, variables);
  assert.deepEqual(masked.missing, []);
  assert.equal(JSON.parse(masked.output).b, 'user:••••••@local.test');
  const revealed = previewHelmJson(template, variables, true).output;
  assert.match(revealed, /9007199254740993/);
  assert.equal(JSON.parse(revealed).b, 'user:' + password + '@local.test');
  assert.equal(JSON.parse(revealed).a, 'local.test');
});

test('reports missing variables and never embeds table values in Helm chart files', () => {
  const template = readHelmTemplate('{"host":"{{ HOST }}","token":{{ TOKEN }}}');
  const variables = new Map([['HOST', { value: 'local.test', private: false }]]);
  assert.deepEqual(previewHelmJson(template, variables).missing, ['TOKEN']);
  assert.match(previewHelmJson(template, variables).output, /\{\{ TOKEN \}\}/);
  variables.set('TOKEN', { value: 'synthetic-fixture', private: true });
  const manifest = helmManifest(template, variables, 'app-config');
  assert.equal(manifest.filename, 'secret.yaml');
  assert.match(manifest.text, /kind: Secret\n/);
  assert.match(manifest.text, /stringData:/);
  assert.match(manifest.text, /toRawJson/);
  assert.doesNotMatch(manifest.text + helmValues(template, variables), /synthetic-fixture|local\.test/);
  assert.match(helmValues(template, variables, true), /synthetic-fixture/);
  variables.get('TOKEN').private = false;
  assert.equal(helmManifest(template, variables, 'app-config').filename, 'configmap.yaml');
});

test('accepts static JSON and rejects placeholders in keys and invalid Helm object names', () => {
  const template = readHelmTemplate('{"fixed":"{{ literal text }}"}');
  assert.equal(helmManifest(template, new Map(), 'app').filename, 'configmap.yaml');
  assert.match(helmManifest(template, new Map(), 'app').text, /\{\{ print /);
  assert.throws(() => helmManifest(template, new Map(), '-invalid'), /resource name/);
  assert.throws(() => readHelmTemplate('{"{{ KEY }}":1}'), /property names/i);
  assert.throws(() => readHelmTemplate('{ {{KEY}}:1}'), /property names/i);
});

test('imports matching flat and nested string values without coercing types', () => {
  const template = readHelmTemplate('["{{ host }}","{{ .Values.db.password }}","{{ constructor.name }}"]');
  assert.deepEqual([...importedHelmValues(template, '{"host":"local","db":{"password":"sample"}}')], [
    ['host', 'local'], ['db.password', 'sample'],
  ]);
  assert.deepEqual([...importedHelmValues(template, '{"workbench":{"variables":{"db.password":"sample"}}}')], [
    ['db.password', 'sample'],
  ]);
  assert.throws(() => importedHelmValues(template, '{"host":123}'), /must be strings/);
});

test('diagnostics identify invalid token, escape, comma, and EOF ranges', () => {
  const cases = [
    ['{"key": nope}', 'nope'],
    ['{"a": 01}', '01'],
    ['{"a":"\\q"}', '\\q'],
    ['{"a":1,}', ','],
    ['{"a":', ''],
  ];
  for (const [source, token] of cases) {
    assert.throws(() => parse(source), error => source.slice(error.offset, error.end) === token);
  }
  const source = '{"item":1,"item":2}';
  const [warning] = parse(source).warnings;
  assert.equal(source.slice(warning.offset, warning.end), '"item"');
});
