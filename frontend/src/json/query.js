import {JsonError, MAX_DEPTH} from './parser.js'

const MAX_MATCHES = 500
const MAX_DISPLAY_TEXT = 256 * 1024
const MAX_PATH_TEXT = 8 * 1024

export function memberPath(path, key) {
  if (typeof key === 'number') return `${path}[${key}]`
  if (/^[A-Za-z_$][\w$]*$/.test(key)) return `${path}.${key}`
  return `${path}[${JSON.stringify(key)}]`
}

export function forEachChild(node, callback) {
  if (node.kind === 'object') {
    for (const entry of node.entries) callback(entry.value, entry.key, entry.offset)
  } else if (node.kind === 'array') {
    for (let index = 0; index < node.items.length; index++) callback(node.items[index], index)
  }
}

export function readPath(query) {
  if (query.length > MAX_PATH_TEXT || query[0] !== '$') {
    throw new JsonError('A JSONPath starts with $ and may contain at most 8,192 characters.')
  }
  const steps = []
  let position = 1
  const fail = () => {
    throw new JsonError('Expected a property, array index, or wildcard. Filters and scripts are unsupported.', query, position)
  }
  while (position < query.length) {
    if (steps.length >= MAX_DEPTH) throw new JsonError('JSONPath exceeds the nesting limit.')
    if (query[position] === '.') {
      position++
      const recursive = query[position] === '.'
      if (recursive) position++
      if (query[position] === '*') {
        steps.push({wildcard: true, recursive})
        position++
      } else {
        const name = /^[A-Za-z_$][\w$]*/.exec(query.slice(position))?.[0]
        if (!name) fail()
        steps.push({key: name, recursive})
        position += name.length
      }
    } else if (query[position] === '[') {
      position++
      if (query[position] === '*') {
        steps.push({wildcard: true})
        position++
      } else if (query[position] === '"' || query[position] === "'") {
        const quote = query[position++]
        let raw = '"'
        while (position < query.length && query[position] !== quote) {
          const char = query[position++]
          if (char === '\\') {
            const next = query[position++]
            raw += quote === "'" && next === "'" ? "'" : '\\' + (next ?? '')
          } else {
            raw += char === '"' ? '\\"' : char
          }
        }
        if (query[position++] !== quote) fail()
        try {
          steps.push({key: JSON.parse(raw + '"')})
        } catch {
          fail()
        }
      } else {
        const index = /^(0|[1-9][0-9]*)/.exec(query.slice(position))?.[0]
        if (!index || !Number.isSafeInteger(Number(index))) fail()
        steps.push({key: Number(index)})
        position += index.length
      }
      if (query[position++] !== ']') fail()
    } else {
      fail()
    }
  }
  return steps
}

export function queryNodes(root, query, visitor) {
  const steps = readPath(query)
  const seen = new Set()
  let visits = 0
  let pathText = 0
  function walk(node, path, index) {
    if (++visits > 2_000_000 || (pathText += path.length) > 32 * 1024 * 1024) {
      throw new JsonError('JSONPath exceeded the work limit. Narrow the query.')
    }
    if (index === steps.length) {
      if (!seen.has(node.offset)) {
        seen.add(node.offset)
        visitor(node, path, node.offset)
      }
      return
    }
    const step = steps[index]
    forEachChild(node, (child, key) => {
      if (++visits > 2_000_000) throw new JsonError('JSONPath exceeded the work limit. Narrow the query.')
      if (step.recursive || step.wildcard || step.key === key) {
        const nextPath = memberPath(path, key)
        if (step.wildcard || step.key === key) walk(child, nextPath, index + 1)
        if (step.recursive) walk(child, nextPath, index)
      }
    })
  }
  walk(root, '$', 0)
}

function safeRegex(query, caseSensitive) {
  if (query.length > 80) throw new JsonError('Regular expressions are limited to 80 characters.')
  let inClass = false
  let repetitions = 0
  for (let index = 0; index < query.length; index++) {
    const char = query[index]
    if (char === '\\') {
      if (/[0-9kpP]/.test(query[++index] ?? '')) throw new JsonError('Backreferences and property escapes are unsupported.')
    } else if (inClass) {
      if (char === ']') inClass = false
    } else if (char === '[') {
      inClass = true
    } else if ('(){}|'.includes(char) || ('*+?'.includes(char) && ++repetitions > 1)) {
      throw new JsonError('Use character classes, anchors, and at most one quantifier in a regular expression.')
    }
  }
  try {
    return new RegExp(query, caseSensitive ? 'u' : 'iu')
  } catch {
    throw new JsonError('Invalid regular expression.')
  }
}

export function searchNodes(root, query, options, visitor) {
  if (!query) throw new JsonError('Enter a search term.')
  if (query.length > 4096) throw new JsonError('Search terms are limited to 4,096 characters.')
  const regex = options.regex ? safeRegex(query, options.caseSensitive) : null
  const needle = options.caseSensitive ? query : query.toLowerCase()
  let regexCharacters = 0
  let pathText = 0

  function matches(text) {
    if (regex) {
      if (text.length > 1024 || (regexCharacters += text.length) > 128 * 1024) {
        throw new JsonError('Regular-expression search exceeded its text limit. Try literal search.')
      }
      return regex.test(text)
    }
    return (options.caseSensitive ? text : text.toLowerCase()).includes(needle)
  }

  function walk(node, path, key, keyOffset) {
    if ((pathText += path.length) > 32 * 1024 * 1024) throw new JsonError('Search exceeded the path work limit.')
    if (options.keys !== false && typeof key === 'string' && matches(key)) {
      visitor(node, path, keyOffset)
    } else if (options.values !== false && node.raw !== undefined &&
      matches(node.kind === 'string' ? JSON.parse(node.raw) : node.raw)) {
      visitor(node, path, node.offset)
    }
    forEachChild(node, (child, childKey, childKeyOffset) => {
      walk(child, memberPath(path, childKey), childKey, childKeyOffset)
    })
  }

  walk(root, '$')
}

export function collectMatches(input, visit, fullResults = false) {
  if (fullResults) {
    const rows = []
    let length = 0
    visit((node, path) => {
      length += path.length + node.end - node.offset + 2
      if (rows.length >= 100_000 || length > 10 * 1024 * 1024) {
        throw new JsonError('The complete result exceeds the copy limit. Narrow the query.')
      }
      rows.push(path + '\t' + input.slice(node.offset, node.end))
    })
    return {copyText: rows.join('\n'), count: rows.length}
  }
  const matches = []
  let count = 0
  let displayText = 0
  visit((node, path, offset) => {
    count++
    const size = node.end - node.offset + path.length
    if (matches.length >= MAX_MATCHES || displayText >= MAX_DISPLAY_TEXT) return
    const valueLimit = Math.min(4096, MAX_DISPLAY_TEXT - displayText)
    const value = input.slice(node.offset, Math.min(node.end, node.offset + valueLimit))
    const shownPath = path.length > 2048 ? path.slice(0, 2048) + '…' : path
    const clipped = value.length !== node.end - node.offset || path !== shownPath
    displayText += Math.min(size, valueLimit + shownPath.length)
    matches.push({path: shownPath, value, offset, kind: node.kind, clipped})
  })
  return {matches, count, truncated: matches.length !== count || matches.some(match => match.clipped)}
}
