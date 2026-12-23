export const MAX_BYTES = 10 * 1024 * 1024
export const MAX_DEPTH = 128
const MAX_NODES = 1_000_000
const MAX_DIAGNOSTICS = 100
const encoder = new TextEncoder()

export function bytes(text) {
  return encoder.encode(text).length
}

export class JsonError extends Error {
  constructor(message, source = '', offset = 0, end = Math.min(source.length, offset + 1)) {
    super(message)
    this.name = 'JsonError'
    this.offset = offset
    this.end = end
    const lines = source.slice(0, offset).split(/\r\n|\r|\n/)
    this.line = lines.length
    this.column = lines.at(-1).length + 1
  }
}

export function assertSize(input) {
  if (input.length > MAX_BYTES || bytes(input) > MAX_BYTES) {
    throw new JsonError('Documents are limited to 10 MiB.')
  }
}

const numberToken = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y
const whitespace = /[ \r\n\t]*/y
const stringToken = /[^"\\\x00-\x1f]+/y
const hex = /^[\da-fA-F]{4}$/
const diagnosticToken = /"(?:[^"\\\r\n]|\\[^\r\n])*"?|[^\s{}\[\],:"]+|[^]/uy

export function parse(input, {repair = false} = {}) {
  assertSize(input)
  let position = 0
  let nodeCount = 0
  let duplicateCount = 0
  const duplicates = []
  const repairs = []

  function fail(message, offset = position, end) {
    if (end === undefined) {
      diagnosticToken.lastIndex = offset
      end = offset + (diagnosticToken.exec(input)?.[0].length ?? 0)
    }
    throw new JsonError(message, input, offset, end)
  }

  function skip() {
    whitespace.lastIndex = position
    whitespace.test(input)
    position = whitespace.lastIndex
  }

  function readString() {
    const start = position++
    while (position < input.length) {
      stringToken.lastIndex = position
      if (stringToken.test(input)) position = stringToken.lastIndex
      if (input[position] === '"') return input.slice(start, ++position)
      if (position === input.length) break
      if (input[position] !== '\\') fail('Escape control characters inside strings.')
      const escapeOffset = position++
      const escape = input[position++]
      if (escape === 'u') {
        if (!hex.test(input.slice(position, position + 4))) {
          const digits = /^[^"\\\r\n]{0,4}/.exec(input.slice(position, position + 4))[0]
          fail('Expected four hexadecimal digits after \\u.', escapeOffset, position + digits.length)
        }
        position += 4
      } else if (!escape || !'"\\/bfnrt'.includes(escape)) {
        fail('Invalid escape sequence.', escapeOffset, Math.min(input.length, position))
      }
    }
    fail('Unclosed string.', start, input.length)
  }

  function container(kind, offset, depth) {
    const object = kind === 'object'
    const close = object ? '}' : ']'
    const children = []
    const seen = object ? new Set() : undefined
    position++
    skip()
    if (input[position] !== close) {
      while (true) {
        if (object) {
          const keyOffset = position
          if (input[position] !== '"') fail('Expected a double-quoted property name.')
          const rawKey = readString()
          const key = JSON.parse(rawKey)
          if (seen.has(key)) {
            duplicateCount++
            if (duplicates.length < MAX_DIAGNOSTICS) duplicates.push({offset: keyOffset, end: position, key})
          }
          seen.add(key)
          skip()
          if (input[position] !== ':') fail('Expected a colon after the property name.')
          position++
          children.push({key, rawKey, offset: keyOffset, value: readValue(depth + 1)})
        } else {
          children.push(readValue(depth + 1))
        }
        skip()
        if (input[position] === close) break
        if (position === input.length) fail(`Unclosed ${kind}. Expected "${close}".`)
        if (input[position] !== ',') fail(`Expected a comma or "${close}".`)
        const comma = position++
        skip()
        if (input[position] === close) {
          if (!repair) fail('Trailing comma.', comma)
          repairs.push(comma)
          break
        }
      }
    }
    const end = ++position
    return object ? {kind, offset, end, entries: children} : {kind, offset, end, items: children}
  }

  function readValue(depth) {
    skip()
    if (depth > MAX_DEPTH) fail(`JSON nesting is limited to ${MAX_DEPTH} levels.`)
    if (++nodeCount > MAX_NODES) fail(`JSON is limited to ${MAX_NODES.toLocaleString('en-US')} values.`)
    const offset = position
    const char = input[position]
    if (char === '{') return container('object', offset, depth)
    if (char === '[') return container('array', offset, depth)
    let kind
    let raw
    if (char === '"') {
      kind = 'string'
      raw = readString()
    } else if (char === '-' || (char >= '0' && char <= '9')) {
      kind = 'number'
      numberToken.lastIndex = position
      raw = numberToken.exec(input)?.[0]
      if (!raw) fail('Expected a valid JSON number.')
      position += raw.length
      if (/[.eE0-9]/.test(input[position] ?? '')) fail('Invalid JSON number.', offset)
    } else {
      const literal = {t: 'true', f: 'false', n: 'null'}[char]
      if (!literal || !input.startsWith(literal, position)) {
        fail(position === input.length ? 'Expected a JSON value.' : 'Unexpected token. Expected a JSON value.')
      }
      raw = literal
      kind = literal === 'null' ? 'null' : 'boolean'
      position += raw.length
    }
    return {kind, raw, offset, end: position}
  }

  const root = readValue(0)
  skip()
  if (position !== input.length) fail('Unexpected content after the JSON value.')
  const positions = diagnosticPositions(input, duplicates)
  const warnings = duplicates.map(({offset, end, key}, index) => ({
    offset, end,
    ...positions[index],
    message: `Duplicate property ${JSON.stringify(key.length > 80 ? key.slice(0, 80) + '…' : key)}.`,
  }))
  return {root, warnings, duplicateCount, repairs}
}

function diagnosticPositions(input, diagnostics) {
  let index = 0
  let line = 1
  let lineStart = 0
  return diagnostics.map(({offset}) => {
    while (index < offset) {
      const char = input[index++]
      if (char === '\r' || char === '\n') {
        if (char === '\r' && input[index] === '\n') index++
        line++
        lineStart = index
      }
    }
    return {line, column: offset - lineStart + 1}
  })
}

export function indentation(value = 2) {
  if (value === '\t' || value === 'tabs' || value === 'tab') return '\t'
  const width = Number(value)
  if (!Number.isInteger(width) || width < 1 || width > 16) throw new JsonError('Indentation must be 1–16 spaces or a tab.')
  return ' '.repeat(width)
}

export function render(root, options = {}, compact = false) {
  const indent = compact ? '' : indentation(options.indent)
  const eol = options.eol === 'crlf' ? '\r\n' : '\n'
  const chunks = []
  let length = 0
  const prefixes = Array.from({length: MAX_DEPTH + 2}, (_, depth) => indent ? eol + indent.repeat(depth) : '')

  function write(chunk) {
    length += chunk.length
    if (length > MAX_BYTES * 3) throw new JsonError('Formatted output exceeds the 30 MiB character limit. Try less indentation.')
    chunks.push(chunk)
  }

  function format(node, depth) {
    if (depth > MAX_DEPTH) throw new JsonError('Result exceeds the JSON nesting limit.')
    if (node.raw !== undefined) {
      write(node.raw)
      return
    }
    const object = node.kind === 'object'
    write(object ? '{' : '[')
    let children = object ? node.entries : node.items
    if (object && (options.sort === 'asc' || options.sort === 'desc')) {
      const order = options.sort === 'asc' ? 1 : -1
      children = children.slice().sort((a, b) => order * (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    }
    for (let index = 0; index < children.length; index++) {
      const child = children[index]
      if (index) write(',')
      if (indent) write(prefixes[depth + 1])
      if (object) {
        write(child.rawKey)
        write(indent ? ': ' : ':')
      }
      format(object ? child.value : child, depth + 1)
    }
    if (indent && children.length) write(prefixes[depth])
    write(object ? '}' : ']')
  }

  format(root, 0)
  if (!compact && options.trailingNewline) write(eol)
  return chunks.join('')
}

export function statistics(root, input) {
  const result = {
    bytes: bytes(input), characters: 0, lines: 1, objects: 0, arrays: 0,
    keys: 0, strings: 0, numbers: 0, booleans: 0, nulls: 0, depth: 0,
  }
  for (let index = 0; index < input.length; index++) {
    const code = input.codePointAt(index)
    result.characters++
    if (code > 0xffff) index++
    if (code === 13 || (code === 10 && input.charCodeAt(index - 1) !== 13)) result.lines++
  }
  function count(node, depth) {
    result.depth = Math.max(result.depth, depth)
    result[node.kind + 's']++
    if (node.kind === 'array') {
      for (const item of node.items) count(item, depth + 1)
    } else if (node.kind === 'object') {
      result.keys += node.entries.length
      for (const {value} of node.entries) count(value, depth + 1)
    }
  }
  count(root, 0)
  return result
}
