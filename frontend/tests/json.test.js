import assert from 'node:assert/strict'
import test from 'node:test'
import {MAX_BYTES, processJob} from '../src/json/index.js'

const job = (operation, input, extras = {}) => processJob({operation, input, ...extras})
const change = (action, input, options = {}) => job('transform', input, {options: {action, ...options}})

test('supports 1–16 space indentation, tabs, LF, CRLF, and a final newline', () => {
  const input = '{"outer":{"inner":[false]}}'
  for (let indent = 1; indent <= 16; indent++) {
    const result = job('beautify', input, {options: {indent}})
    assert.equal(result.output.split('\n')[1], ' '.repeat(indent) + '"outer": {')
    assert.equal(job('minify', result.output).output, input)
  }
  const result = job('beautify', input, {options: {indent: '\t', eol: 'crlf', trailingNewline: true}})
  assert.equal(result.output, '{\r\n\t"outer": {\r\n\t\t"inner": [\r\n\t\t\tfalse\r\n\t\t]\r\n\t}\r\n}\r\n')
  assert.throws(() => job('beautify', input, {options: {indent: 17}}), /Indentation/)
})

test('preserves lexemes, key order, repeated keys, Unicode, and nested empties', () => {
  const input = String.raw`{"10":900719925474099312345,"2":-0,"10":1.0000000000000001e+029,"\u0032":"雪 😀 \\ \" \/  ","empty":[{},[]]}`
  const formatted = job('beautify', input)
  const minified = job('minify', formatted.output)
  assert.equal(minified.output, input)
  assert.equal(formatted.duplicateCount, 2)
  assert.match(formatted.warnings[0].message, /Duplicate property "10"/)
  assert.equal(formatted.warnings[1].offset, input.indexOf(String.raw`"\u0032"`))
  assert.ok(minified.savedBytes > 0)
  assert.ok(minified.percentSaved > 0)
  assert.equal(job('beautify', '{"items":[],"data":{}}').output, '{\n  "items": [],\n  "data": {}\n}')
})

test('sorts nested keys lexically and keeps the order of repeated properties', () => {
  const input = '{"2":null,"10":{"z":1,"a":2},"2":false}'
  assert.equal(job('minify', change('sort-asc', input).output).output, '{"10":{"a":2,"z":1},"2":null,"2":false}')
  assert.equal(job('minify', change('sort-desc', input).output).output, '{"2":null,"2":false,"10":{"z":1,"a":2}}')
})

test('strict validation reports locations and malformed constructs', () => {
  const errorCases = [
    ['{\r\n  "a": 1\r\n  "b": 2}', /Expected a comma/, 3, 3],
    ['[1,]', /Trailing comma/, 1, 3],
    ['[1', /Unclosed array/],
    ['"unfinished', /Unclosed string/],
    [String.raw`"\q"`, /Invalid escape/],
    [String.raw`"\u123"`, /hexadecimal/],
    ['{name:1}', /double-quoted property/],
    ['true false', /Unexpected content/],
    ['[01]', /Invalid JSON number/],
    ['1e', /Invalid JSON number/],
    ['[]\u00a0', /Unexpected content/],
  ]
  for (const [input, message, line, column] of errorCases) {
    assert.throws(() => job('validate', input), error => {
      assert.match(error.message, message)
      if (line) assert.equal(error.line, line)
      if (column) assert.equal(error.column, column)
      return true
    })
  }
  assert.equal(job('validate', 'null').valid, true)
})

test('limits nesting and bytes while handling moderate inputs', () => {
  const deep = depth => '['.repeat(depth) + '0' + ']'.repeat(depth)
  assert.equal(job('validate', deep(128)).valid, true)
  assert.throws(() => job('validate', deep(129)), /nesting/)
  assert.throws(() => job('validate', '"' + 'é'.repeat(MAX_BYTES / 2) + '"'), /10 MiB/)
  const rows = JSON.stringify(Array.from({length: 5000}, (_, i) => ({i, label: 'é', field: 'x'.repeat(100)})))
  assert.equal(job('minify', job('beautify', rows).output).output, rows)
})

test('repair proposes only trailing comma deletions and keeps source tokens', () => {
  const input = '{"a":[1,2,],"comma":",",}'
  const result = job('repair', input)
  assert.deepEqual(result.repairs, [9, 23])
  assert.equal(result.output, '{"a":[1,2],"comma":","}')
  assert.throws(() => job('repair', '{"a":1 "b":2}'), /Expected a comma/)
})

test('tree carries source offsets and statistics count UTF-8 separately', () => {
  const input = '{\r\n"emoji":"👋","data":[1,false,null,{},[]]\r\n}'
  const tree = job('tree', input).tree
  assert.equal(tree.entries[0].value.raw, '"👋"')
  assert.equal(input.slice(tree.entries[1].value.offset, tree.entries[1].value.end), '[1,false,null,{},[]]')
  assert.deepEqual(job('statistics', input).stats, {
    bytes: Buffer.byteLength(input), characters: Array.from(input).length, lines: 3, objects: 2,
    arrays: 2, keys: 2, strings: 1, numbers: 1, booleans: 1, nulls: 1, depth: 2,
  })
})

test('JSONPath supports rooted members, brackets, wildcards, recursive descent, and duplicate matches', () => {
  const input = '{"team":[{"name":"Ada"},{"name":"Grace"}],"a.b":{"name":"Lin"},"name":"One","name":"Two"}'
  assert.deepEqual(job('jsonpath', input, {query: '$.team[*].name'}).matches.map(match => match.value), ['"Ada"', '"Grace"'])
  assert.deepEqual(job('jsonpath', input, {query: "$['a.b'].name"}).matches.map(match => match.path), ['$["a.b"].name'])
  assert.equal(job('jsonpath', input, {query: '$..name'}).count, 5)
  assert.equal(job('jsonpath', input, {query: '$.team[0].name'}).count, 1)
  assert.equal(job('jsonpath', input, {query: '$.team[9]'}).count, 0)
  assert.throws(() => job('jsonpath', input, {query: '$.team[?(@.name)]'}), /unsupported/)
})

test('JSONPath previews are capped and full results can be copied separately', () => {
  const input = JSON.stringify(Array.from({length: 600}, (_, index) => index))
  const preview = job('jsonpath', input, {query: '$[*]'})
  assert.equal(preview.matches.length, 500)
  assert.equal(preview.count, 600)
  assert.equal(preview.truncated, true)
  const exported = job('jsonpath', input, {query: '$[*]', options: {fullResults: true}})
  assert.equal(exported.copyText.split('\n').length, 600)
  assert.match(exported.copyText, /\$\[599\]\t599$/)
})

test('search supports key and value targeting with bounded regex syntax', () => {
  const input = '{"Name":"Ada","other":"ada","names":["X"]}'
  assert.equal(job('search', input, {query: 'name', options: {values: false}}).count, 2)
  assert.equal(job('search', input, {query: 'name', options: {values: false, caseSensitive: true}}).count, 1)
  assert.equal(job('search', input, {query: '^[Aa]da$', options: {keys: false, regex: true}}).count, 2)
  assert.throws(() => job('search', input, {query: '(Ada)', options: {regex: true}}), /at most one quantifier/)
  assert.throws(() => job('search', JSON.stringify('x'.repeat(1025)), {query: 'x', options: {regex: true}}), /text limit/)
})

test('structural diff preserves array order, duplicate occurrences, and exact numeric comparisons', () => {
  const left = '{"x":1000000000000000000000,"y":[1,2],"dup":7,"dup":8,"removed":true}'
  const right = '{"y":[2,1],"x":1e21,"dup":7,"dup":9,"added":false}'
  const result = job('diff', left, {other: right})
  assert.deepEqual(result.summary, {added: 1, removed: 1, modified: 3})
  assert.deepEqual(result.changes.filter(change => change.type === 'modified').map(change => change.path), ['$.y[0]', '$.y[1]', '$.dup'])
  assert.equal(job('diff', '10e9999999999999999', {other: '1e10000000000000000'}).summary.modified, 0)
  assert.equal(job('diff', '1.1e-9999999999999999', {other: '11e-10000000000000000'}).summary.modified, 0)
  assert.equal(job('diff', '9007199254740992', {other: '9007199254740993'}).summary.modified, 1)
  assert.equal(job('diff', '{"a":1,"b":2}', {other: '{"b":2,"a":1}', options: {ignoreKeyOrder: false}}).summary.modified, 1)
})

test('textual diff compares raw lines and can ignore whitespace', () => {
  const input = '[\n  1,\n  2\n]'
  const other = '[1,2]'
  assert.ok(job('diff', input, {other, options: {mode: 'text'}}).changes.length)
  assert.deepEqual(job('diff', input, {other, options: {mode: 'text', ignoreWhitespace: true}}).changes, [])
})

test('transforms remove only selected child values and keep the root', () => {
  const input = '{"a":null,"b":"","c":[],"d":{},"e":[null,0,""],"f":{"g":null}}'
  const result = change('remove-null', input)
  assert.match(result.summary, /Removed 3/)
  assert.deepEqual(JSON.parse(result.output), {b: '', c: [], d: {}, e: [0, ''], f: {}})
  assert.equal(JSON.parse(change('remove-empty-string', input).output).e.length, 2)
  assert.equal(Object.hasOwn(JSON.parse(change('remove-empty-array', input).output), 'c'), false)
  assert.equal(Object.hasOwn(JSON.parse(change('remove-empty-object', input).output), 'd'), false)
  assert.equal(change('remove-null', 'null').output, 'null')
})

test('flatten and unflatten are reversible, preserve special data keys, and reject ambiguity', () => {
  const input = '{"a.b":[{},[]],"__proto__":{"constructor":{"prototype":"data"}},"a":{"b":1},"0":"zero"}'
  const flat = change('flatten', input).output
  assert.match(flat, /__proto__/)
  assert.equal(job('minify', change('unflatten', flat).output).output, input)
  assert.equal(change('unflatten', change('flatten', '{}').output).output, '{}')
  assert.equal(change('unflatten', change('flatten', '123').output).output, '123')
  assert.throws(() => change('flatten', '{"a":1,"a":2}'), /ambiguous/)
  assert.throws(() => change('unflatten', '{"$.a":1,"$.a.b":2}'), /overlapping paths/)
  assert.throws(() => change('unflatten', '{"$[3]":1}'), /contiguous/)
})

test('extract, escape, and unescape preserve exact source values', () => {
  const input = '{\r\n"a":["👋",1.0010000000000001]\r\n}'
  assert.equal(change('unescape', change('escape', input).output).output, input)
  const result = job('transform', input, {query: '$.a[*]', options: {action: 'extract'}})
  assert.equal(job('minify', result.output).output, '["👋",1.0010000000000001]')
})

test('JSON Lines converts records without numeric or duplicate-key loss', () => {
  const lines = '  {"x":9007199254740993,"x":2}\r\n\r\n["é",null]\r\nfalse'
  const result = change('lines-to-array', lines)
  assert.equal(result.duplicateCount, 1)
  assert.equal(job('minify', result.output).output, '[{"x":9007199254740993,"x":2},["é",null],false]')
  assert.equal(change('array-to-lines', result.output, {eol: 'crlf', trailingNewline: true}).output,
    '{"x":9007199254740993,"x":2}\r\n["é",null]\r\nfalse\r\n')
  assert.throws(() => change('lines-to-array', '{}\n [1,]'), error => error.line === 2 && error.column === 4)
})

test('YAML round trips precision, empty types, Unicode, and long keys', () => {
  const key = 'long'.repeat(300)
  const input = `{"${key}":1,"bool-like":"yes","values":[{},[],0.0000000000000001e+93,9007199254740993,"👋"],"__proto__":"data"}`
  const yaml = job('json-to-yaml', input)
  const back = job('yaml-to-json', yaml.output)
  assert.equal(job('minify', back.output).output, input)
  assert.equal(job('minify', job('yaml-to-json', 'values: [+2, .25, -0, 02, 0x80, 2e999]').output).output,
    '{"values":[2,0.25,-0,2,128,2e999]}')
})

test('YAML rejects tags, aliases, deep nesting, duplicate and non-string keys', () => {
  assert.throws(() => job('yaml-to-json', 'value: !!str data'), /tags/)
  assert.throws(() => job('yaml-to-json', 'value: &a ["item"]\nreference: *a'), /aliases/)
  assert.throws(() => job('yaml-to-json', 'a: 1\na: 2'), /unique/)
  assert.throws(() => job('yaml-to-json', '1: data'), /keys must be strings/)
  assert.throws(() => job('yaml-to-json', '['.repeat(140) + '0' + ']'.repeat(140)), /nesting/)
  assert.throws(() => job('yaml-to-json', '---\na\n---\nb'), /single YAML document/)
  assert.throws(() => job('json-to-yaml', '{"a":1,"a":2}'), /unique keys/)
})

test('CSV preserves quotes, embedded line endings, column order, and exact numbers as strings', () => {
  const input = String.raw`[{"x":"first,\"second\"\r\nthird","y":9007199254740993},{"y":true,"x":""}]`
  const exported = job('json-to-csv', input).output
  assert.equal(exported, 'x,y\r\n"first,""second""\r\nthird",9007199254740993\r\n"",true')
  assert.deepEqual(JSON.parse(job('csv-to-json', exported).output), [
    {x: 'first,"second"\r\nthird', y: '9007199254740993'},
    {x: '', y: 'true'},
  ])
  assert.throws(() => job('json-to-csv', '[{"x":[]}]'), /nested/)
  assert.throws(() => job('csv-to-json', 'a,a\n1,2'), /unique/)
  assert.throws(() => job('csv-to-json', 'a,b\n1'), /Expected 2 CSV cells/)
})

test('spreadsheet formula protection applies to string values and headers', () => {
  const input = '[{"=field":"=1+1","neg":-3,"text":" -example"}]'
  assert.equal(job('json-to-csv', input).output, "'=field,neg,text\r\n'=1+1,-3,' -example")
  assert.equal(job('json-to-csv', input, {options: {safeCsv: false}}).output, '=field,neg,text\r\n=1+1,-3, -example')
})
