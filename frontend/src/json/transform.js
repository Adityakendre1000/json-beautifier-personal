import {assertSize, bytes, JsonError, MAX_DEPTH, parse, render} from './parser.js'
import {forEachChild, queryNodes, readPath} from './query.js'

const removable = {
  'remove-null': node => node.kind === 'null',
  'remove-empty-string': node => node.kind === 'string' && node.raw === '""',
  'remove-empty-array': node => node.kind === 'array' && !node.items.length,
  'remove-empty-object': node => node.kind === 'object' && !node.entries.length,
}

function objectEntry(key, value) {
  return {key, rawKey: JSON.stringify(key), value}
}

function flatten(root) {
  const entries = []
  const occupied = new Set()
  let pathText = 0
  walk(root, '$')
  return {kind: 'object', entries}

  function walk(node, path) {
    if (path.length > 8192 || (pathText += path.length) > 16 * 1024 * 1024) {
      throw new JsonError('Flattening exceeded the path length limit.')
    }
    if ((node.items?.length ?? node.entries?.length ?? 0) === 0) {
      if (occupied.has(path)) throw new JsonError('Flattening would produce duplicate paths.')
      occupied.add(path)
      entries.push(objectEntry(path, node))
      return
    }
    if (node.kind === 'object') {
      const siblingKeys = new Set()
      for (const {key} of node.entries) {
        if (siblingKeys.has(key)) throw new JsonError('Flattening would produce an ambiguous path from duplicate keys.')
        siblingKeys.add(key)
      }
    }
    forEachChild(node, (child, key) => {
      walk(child, `${path}[${JSON.stringify(key)}]`)
    })
  }
}

function unflatten(root) {
  if (root.kind !== 'object' || root.entries.length === 0) {
    throw new JsonError('Unflatten requires a nonempty object with JSONPath keys.')
  }
  const start = {children: new Map()}
  let branches = 1
  for (const {key, value} of root.entries) {
    const steps = readPath(key)
    let cursor = start
    for (const step of steps) {
      if (step.recursive || step.wildcard) throw new JsonError('Unflatten requires explicit keys and array indexes.')
      if (cursor.value) throw new JsonError('Unflatten found overlapping paths.')
      const kind = typeof step.key === 'number' ? 'array' : 'object'
      if (cursor.kind && cursor.kind !== kind) throw new JsonError('Unflatten cannot mix property names and array indexes at one path.')
      cursor.kind = kind
      if (!cursor.children.has(step.key)) {
        if (++branches > 1_000_000) throw new JsonError('Unflatten would exceed the result size limit.')
        cursor.children.set(step.key, {children: new Map()})
      }
      cursor = cursor.children.get(step.key)
    }
    if (cursor.value || cursor.children.size) throw new JsonError('Unflatten found duplicate or overlapping paths.')
    cursor.value = value
  }

  function build(cursor) {
    if (cursor.value) return cursor.value
    if (cursor.kind === 'object') {
      return {kind: 'object', entries: Array.from(cursor.children, ([key, child]) => objectEntry(key, build(child)))}
    }
    const items = []
    for (let i = 0; i < cursor.children.size; i++) {
      if (!cursor.children.has(i)) throw new JsonError('Unflatten requires contiguous array indexes starting at zero.')
      items.push(build(cursor.children.get(i)))
    }
    return {kind: 'array', items}
  }

  return build(start)
}

function fromLines(input) {
  assertSize(input)
  const delimiter = /\r\n|\r|\n/g
  const documents = []
  const warnings = []
  let duplicateCount = 0
  let start = 0
  let lineNumber = 1
  function add(end) {
    const line = input.slice(start, end)
    if (/^[ \t]*$/.test(line)) return
    try {
      const parsed = parse(line)
      duplicateCount += parsed.duplicateCount
      for (const warning of parsed.warnings) {
        if (warnings.length >= 100) break
        warnings.push({...warning, offset: start + warning.offset, line: lineNumber})
      }
    } catch (error) {
      throw new JsonError(error.message, input, start + (error.offset ?? 0))
    }
    documents.push(line)
  }
  let newline
  while ((newline = delimiter.exec(input))) {
    add(newline.index)
    start = delimiter.lastIndex
    lineNumber++
  }
  add(input.length)
  return {root: parse('[' + documents.join(',') + ']').root, warnings, duplicateCount}
}

export function transform(input, options, query) {
  const action = options.action
  if (action === 'lines-to-array') {
    const {root, warnings, duplicateCount} = fromLines(input)
    return {output: render(root, options), warnings, duplicateCount, summary: `Combined ${root.items.length} JSON Lines records into an array.`}
  }
  const {root, warnings, duplicateCount} = parse(input)
  let output
  let summary
  if (action === 'sort-asc' || action === 'sort-desc') {
    output = render(root, {...options, sort: action.slice(5)})
    summary = 'Sorted object keys recursively.'
  } else if (Object.hasOwn(removable, action)) {
    let removed = 0
    function keep(node) {
      const matches = removable[action](node)
      if (matches) removed++
      return !matches
    }
    function prune(node) {
      if (node.kind === 'array') return {...node, items: node.items.filter(keep).map(prune)}
      if (node.kind === 'object') {
        return {...node, entries: node.entries.filter(entry => keep(entry.value)).map(entry => ({...entry, value: prune(entry.value)}))}
      }
      return node
    }
    output = render(prune(root), options)
    summary = `Removed ${removed} matching child values.`
  } else if (action === 'flatten') {
    output = render(flatten(root), options)
    summary = 'Replaced nested containers with JSONPath keys.'
  } else if (action === 'unflatten') {
    output = render(unflatten(root), options)
    summary = 'Reconstructed nested containers from explicit JSONPath keys.'
  } else if (action === 'extract') {
    const items = []
    let selectedText = 0
    queryNodes(root, query, node => {
      selectedText += node.end - node.offset
      if (items.length >= 100_000 || selectedText > 10 * 1024 * 1024) throw new JsonError('Extracted values exceed the result size limit.')
      items.push(node)
    })
    output = render({kind: 'array', items}, options)
    summary = `Extracted ${items.length} values.`
  } else if (action === 'escape') {
    output = JSON.stringify(input)
    summary = 'Encoded the original document as a JSON string.'
  } else if (action === 'unescape') {
    if (root.kind !== 'string') throw new JsonError('Unescape requires a single JSON string.')
    output = JSON.parse(root.raw)
    summary = 'Decoded the JSON string as text.'
  } else if (action === 'array-to-lines') {
    if (root.kind !== 'array') throw new JsonError('JSON Lines export requires a top-level array.')
    const eol = options.eol === 'crlf' ? '\r\n' : '\n'
    output = root.items.map(item => render(item, options, true)).join(eol)
    if (options.trailingNewline && root.items.length) output += eol
    summary = `Wrote ${root.items.length} JSON Lines records.`
  } else {
    throw new JsonError('Choose a supported transformation.')
  }
  return {output, summary, warnings, duplicateCount, outputBytes: bytes(output)}
}
