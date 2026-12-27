// Attribution over parsed transcripts: per-call tokens, per-action split, result carry,
// categories, prompts and per-session totals. Pure: no filesystem, no output.

import { isMessageId } from './transcript.mjs'

// Relative price weights (input, cache write, one-hour cache write, cache read, output), each
// relative to the input price of the call's own model. Relative, not dollars. The ratios are
// the same for every model but for cache reads: `crByModel` lists the models whose reads cost
// less than `cr`. From the Claude API's pricing page, checked 2026-12-27.
export const DEFAULT_WEIGHTS = Object.freeze({
  in: 1, cw: 1.25, cw1h: 2, cr: 0.1, out: 5,
  crByModel: Object.freeze({
    'claude-opus-5-5': 0.05, 'claude-opus-5-6': 0.05, 'claude-sonnet-5-5': 0.05, 'claude-sonnet-5-6': 0.05,
    'claude-fable-5-1': 0.025, 'claude-fable-5-2': 0.025, 'claude-mythos-5-1': 0.025, 'claude-mythos-5-2': 0.025,
  }),
})

// Tool results are estimated, not counted: characters / 3.5, and a fixed size per image.
export const CHARS_PER_TOKEN = 3.5
export const IMAGE_TOKENS = 1600

export const REPLY = '(reply / thinking)'
export const CATEGORIES = ['read/search', 'edit', 'build/test/wait', 'git', 'subagent', 'reply', 'other']

// A model ID as a provider writes it (`us.anthropic.claude-opus-5-6-v1:0`, `claude-opus-5-6[1m]`)
// holds the plain one. A digit after it makes it another model (`claude-opus-5-60`).
function cacheReadWeight(w, model) {
  for (const [id, cr] of Object.entries((model && w.crByModel) || {})) {
    const at = model.indexOf(id)
    if (at >= 0 && !/\d/.test(model[at + id.length] ?? '')) return cr
  }
  return w.cr
}

// Weights without `cw1h` or `crByModel` (--weights) apply to every cache write and model.
export function costEq(t, w = DEFAULT_WEIGHTS, model = null) {
  const cw1h = t.cw1h ?? 0
  return t.in * w.in + (t.cw - cw1h) * w.cw + cw1h * (w.cw1h ?? w.cw) + t.cr * cacheReadWeight(w, model) + t.out * w.out
}

// The weights depend on each call's model, so calls are weighted one by one, not summed first.
const costOf = (calls, weights) => calls.reduce((n, c) => n + costEq(c.usage, weights, c.model), 0)

export function sumUsage(usages) {
  const t = { calls: 0, in: 0, cw: 0, cr: 0, out: 0, total: 0 }
  for (const u of usages) {
    t.calls++
    t.in += u.in
    t.cw += u.cw
    t.cr += u.cr
    t.out += u.out
  }
  t.total = t.in + t.cw + t.cr + t.out
  return t
}

const contextOf = u => u.in + u.cw + u.cr

export function estimateTokens(result) {
  return result ? result.chars / CHARS_PER_TOKEN + result.images * IMAGE_TOKENS : 0
}

// ---------------------------------------------------------------------------------------
// Shell commands

// These run on whole commands taken from transcripts, so they must not backtrack
// exponentially: each piece of a word starts with a different character (an unpaired quote
// is a plain one), and assignments are separated by whitespace, so there is one way to
// read any command.
const QUOTED = String.raw`"[^"]*"|'[^']*'`
// `$( … )`, with quoted text and two more levels of parentheses inside it.
const group = inner => String.raw`\((?:${QUOTED}|[^()"']${inner && `|${inner}`})*\)`
const SUBSTITUTION = String.raw`\$${group(group(group('')))}`
const PIECE = String.raw`(?:${QUOTED}|${SUBSTITUTION}|"(?![^"]*")|'(?![^']*')|\$(?!\()|[^\s;&|"'$])`
const WORD = `${PIECE}+`
const ASSIGN = String.raw`[A-Za-z_]\w*=${PIECE}*`
const PREFIXES = [
  new RegExp(String.raw`^(?:cd|pushd|Set-Location|sl)\s+${WORD}\s*(?:&&|;|\n)\s*`, 'i'),
  new RegExp(String.raw`^export\s+${ASSIGN}(?:\s+${ASSIGN})*\s*(?:&&|;|\n)\s*`),
  new RegExp(String.raw`^\$(?:env:)?\w+\s*=\s*${WORD}\s*(?:;|\n)\s*`, 'i'),
  /^\$\w+\s*=\s*/,
  new RegExp(String.raw`^${ASSIGN}(?:\s+${ASSIGN})*\s*(?:&&|;|\n)\s*`),
  new RegExp(String.raw`^(?:${ASSIGN}\s+)+`),
  /^&\s+/,
  /^\(\s*/,
]

// Enough of a command to find its first words; the rest can be a heredoc of any size.
const MAX_COMMAND = 100_000

// Strips leading comments, `cd x &&`, `export VAR=x &&`, `VAR=x &&`, `$env:VAR=x;`,
// `VAR=x cmd`, and PowerShell's `$v = x;`, `$v = ` and `&`, then splits the rest into words up to the first pipe
// or separator. A `for` loop is classified by the command in its body.
export function normalizeCommand(command) {
  let c = String(command || '').slice(0, MAX_COMMAND).replace(/\\\r?\n/g, ' ').replace(/^(?:\s*#[^\n]*\n)+/, '').trim()
  for (let changed = true; changed;) {
    changed = false
    for (const p of PREFIXES) {
      const next = c.replace(p, '')
      if (next !== c) {
        c = next.trim()
        changed = true
      }
    }
  }
  const words = []
  const re = /"([^"]*)"|'([^']*)'|(\d*[<>]+&?\d*|\|\||&&|[|;&\n]|[^\s|;&<>"']+)/g
  for (let m; (m = re.exec(c));) {
    const w = m[1] ?? m[2] ?? m[3]
    if (m[3] && /^(?:\|\||&&|[|;&\n])$/.test(m[3])) break
    words.push(w)
  }
  const loop = words[0] === 'for' && /\bdo\s+([\s\S]*)/.exec(c)
  if (loop) return normalizeCommand(loop[1])
  const head = (words[0] || '').replace(/^.*[\\/]/, '').replace(/\.(?:exe|bat|cmd|sh)$/i, '')
  return { head, args: words.slice(1), text: c }
}

function gitSubcommand(args) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-C' || args[i] === '-c') i++
    else if (!args[i].startsWith('-')) return args[i]
  }
  return ''
}

// `:app:core:test` and `core:test` -> `:*:test`, so modules do not split one action.
const collapseTask = t => t.replace(/^:?(?:[\w.-]+:)+/, ':*:')

// Options whose value is the next argument, which would read as a task.
const GRADLE_VALUE_OPTIONS = new Set([
  '--tests', '-x', '--exclude-task', '-p', '--project-dir', '-b', '--build-file', '-c', '--settings-file',
  '-I', '--init-script', '-g', '--gradle-user-home', '--include-build', '--project-cache-dir', '--max-workers',
  '--console', '--warning-mode', '--priority', '-F', '--dependency-verification', '-M', '--write-verification-metadata',
  '--task', '--configuration', '--dependency',
])

function gradleTasks(args) {
  const tasks = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (/^\d*[<>]/.test(a)) break
    if (GRADLE_VALUE_OPTIONS.has(a)) i++
    else if (!a.startsWith('-') && !a.includes('=')) tasks.push(collapseTask(a))
    if (tasks.length === 2) break
  }
  return tasks.join(' ')
}

// `-i`, alone or bundled after switches that take no value (`-pi`, `-ni`). One that takes a
// value ends the bundle: the `i` in perl's `-Mstrict` or `-Ilib` is part of the value.
const IN_PLACE = { sed: /^(?:-[nrEsuzb]*i|--in-place(?:=|$))/, perl: /^-[acflnpsStTuUwWX\d]*i/ }
const editsInPlace = (head, args) => Object.hasOwn(IN_PLACE, head) && args.some(a => IN_PLACE[head].test(a))

export function commandKey(command) {
  const { head, args } = normalizeCommand(command)
  const h = head.toLowerCase()
  if (h === 'git') return ['git', gitSubcommand(args)].filter(Boolean).join(' ')
  if (h === 'gradlew' || h === 'gradle') return [h, gradleTasks(args)].filter(Boolean).join(' ')
  if (['npm', 'pnpm', 'yarn'].includes(h) && args[0] && !args[0].startsWith('-')) return `${h} ${args[0]}`
  if (editsInPlace(h, args)) return `${h} -i`
  return head || '(empty)'
}

const SHELLS = new Set(['Bash', 'PowerShell'])

export function actionKey(tu) {
  const i = tu.input || {}
  if (SHELLS.has(tu.name)) return `${tu.name}: ${commandKey(i.command)}`
  if (tu.name === 'Agent' || tu.name === 'Task') return `Agent(${i.subagent_type || 'general-purpose'})`
  if (tu.name === 'Skill' && typeof i.skill === 'string') return `Skill(${i.skill})`
  return tu.name
}

// ---------------------------------------------------------------------------------------
// Categories

const TOOL_CATEGORY = {
  Edit: 'edit', MultiEdit: 'edit', Write: 'edit', NotebookEdit: 'edit',
  Read: 'read/search', Grep: 'read/search', Glob: 'read/search', LS: 'read/search', LSP: 'read/search',
  Agent: 'subagent', Task: 'subagent', Workflow: 'subagent',
}
const READ_COMMANDS = new Set([
  'cat', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'head', 'tail', 'find', 'fd', 'ls', 'dir', 'tree',
  'wc', 'less', 'more', 'tr', 'sort', 'uniq', 'cut', 'od', 'xxd', 'sed', 'awk', 'jq', 'file', 'stat', 'diff', 'type', 'findstr',
  'get-content', 'gc', 'select-string', 'sls', 'get-childitem', 'gci', 'get-item', 'test-path',
])
const BUILD_COMMANDS = new Set([
  'gradle', 'gradlew', 'mvn', 'mvnw', 'npm', 'npx', 'pnpm', 'yarn', 'cargo', 'go', 'make',
  'cmake', 'dotnet', 'pytest', 'tox', 'sbt', 'ant', 'docker', 'kotlinc', 'javac', 'java',
  'timeout', 'until', 'while', 'sleep', 'wsl', 'start-sleep', 'wait-process',
])
const EDIT_COMMANDS = new Set([
  'rm', 'mv', 'cp', 'mkdir', 'touch',
  'set-content', 'add-content', 'out-file', 'new-item', 'remove-item', 'move-item', 'copy-item',
])

// A heredoc whose output goes to a file: `cat > f <<EOF`, `cat <<'EOF' > f`, `tee f <<EOF`.
const HEREDOC_TO_FILE = /<<-?\s*['"]?\w+['"]?/
const REDIRECT_TO_FILE = /(?:^|[^\d&>])>>?\s*(?!&)["']?[\w./\\~$-]/

export function commandCategory(command) {
  const { head, args, text } = normalizeCommand(command)
  const h = head.toLowerCase()
  if ((h === 'cat' || h === 'tee') && HEREDOC_TO_FILE.test(text) && (h === 'tee' || REDIRECT_TO_FILE.test(text.split('\n')[0]))) return 'edit'
  if (editsInPlace(h, args)) return 'edit'
  if (EDIT_COMMANDS.has(h)) return 'edit'
  if (h === 'git' || h === 'gh') return 'git'
  if (READ_COMMANDS.has(h)) return 'read/search'
  if (BUILD_COMMANDS.has(h)) return 'build/test/wait'
  return 'other'
}

export function categoryOf(tu) {
  if (SHELLS.has(tu.name)) return commandCategory(tu.input?.command)
  return TOOL_CATEGORY[tu.name] || 'other'
}

// What a tool use touched, for the largest-results table. Paths under the session's cwd
// are shown relative to it.
export function describe(tu, cwd) {
  const i = tu.input || {}
  let d
  if (SHELLS.has(tu.name)) d = i.command
  else if (i.file_path || i.notebook_path) d = i.file_path || i.notebook_path
  else if (tu.name === 'Grep') d = [i.pattern, i.path].filter(Boolean).join(' in ')
  else if (tu.name === 'Glob') d = [i.pattern, i.path].filter(Boolean).join(' in ')
  else if (i.description) d = i.description
  else if (i.url) d = i.url
  else if (i.query) d = i.query
  else d = JSON.stringify(i)
  d = String(d ?? '').replace(/\s+/g, ' ').trim()
  if (cwd) {
    // The cwd is found in a copy with '/' for '\', and ASCII lowercased when the cwd is a
    // Windows path, but cut from the original: the copy has the same length, and the rest
    // of the text (a '\t' or '\.' in a command) stays as it was.
    const windows = /^[a-zA-Z]:|\\/.test(cwd)
    const norm = s => {
      const t = s.replace(/\\/g, '/')
      return windows ? t.replace(/[A-Z]/g, c => c.toLowerCase()) : t
    }
    const base = norm(cwd).replace(/\/$/, '') + '/'
    const at = norm(d).indexOf(base)
    if (at >= 0) d = d.slice(0, at) + d.slice(at + base.length)
  }
  return d
}

// ---------------------------------------------------------------------------------------
// Sessions

// Usable calls: those with a usage block. Calls without one are counted by the parser. One
// whose four counts are all 0 made no API call: Claude Code writes such a placeholder for an
// API error, and it would count as a call with an empty context.
const madeCall = c => c.usage && contextOf(c.usage) + c.usage.out > 0
const usable = parsed => parsed.calls.filter(madeCall)
const usableSidechain = parsed => parsed.sidechain.filter(madeCall)

// Totals of one session: its main transcript plus subagent transcripts.
export function sessionTotals(parsed, subagents = [], weights = DEFAULT_WEIGHTS) {
  const calls = usable(parsed)
  const subCalls = [...usableSidechain(parsed), ...subagents.flatMap(usable)]
  const main = sumUsage(calls.map(c => c.usage))
  const sub = sumUsage(subCalls.map(c => c.usage))
  const mainCostEq = costOf(calls, weights)
  const all = sumUsage([])
  for (const k of ['calls', 'in', 'cw', 'cr', 'out', 'total']) all[k] = main[k] + sub[k]
  return {
    main, sub, all,
    mainCostEq,
    costEq: mainCostEq + costOf(subCalls, weights),
    peak: calls.reduce((m, c) => Math.max(m, contextOf(c.usage)), 0),
    compactions: parsed.stats.compactions,
    subagentTranscripts: subagents.length,
  }
}

// Every usable response of a session, subagents included, with its message id and model.
export function sessionResponses(parsed, subagents = []) {
  const of = (list, sub) => list.map(c => ({ id: c.id, usage: c.usage, model: c.model, sub }))
  return [...of(usable(parsed), false), ...of(usableSidechain(parsed), true), ...of(subagents.flatMap(usable), true)]
}

// Totals over several sessions, given each one's responses. A forked session's transcript
// starts with a copy of its parent's records, message ids included: a response that an
// earlier session in the list also holds is counted there and is `repeated` here. An id the
// parser made up is only unique within its file, so it never matches another session's.
export function projectTotals(sessions, weights = DEFAULT_WEIGHTS) {
  const seen = new Set()
  const perSession = sessions.map(responses => {
    const isRepeat = r => isMessageId(r.id) && seen.has(r.id)
    const repeats = responses.filter(isRepeat)
    const fresh = responses.filter(r => !isRepeat(r))
    for (const r of fresh) if (isMessageId(r.id)) seen.add(r.id)
    return { fresh, repeats }
  }).map(({ fresh, repeats }) => ({
    counted: sumUsage(fresh.map(r => r.usage)),
    costEq: costOf(fresh, weights),
    sub: sumUsage(fresh.filter(r => r.sub).map(r => r.usage)).total,
    repeated: sumUsage(repeats.map(r => r.usage)),
  }))
  const sum = f => perSession.reduce((n, s) => n + f(s), 0)
  return {
    total: sum(s => s.counted.total),
    costEq: sum(s => s.costEq),
    sub: sum(s => s.sub),
    repeated: { calls: sum(s => s.repeated.calls), total: sum(s => s.repeated.total) },
    perSession: perSession.map(s => ({ counted: s.counted.total, repeated: s.repeated.total })),
  }
}

// Subagent usage by agent type and model, largest first. A subagent transcript carries
// its `agentType` (null when unknown); sidechain records in the parent have none. A
// transcript counts toward every group one of its calls falls in.
export function subagentBreakdown(parsed, subagents = [], weights = DEFAULT_WEIGHTS) {
  const groups = new Map()
  const add = (agentType, c, transcript) => {
    const key = JSON.stringify([agentType, c.model])
    let g = groups.get(key)
    if (!g) groups.set(key, (g = { agentType, model: c.model, usages: [], transcripts: new Set() }))
    g.usages.push(c.usage)
    if (transcript != null) g.transcripts.add(transcript)
  }
  for (const c of usableSidechain(parsed)) add(null, c, null)
  subagents.forEach((s, i) => { for (const c of usable(s)) add(s.agentType ?? null, c, i) })
  return [...groups.values()]
    .map(g => {
      const t = sumUsage(g.usages)
      return { agentType: g.agentType, model: g.model, transcripts: g.transcripts.size, ...t, costEq: costOf(g.usages.map(usage => ({ usage, model: g.model })), weights) }
    })
    .sort((a, b) => b.total - a.total || String(a.agentType).localeCompare(String(b.agentType)) || String(a.model).localeCompare(String(b.model)))
}

const quantile = (values, p) => values.length ? values[Math.min(values.length - 1, Math.floor(p * (values.length - 1)))] : 0

export function analyzeSession(parsed, { weights = DEFAULT_WEIGHTS, subagents = [] } = {}) {
  const calls = usable(parsed)
  const totals = sessionTotals(parsed, subagents, weights)
  const main = totals.main
  const ctx = calls.map(c => contextOf(c.usage))
  const callTotal = c => contextOf(c.usage) + c.usage.out

  // Calls of each context segment end where the next compaction starts.
  const segmentEnd = new Map()
  for (const c of parsed.calls) segmentEnd.set(c.segment, c.idx + 1)

  const actions = new Map()
  const action = (key, category) => {
    let a = actions.get(key)
    if (!a) actions.set(key, (a = { key, category, uses: 0, tokens: 0, output: 0, resultTokens: 0, carry: 0 }))
    return a
  }
  for (const c of calls) {
    const parts = c.tools.length ? c.tools.map(t => [actionKey(t), categoryOf(t)]) : [[REPLY, 'reply']]
    const total = callTotal(c)
    for (const [key, category] of parts) {
      const a = action(key, category)
      a.uses++
      a.tokens += total / parts.length
      a.output += c.usage.out / parts.length
    }
  }

  const results = []
  for (const tu of parsed.toolUses.values()) {
    if (!tu.result) continue
    const tokens = estimateTokens(tu.result)
    const later = Math.max(0, (segmentEnd.get(tu.result.segment) ?? tu.result.callIdx) - tu.result.callIdx)
    const carry = tokens * later
    const a = action(actionKey(tu), categoryOf(tu))
    a.resultTokens += tokens
    a.carry += carry
    results.push({ key: actionKey(tu), tokens, carry, what: describe(tu, parsed.stats.cwd) })
  }

  const turnTotals = parsed.turns.map(t => ({ text: t.text, cut: t.cut, ts: t.ts, calls: 0, tokens: 0 }))
  for (const c of calls) {
    if (c.turn == null) continue
    turnTotals[c.turn].calls++
    turnTotals[c.turn].tokens += callTotal(c)
  }

  const byTokens = (a, b) => b.tokens - a.tokens
  return {
    totals,
    context: {
      compactions: parsed.stats.compactions,
      peak: totals.peak,
      avg: calls.length ? ctx.reduce((s, v) => s + v, 0) / calls.length : 0,
      profile: [0, 0.25, 0.5, 0.75, 1].map(p => quantile(ctx, p)),
    },
    parallelCalls: calls.filter(c => c.tools.length > 1).length,
    actions: [...actions.values()].filter(a => a.uses || a.resultTokens).sort(byTokens),
    results: results.sort((a, b) => b.carry - a.carry || b.tokens - a.tokens),
    turns: turnTotals.filter(t => t.calls).sort(byTokens),
    categories: categoryBreakdown(parsed),
    subagents: subagentBreakdown(parsed, subagents, weights),
    grand: main.total,
  }
}

export function categoryBreakdown(parsed) {
  const calls = usable(parsed)
  const agg = new Map(CATEGORIES.map(name => [name, { name, uses: 0, tokens: 0 }]))
  let grand = 0
  for (const c of calls) {
    const total = contextOf(c.usage) + c.usage.out
    grand += total
    const cats = c.tools.length ? c.tools.map(categoryOf) : ['reply']
    for (const name of cats) {
      const a = agg.get(name)
      a.uses++
      a.tokens += total / cats.length
    }
  }
  return [...agg.values()]
    .filter(a => a.uses)
    .map(a => ({ ...a, share: grand ? a.tokens / grand : 0 }))
    .sort((a, b) => b.tokens - a.tokens)
}
