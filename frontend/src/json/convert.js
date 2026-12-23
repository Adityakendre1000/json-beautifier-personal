import {Composer, isAlias, isMap, isScalar, isSeq, Parser} from 'yaml'
import {assertSize, bytes, indentation, JsonError, MAX_DEPTH, parse, render} from './parser.js'

const MAX_CONVERSION_CHARS = 30 * 1024 * 1024
const MAX_CELLS = 500_000
const MAX_YAML_BYTES = 2 * 1024 * 1024
const scalar = (kind, raw) => ({kind, raw})
const string = value => scalar('string', JSON.stringify(value))
const entry = (key, value) => ({key, rawKey: JSON.stringify(key), value})

function outputWriter() {
  const chunks = []
  let length = 0
  return {
    write(text) {
      length += text.length
      if (length > MAX_CONVERSION_CHARS) throw new JsonError('Conversion exceeded the output size limit.')
      chunks.push(text)
    },
    finish() {
      return chunks.join('')
    },
  }
}

function toYaml(root, options) {
  const out = outputWriter()
  const requested = indentation(options.indent)
  const indent = requested === '\t' ? '  ' : requested
  const eol = options.eol === 'crlf' ? '\r\n' : '\n'
  const prefixes = Array.from({length: MAX_DEPTH + 1}, (_, index) => indent.repeat(index))
  emit(root, 0)
  out.write(eol)
  return out.finish()

  function quote(value) {
    return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029\ufeff]/g, char =>
      '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))
  }

  function inline(node) {
    if (node.kind === 'string') return quote(JSON.parse(node.raw))
    if (node.raw !== undefined) return node.raw
    if (node.entries?.length === 0) return '{}'
    if (node.items?.length === 0) return '[]'
    return undefined
  }

  function emit(node, depth) {
    const atomic = inline(node)
    if (atomic !== undefined) {
      out.write(prefixes[depth] + atomic)
      return
    }
    const object = node.kind === 'object'
    const children = object ? node.entries : node.items
    for (let index = 0; index < children.length; index++) {
      if (index) out.write(eol)
      const child = children[index]
      const value = object ? child.value : child
      let prefix = '-'
      if (object) {
        const key = quote(child.key)
        prefix = key.length > 1024 ? `? ${key}${eol}${prefixes[depth]}:` : key + ':'
      }
      out.write(prefixes[depth] + prefix)
      const valueText = inline(value)
      if (valueText !== undefined) {
        out.write(' ' + valueText)
      } else {
        out.write(eol)
        emit(value, depth + 1)
      }
    }
  }
}

function yamlToTree(input) {
  if (input.length > MAX_YAML_BYTES || bytes(input) > MAX_YAML_BYTES) throw new JsonError('YAML input is limited to 2 MiB.')

  function fail(message, token) {
    throw new JsonError(message, input, token?.offset ?? token?.range?.[0] ?? 0)
  }

  function* checkTokens() {
    let count = 0
    let nodes = 0
    for (const token of new Parser().parse(input)) {
      if (token.type === 'directive') fail('YAML directives are unsupported. Use a YAML 1.2 document.', token)
      if (token.type === 'document' && ++count > 1) fail('A single YAML document is required.', token)
      guard(token, 0)
      yield token
    }

    function guard(token, depth) {
      if (!token) return
      if (depth > MAX_DEPTH + 1) fail(`YAML nesting is limited to ${MAX_DEPTH} levels.`, token)
      if (++nodes > 250_000) fail('YAML exceeds the token limit.', token)
      if (token.type === 'tag') fail('Explicit YAML tags are unsupported.', token)
      if (token.type === 'alias') fail('YAML aliases are disabled.', token)
      for (const group of [token.start, token.sep, token.end, token.props]) {
        if (Array.isArray(group)) {
          for (const part of group) guard(part, depth)
        } else {
          guard(group, depth)
        }
      }
      guard(token.key, depth + 1)
      guard(token.value, token.type === 'document' ? depth : depth + 1)
      for (const item of token.items ?? []) guard(item, depth)
      if (typeof token.source === 'string' && /^[+-]?0[xo][\da-f]+$/i.test(token.source) && token.source.length > 4096) {
        fail('Hexadecimal and octal YAML numbers are limited to 4,096 characters.', token)
      }
    }
  }

  // Enforce uniqueness with a Set after composition. The composer's
  // built-in duplicate check scans all previous keys for each new key.
  const documents = [...new Composer({schema: 'core', merge: false, uniqueKeys: false, strict: true})
    .compose(checkTokens(), true, input.length)]
  const document = documents[0]
  const error = document?.errors[0] ?? document?.warnings[0]
  if (error) throw new JsonError(error.message, input, error.pos?.[0] ?? 0)

  function convert(node, depth) {
    if (depth > MAX_DEPTH) fail(`YAML nesting is limited to ${MAX_DEPTH} levels.`, node)
    if (!node) return scalar('null', 'null')
    if (isAlias(node) || node.tag) fail('YAML aliases and explicit tags are unsupported.', node)
    if (isMap(node)) {
      const keys = new Set()
      const entries = node.items.map(pair => {
        if (!isScalar(pair.key) || typeof pair.key.value !== 'string') {
          fail('YAML mapping keys must be strings. Quote keys that look like numbers or booleans.', pair.key)
        }
        if (keys.has(pair.key.value)) fail('YAML mapping keys must be unique.', pair.key)
        keys.add(pair.key.value)
        return entry(pair.key.value, convert(pair.value, depth + 1))
      })
      return {kind: 'object', entries}
    }
    if (isSeq(node)) return {kind: 'array', items: node.items.map(item => convert(item, depth + 1))}
    if (node.value === null) return scalar('null', 'null')
    if (typeof node.value === 'string') return string(node.value)
    if (typeof node.value === 'boolean') return scalar('boolean', String(node.value))
    if (typeof node.value === 'number') {
      let number = node.source
      if (node.format === 'HEX' || node.format === 'OCT') {
        number = BigInt(number).toString()
      } else if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(number)) {
        number = number.replace(/^\+/, '').replace(/^(-?)0+(?=\d)/, '$1')
          .replace(/^(-?)\./, (_, sign) => sign + '0.').replace(/\.(?=e|$)/i, '.0')
      } else {
        fail('NaN and infinite YAML values cannot be represented in JSON.', node)
      }
      return scalar('number', number)
    }
    fail('Unsupported YAML scalar.', node)
  }

  return convert(document?.contents, 0)
}

function toCsv(root, options) {
  if (root.kind !== 'array' || !root.items.length || root.items[0].kind !== 'object') {
    throw new JsonError('CSV export requires a nonempty array of objects with matching columns.')
  }
  const keys = root.items[0].entries.map(item => item.key)
  if (!keys.length) throw new JsonError('CSV export requires at least one column.')
  if (keys.length * (root.items.length + 1) > MAX_CELLS) throw new JsonError('CSV is limited to 500,000 cells.')
  let escaped = 0
  const out = outputWriter()
  const eol = options.eol === 'lf' ? '\n' : '\r\n'
  function writeCell(value, untrustedString) {
    if (options.safeCsv !== false && untrustedString && /^[\x00-\x20\ufeff]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(value)) {
      value = "'" + value
      escaped++
    }
    out.write(value === '' || /[,"\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value)
  }
  keys.forEach((key, index) => {
    if (index) out.write(',')
    writeCell(key, true)
  })
  for (const record of root.items) {
    if (record.kind !== 'object' || record.entries.length !== keys.length) {
      throw new JsonError('Every CSV row must be an object with the same columns.')
    }
    const fields = new Map(record.entries.map(({key, value}) => [key, value]))
    if (fields.size !== keys.length || keys.some(key => !fields.has(key))) {
      throw new JsonError('CSV rows require matching, unique columns.')
    }
    out.write(eol)
    keys.forEach((key, index) => {
      if (index) out.write(',')
      const value = fields.get(key)
      if (value.raw === undefined) throw new JsonError('CSV cells cannot contain nested objects or arrays.')
      writeCell(value.kind === 'string' ? JSON.parse(value.raw) : value.raw, value.kind === 'string')
    })
  }
  return {
    output: out.finish(),
    summary: `CSV contains text cells. Reimporting reads every field as a string.${escaped ? ` Added a formula-protection apostrophe to ${escaped} fields.` : ''}`,
  }
}

function fromCsv(input) {
  assertSize(input)
  let position = input.charCodeAt(0) === 0xfeff ? 1 : 0
  let cells = 0
  let headers
  let headerWidth = 0
  let outputChars = 0
  const items = []

  function readCell() {
    if (++cells > MAX_CELLS) throw new JsonError('CSV is limited to 500,000 cells.')
    const start = position
    if (input[position] === '"') {
      position++
      while (position < input.length) {
        const quote = input.indexOf('"', position)
        if (quote < 0) break
        position = quote + 1
        if (input[position] === '"') {
          position++
        } else {
          if (position < input.length && !',\r\n'.includes(input[position])) {
            throw new JsonError('Expected a comma or line break after the quoted cell.', input, position)
          }
          return input.slice(start + 1, quote).replaceAll('""', '"')
        }
      }
      throw new JsonError('Unclosed quoted CSV cell.', input, start)
    }
    while (position < input.length && !',\r\n'.includes(input[position])) {
      if (input[position] === '"') throw new JsonError('Quote the entire CSV cell and double any inner quote.', input, position)
      position++
    }
    return input.slice(start, position)
  }

  if (position === input.length) throw new JsonError('CSV requires a header row.')
  while (position < input.length) {
    const start = position
    const values = [readCell()]
    while (input[position] === ',') {
      position++
      values.push(readCell())
    }
    if (input[position++] === '\r' && input[position] === '\n') position++
    if (!headers) {
      if (new Set(values).size !== values.length) throw new JsonError('CSV header names must be unique.', input, start)
      headers = values.map(key => entry(key))
      headerWidth = headers.reduce((width, header) => width + header.rawKey.length + 2, 0)
    } else {
      if (values.length !== headers.length) throw new JsonError(`Expected ${headers.length} CSV cells in this row.`, input, start)
      outputChars += headerWidth + 3
      if (outputChars > MAX_CONVERSION_CHARS) throw new JsonError('Conversion exceeded the output size limit.', input, start)
      const entries = values.map((value, index) => {
        const cell = string(value)
        outputChars += cell.raw.length
        if (outputChars > MAX_CONVERSION_CHARS) throw new JsonError('Conversion exceeded the output size limit.', input, start)
        return {...headers[index], value: cell}
      })
      items.push({kind: 'object', entries})
    }
  }
  return {kind: 'array', items}
}

export function convert(operation, input, options) {
  if (operation === 'yaml-to-json') {
    const output = render(yamlToTree(input), options)
    return {output, summary: 'Converted YAML 1.2 data. Comments and anchor names are omitted, and numeric notation may be normalized.'}
  }
  if (operation === 'csv-to-json') {
    return {output: render(fromCsv(input), options), summary: 'Used the first row as headers. All cell values are JSON strings.'}
  }
  const {root, warnings, duplicateCount} = parse(input)
  if (operation === 'json-to-yaml') {
    if (duplicateCount) throw new JsonError('YAML mappings require unique keys. Resolve duplicate JSON properties first.')
    return {output: toYaml(root, options), summary: 'Exported YAML 1.2 with quoted strings and exact numeric tokens.', warnings}
  }
  return {...toCsv(root, options), warnings, duplicateCount}
}
