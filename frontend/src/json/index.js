import {convert} from './convert.js'
import {diff} from './diff.js'
import {bytes, JsonError, parse, render, statistics} from './parser.js'
import {collectMatches, queryNodes, searchNodes} from './query.js'
import {transform} from './transform.js'

export {bytes, JsonError, MAX_BYTES} from './parser.js'

function repair(input, options) {
  const {repairs, warnings, duplicateCount} = parse(input, {repair: true})
  let output = input
  if (repairs.length) {
    let position = 0
    const chunks = []
    for (const offset of repairs) {
      chunks.push(input.slice(position, offset))
      position = offset + 1
    }
    chunks.push(input.slice(position))
    output = chunks.join('')
  }
  if (options.formatRepair) output = render(parse(output).root, options)
  return {
    output, warnings, duplicateCount, repairs,
    summary: repairs.length ? `Proposed removing ${repairs.length} trailing commas. Input is unchanged.` : 'No trailing commas to repair.',
  }
}

function run({operation, input = '', other = '', query = '', options = {}}) {
  if (operation === 'diff') return diff(input, other, options)
  if (operation === 'transform') return transform(input, options, query)
  if (operation === 'repair') return repair(input, options)
  if (['json-to-yaml', 'yaml-to-json', 'json-to-csv', 'csv-to-json'].includes(operation)) {
    return convert(operation, input, options)
  }
  const {root, warnings, duplicateCount} = parse(input)
  const result = {warnings, duplicateCount}
  switch (operation) {
    case 'beautify':
      result.output = render(root, options)
      break
    case 'minify': {
      result.output = render(root, options, true)
      result.originalBytes = bytes(input)
      result.outputBytes = bytes(result.output)
      result.savedBytes = result.originalBytes - result.outputBytes
      result.percentSaved = (100 * result.savedBytes) / result.originalBytes
      break
    }
    case 'validate':
      result.valid = true
      break
    case 'statistics':
      result.stats = statistics(root, input)
      break
    case 'tree':
      result.tree = root
      break
    case 'jsonpath':
      Object.assign(result, collectMatches(input, visit => queryNodes(root, query, visit), options.fullResults))
      break
    case 'search':
      Object.assign(result, collectMatches(input, visit => searchNodes(root, query, options, visit), options.fullResults))
      break
    default:
      throw new JsonError('Choose a supported JSON operation.')
  }
  return result
}

export function processJob(job) {
  const started = performance.now()
  const result = run(job)
  return {...result, elapsedMs: performance.now() - started}
}
