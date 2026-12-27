// The parts of seeded-defects-real-run.mjs that only look at what a run left behind:
// reading the case's graders, applying them, and deciding whether the run's defect scores
// mean anything. No process, no filesystem, so test/seeded-defects-grading.test.mjs can
// check them without a model call.

export function frontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  return m ? { head: m[1], body: m[2] } : { head: '', body: text }
}

export function scalar(head, key) {
  const m = head.match(new RegExp('^' + key + ':\\s*(.*)$', 'm'))
  if (!m) return undefined
  const v = m[1].trim()
  // YAML single quotes: backslashes are literal, '' is one quote.
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'")
  return v
}

export function parseGrader(file, text) {
  const { head } = frontmatter(text)
  const type = scalar(head, 'type')
  const g = { name: file.replace(/\.md$/, ''), type }
  if (type === 'regex') {
    g.pattern = new RegExp(scalar(head, 'pattern'), (scalar(head, 'flags') || '') + 'g')
    g.target = scalar(head, 'target') === 'trace' ? 'trace' : head.match(/^\s+path:\s*(.+)$/m)[1].trim()
    // As plugin eval reads it: absent is "contains", `not_contains` requires
    // absence, `count:N` exactly N matches.
    g.match = scalar(head, 'match') || 'contains'
    if (!/^(contains|not_contains|count:\d+)$/.test(g.match)) {
      throw new Error(file + ': regex match ' + g.match + ' is not supported by this script')
    }
  } else if (type === 'file_exists') {
    g.path = scalar(head, 'path')
  } else if (type === 'tool_used') {
    g.tool = scalar(head, 'tool')
    g.inputMatch = new RegExp(scalar(head, 'input_match') || '')
  } else {
    throw new Error(file + ': grader type ' + type + ' is not supported by this script')
  }
  return g
}

// `readFile` answers a workspace path's text, or null when there is no such file. A
// missing file fails every grader of it: `not_contains` holds for no text at all, which
// would read as "no decoy confirmed".
export function grade(g, { readFile, traceText, toolUses }) {
  if (g.type === 'file_exists') {
    const ok = readFile(g.path) !== null
    return { ok, why: g.path + (ok ? ' exists' : ' is missing') }
  }
  if (g.type === 'tool_used') {
    const calls = toolUses.filter(t => t.name === g.tool && g.inputMatch.test(JSON.stringify(t.input)))
    return { ok: calls.length > 0, why: g.tool + ' called ' + calls.length + 'x with matching input' }
  }
  const text = g.target === 'trace' ? traceText : readFile(g.target)
  if (text === null) return { ok: false, missing: true, why: g.target + ' is missing' }
  const found = (text.match(g.pattern) || []).length
  const ok = g.match === 'not_contains' ? found === 0
    : g.match.startsWith('count:') ? found === Number(g.match.slice(6))
      : found > 0
  return { ok, why: found + ' matches in ' + g.target + (g.match === 'contains' ? '' : ', want ' + g.match) }
}

// Decoys the report confirms. A grader with no report to read failed too, but found none.
export const decoysConfirmed = results =>
  results.filter(r => r.name.startsWith('no-decoy-') && !r.ok && !r.missing).length

const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v)

// The last finished review among the workflows' output files. Each holds one JSON object
// with what the script returned under `result`. null when none can be read.
export function reviewResult(taskOutputs) {
  return taskOutputs.flatMap(text => {
    try {
      const { result } = JSON.parse(text)
      return isObject(result) && result.ok === true && isObject(result.coverage) && isObject(result.verification) ? [result] : []
    } catch {
      return []
    }
  }).pop() ?? null
}

const ROLES = ['planner', 'reviewer', 'verifier', 'reporter']

// Whether every review the session started set `key` (model or effort) to `value` for each
// role. The prompt only asks for it, and a call without the argument runs the agents' own.
export function ranWith(toolUses, key, value) {
  const calls = toolUses.filter(t => t.name === 'Workflow' && t.input?.name === 'review-kit:review')
  return calls.length > 0 && calls.every(({ input }) => {
    let args = input.args
    if (typeof args === 'string') {
      try { args = JSON.parse(args) } catch { return false }
    }
    const given = args?.[key]
    return given === value || (isObject(given) && ROLES.every(role => given[role] === value))
  })
}

// Why a run's found-* and no-decoy-* results do not measure the workflow, one line each;
// empty when they do.
export function scoreProblems({ claudeFailed, results, review, model, effort, toolUses }) {
  const passed = name => !!results.find(r => r.name === name)?.ok
  const problems = []
  if (claudeFailed) problems.push('claude did not finish cleanly')
  if (!passed('workflow-completed')) problems.push('workflow-completed failed')
  if (!passed('report-written')) problems.push('there is no report to grade')
  if (passed('workflow-completed') && !review) {
    problems.push('the workflow\'s result could not be read, so lost reviewers or verifiers would go unseen')
  }
  if (review?.coverage.blocked) problems.push(review.coverage.blocked + ' reviewer(s) failed, so their pairs went unread')
  if (review?.verification.failed) problems.push(review.verification.failed + ' finding(s) went unverified because the verifier failed')
  for (const [key, value] of Object.entries({ model, effort })) {
    if (value && !ranWith(toolUses, key, value)) problems.push('the workflow was not called with ' + key + ' "' + value + '" for every role')
  }
  return problems
}
