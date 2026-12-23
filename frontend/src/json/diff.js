import {JsonError, parse, render} from './parser.js'
import {memberPath} from './query.js'

function adjustExponent(exponent, adjustment) {
  const negative = exponent[0] === '-'
  const digits = exponent.replace(/^[+-]?0*/, '') || '0'
  // Short exponents can be adjusted exactly without BigInt. Long exponents
  // need at most a carry or borrow across their decimal digits.
  if (digits.length <= 15) return String(Number(digits) * (negative ? -1 : 1) + adjustment)
  let carry = negative ? -adjustment : adjustment
  const suffix = []
  let index = digits.length
  while (carry && index > 0) {
    const digit = Number(digits[--index]) + carry
    carry = Math.floor(digit / 10)
    suffix.push(String(digit - carry * 10))
  }
  const magnitude = digits.slice(0, index) + suffix.reverse().join('')
  const adjusted = carry > 0 ? String(carry) + magnitude : magnitude.replace(/^0+/, '')
  return (negative ? '-' : '') + adjusted
}

function normalizedNumber(raw) {
  const negative = raw[0] === '-'
  const mantissaStart = negative ? 1 : 0
  const exponentOffset = raw.search(/[eE]/)
  const mantissa = raw.slice(mantissaStart, exponentOffset < 0 ? raw.length : exponentOffset)
  const dot = mantissa.indexOf('.')
  const fraction = dot < 0 ? 0 : mantissa.length - dot - 1
  const coefficient = mantissa.replace('.', '').replace(/^0+/, '')
  if (!coefficient.length) return '0'
  let end = coefficient.length
  while (coefficient[end - 1] === '0') end--
  const exponent = exponentOffset < 0 ? '0' : raw.slice(exponentOffset + 1)
  return (negative ? '-' : '') + coefficient.slice(0, end) + 'e' + adjustExponent(exponent, coefficient.length - end - fraction)
}

const MAX_ROWS = 500
const MAX_SOURCE_EXCERPT = 1500

function collector() {
  const changes = []
  const summary = {added: 0, removed: 0, modified: 0}
  let clipped = false
  function add(type, path, before, after, detail) {
    summary[type]++
    if (changes.length >= MAX_ROWS) return
    function excerpt(value, limit) {
      if (!value || value.length <= limit) return value
      clipped = true
      return value.slice(0, limit) + '…'
    }
    changes.push({
      type, path: excerpt(path, 2048), before: excerpt(before, MAX_SOURCE_EXCERPT),
      after: excerpt(after, MAX_SOURCE_EXCERPT), detail,
    })
  }
  const result = () => ({
    changes,
    summary,
    truncated: clipped || changes.length < summary.added + summary.removed + summary.modified,
  })
  return {add, result, get size() {return changes.length}}
}

function group(node) {
  const entries = new Map()
  for (const entry of node.entries) {
    if (entries.has(entry.key)) entries.get(entry.key).push(entry.value)
    else entries.set(entry.key, [entry.value])
  }
  return entries
}

function structuralDiff(left, right, input, other, options, collect) {
  let pathText = 0
  function compare(a, b, path, detail) {
    if ((pathText += path.length) > 32 * 1024 * 1024) throw new JsonError('Comparison exceeded the path work limit.')
    function record(type, extra) {
      const before = a && collect.size < MAX_ROWS ? input.slice(a.offset, Math.min(a.end, a.offset + MAX_SOURCE_EXCERPT + 1)) : undefined
      const after = b && collect.size < MAX_ROWS ? other.slice(b.offset, Math.min(b.end, b.offset + MAX_SOURCE_EXCERPT + 1)) : undefined
      collect.add(type, path, before, after, extra || detail)
    }
    if (!a || !b) {
      record(a ? 'removed' : 'added')
    } else if (a.kind !== b.kind) {
      record('modified')
    } else if (a.kind === 'object') {
      const leftEntries = group(a)
      const rightEntries = group(b)
      if (options.ignoreKeyOrder === false && a.entries.length === b.entries.length &&
        a.entries.some((entry, index) => entry.key !== b.entries[index].key) &&
        leftEntries.size === rightEntries.size &&
        [...leftEntries].every(([key, values]) => rightEntries.get(key)?.length === values.length)) {
        record('modified', 'Property order changed.')
      }
      for (const key of new Set([...leftEntries.keys(), ...rightEntries.keys()])) {
        const leftValues = leftEntries.get(key) ?? []
        const rightValues = rightEntries.get(key) ?? []
        const size = Math.max(leftValues.length, rightValues.length)
        const childPath = memberPath(path, key)
        for (let index = 0; index < size; index++) {
          compare(leftValues[index], rightValues[index], childPath, size > 1 ? `Property occurrence ${index + 1}` : undefined)
        }
      }
    } else if (a.kind === 'array') {
      for (let index = 0; index < Math.max(a.items.length, b.items.length); index++) {
        compare(a.items[index], b.items[index], memberPath(path, index), detail)
      }
    } else if (a.raw !== b.raw) {
      if (a.kind === 'string' && JSON.parse(a.raw) === JSON.parse(b.raw)) return
      if (a.kind === 'number' && normalizedNumber(a.raw) === normalizedNumber(b.raw)) return
      record('modified')
    }
  }
  compare(left, right, '$')
}

function textDiff(input, other, collect) {
  const left = input.split(/\r\n|\r|\n/, 200_001)
  const right = other.split(/\r\n|\r|\n/, 200_001)
  if (left.length > 200_000 || right.length > 200_000) {
    throw new JsonError('Text comparison is limited to 200,000 lines per document. Try structural comparison.')
  }
  let start = 0
  while (start < left.length && start < right.length && left[start] === right[start]) start++
  let leftEnd = left.length
  let rightEnd = right.length
  while (leftEnd > start && rightEnd > start && left[leftEnd - 1] === right[rightEnd - 1]) {
    leftEnd--
    rightEnd--
  }
  let i = start
  let j = start
  const rows = leftEnd - start
  const columns = rightEnd - start
  if ((rows + 1) * (columns + 1) <= 100_000) {
    // Find unchanged lines inside small edits. For larger changes the linear
    // fallback below pairs changed lines by position.
    const stride = columns + 1
    const shared = new Uint32Array((rows + 1) * stride)
    for (let row = rows - 1; row >= 0; row--) {
      for (let column = columns - 1; column >= 0; column--) {
        const index = row * stride + column
        shared[index] = left[start + row] === right[start + column]
          ? shared[index + stride + 1] + 1
          : Math.max(shared[index + stride], shared[index + 1])
      }
    }
    while (i < leftEnd && j < rightEnd) {
      const index = (i - start) * stride + j - start
      if (left[i] === right[j]) {
        i++
        j++
      } else if (shared[index] === shared[index + stride + 1]) {
        collect.add('modified', `Line ${i + 1} → ${j + 1}`, left[i++], right[j++])
      } else if (shared[index + stride] >= shared[index + 1]) {
        collect.add('removed', `Line ${i + 1}`, left[i++])
      } else {
        collect.add('added', `Line ${j + 1}`, undefined, right[j++])
      }
    }
  } else {
    while (i < leftEnd && j < rightEnd) {
      if (left[i] !== right[j]) collect.add('modified', `Line ${i + 1} → ${j + 1}`, left[i], right[j])
      i++
      j++
    }
  }
  while (i < leftEnd) collect.add('removed', `Line ${i + 1}`, left[i++])
  while (j < rightEnd) collect.add('added', `Line ${j + 1}`, undefined, right[j++])
}

export function diff(input, other, options) {
  const left = parse(input)
  const right = parse(other)
  const collect = collector()
  if (options.mode === 'text') {
    // Compare normalized lines when requested so separate changes remain
    // legible even if the source was originally minified.
    if (options.ignoreWhitespace) {
      textDiff(render(left.root), render(right.root), collect)
    } else {
      textDiff(input, other, collect)
    }
  } else {
    structuralDiff(left.root, right.root, input, other, options, collect)
  }
  return {...collect.result(), warnings: left.warnings, otherWarnings: right.warnings}
}
