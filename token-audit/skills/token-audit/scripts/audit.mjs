#!/usr/bin/env node
// token-audit: which Claude Code sessions, actions and prompts used the most tokens.
// Reads local session transcripts; Node 22+ (still runs on 20), built-ins only. Run with --help for usage.
//
// Exit codes: 0 ok, 1 usage error, 2 nothing found. --exit-zero reports errors on stdout
// and exits 0, for callers where a failing command aborts (skill `!` injection).

import path from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { parseTranscript, safeName, TESTED_MAX_VERSION, compareVersions } from './lib/transcript.mjs'
import { DEFAULT_WEIGHTS, analyzeSession, projectTotals, sessionResponses, sessionTotals } from './lib/attribute.mjs'
import {
  AuditError, configDir, findSession, listSessions, projectForCwd, readLines, realPath, sessionFromPath, subagentFiles, subagentMeta,
} from './lib/locate.mjs'
// Paths are only joined and compared here; locate.mjs does all disk access.
import { categoriesJson, categoriesText, rankJson, rankText, sessionJson, sessionText } from './lib/format.mjs'

const USAGE = `Usage:
  node audit.mjs rank       [--project <dir> | --session <id>] [--top N] [--json]
  node audit.mjs session    <id | id-prefix | path.jsonl> [--top N] [--json]
  node audit.mjs categories <id | id-prefix | path.jsonl> [--json]
Common options:
  --project <transcripts-dir | working-dir>
                              <config>/projects/<name>, or a working directory, mapped to it
  --config-dir <dir>          Claude config dir (default: $CLAUDE_CONFIG_DIR, else ~/.claude)
  --weights in,cw,cr,out      relative cost weights for every model and cache lifetime
                              (default: by model and lifetime, see reference.md)
  --include-subagents <bool>  add subagent transcripts to their session (default true)
  --exit-zero                 report errors on stdout and exit 0
Figures come from Claude Code's internal transcript format and are estimates.`

const DEFAULT_TOP = { rank: 5, actions: 8, results: 5, prompts: 5, subagents: 5 }

// `read` is how a transcript's lines are read; tests pass one that fails. `meta` is how
// a subagent transcript's sidecar file is read.
export function run(argv, { env = process.env, cwd = process.cwd(), read = readLines, meta = subagentMeta } = {}) {
  const stdout = []
  const stderr = []
  let exitZero = argv.includes('--exit-zero')
  let ctx = null
  const warnings = () => (ctx ? finishWarnings(ctx) : []).map(w => `token-audit: warning: ${w}`)
  try {
    const opts = parseOptions(argv)
    exitZero = opts.exitZero
    if (opts.help) {
      stdout.push(USAGE)
      return { code: 0, stdout: stdout.join('\n'), stderr: '' }
    }
    ctx = { ...opts, config: configDir(opts.configDir, env), cwd, read, meta, warnings: [], versions: new Set(), bad: 0, badVersions: 0, badTimestamps: 0, noUsage: 0, badSubagents: [], badSubagentDirs: [] }
    const result = COMMANDS[opts.command](ctx)
    stdout.push(result)
    stderr.push(...warnings())
    return { code: 0, stdout: stdout.join('\n'), stderr: stderr.join('\n') }
  } catch (e) {
    const known = e instanceof AuditError
    // The warnings collected so far often say why: what was skipped, or where it looked.
    const message = [`token-audit: ${known ? e.message : `internal error: ${e?.stack || e}`}`, ...warnings()].join('\n')
    const code = known ? e.exitCode : 1
    if (exitZero) return { code: 0, stdout: message, stderr: '' }
    return { code, stdout: '', stderr: code === 1 && known ? `${message}\n\n${USAGE}` : message }
  }
}

function parseOptions(argv) {
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        project: { type: 'string' },
        session: { type: 'string' },
        top: { type: 'string' },
        json: { type: 'boolean', default: false },
        'config-dir': { type: 'string' },
        weights: { type: 'string' },
        'include-subagents': { type: 'string', default: 'true' },
        'exit-zero': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    })
  } catch (e) {
    throw new AuditError(e.message, 1)
  }
  const { values: v, positionals: [command, target, ...extra] } = parsed
  if (v.help) return { help: true, exitZero: v['exit-zero'] }
  if (!command) throw new AuditError('missing command', 1)
  if (!Object.hasOwn(COMMANDS, command)) throw new AuditError(`unknown command: ${command}`, 1)
  if (extra.length) throw new AuditError(`unexpected arguments: ${extra.join(' ')}`, 1)
  if (command === 'rank' && target) throw new AuditError('rank takes no positional argument; use --session or --project', 1)
  if (command !== 'rank' && !target) throw new AuditError(`${command} needs a session id or transcript path`, 1)
  // For session and categories, --project only says where to look for the id first.
  if (command !== 'rank' && v.session) throw new AuditError(`${command} takes the session as its argument, not --session`, 1)
  if (v.project && v.session) throw new AuditError('pass --project or --session, not both', 1)

  let top = null
  if (v.top != null) {
    if (!/^\d+$/.test(v.top) || +v.top < 1 || +v.top > 1000) throw new AuditError(`--top must be an integer 1..1000, got ${v.top}`, 1)
    top = +v.top
  }
  let weights = DEFAULT_WEIGHTS
  if (v.weights != null) {
    // Number('') is 0, so an empty part is rejected before it is converted.
    const parts = v.weights.split(',').map(s => s.trim())
    const w = parts.map(Number)
    if (parts.length !== 4 || parts.some(s => s === '') || w.some(x => !Number.isFinite(x) || x < 0)) {
      throw new AuditError(`--weights takes four non-negative numbers in,cw,cr,out, got ${v.weights}`, 1)
    }
    weights = { in: w[0], cw: w[1], cr: w[2], out: w[3] }
  }
  const sub = String(v['include-subagents']).toLowerCase()
  if (!['true', 'false'].includes(sub)) throw new AuditError(`--include-subagents takes true or false, got ${v['include-subagents']}`, 1)

  return {
    command, target, top, weights, json: v.json, project: v.project, session: v.session,
    configDir: v['config-dir'], includeSubagents: sub === 'true', exitZero: v['exit-zero'],
  }
}

// ---------------------------------------------------------------------------------------

function load(ctx, file, options) {
  const parsed = parseTranscript(ctx.read(file), options)
  for (const v of parsed.stats.versions) ctx.versions.add(v)
  ctx.bad += parsed.stats.badLines
  ctx.badVersions += parsed.stats.badVersions
  ctx.badTimestamps += parsed.stats.badTimestamps
  ctx.noUsage += parsed.stats.noUsage
  return parsed
}

// A session with assistant records but no usable call means the format changed under us.
function unreadable(parsed) {
  return parsed.stats.assistantRecords > 0 && !parsed.calls.some(c => c.usage) && parsed.sidechain.length === 0
}

// A file deleted, locked or unreadable between listing and reading: the system error's
// code (ENOENT, EACCES, EISDIR, EPERM, EBUSY, ...). Node's own ERR_* codes are bugs here.
const fileError = e => !(e instanceof AuditError) && typeof e?.code === 'string' && /^E[A-Z]+$/.test(e.code)

// A subagent transcript that cannot be read is left out and counted; its session is kept.
// load() adds a file's counters only once the file is read, so a failed one adds none.
function loadSubagent(ctx, f) {
  try {
    return { ...load(ctx, f, { sidechain: true }), agentType: safeName(ctx.meta(f).agentType) }
  } catch (e) {
    if (!fileError(e)) throw e
    ctx.badSubagents.push(e.code)
    return null
  }
}

function loadSession(ctx, s) {
  const parsed = load(ctx, s.file)
  // Not every .jsonl under a session is a transcript (a workflow keeps a journal there):
  // one without assistant records is not counted as a subagent.
  const subagents = !ctx.includeSubagents ? [] : subagentFiles(s.projectDir, s.id, (dir, code) => ctx.badSubagentDirs.push(code))
    .map(f => loadSubagent(ctx, f))
    .filter(p => p && p.stats.assistantRecords > 0)
  return { parsed, subagents }
}

const SKIPPED_IDS = 5
const NO_USAGE = 'assistant records without usable usage data'

// "2 ENOENT, 1 EBUSY": how many of each reason, in the order first seen.
function countReasons(reasons) {
  const byReason = new Map()
  for (const r of reasons) byReason.set(r, (byReason.get(r) || 0) + 1)
  return byReason
}
const reasonList = byReason => [...byReason].map(([reason, n]) => `${n} ${reason}`).join(', ')

// One warning for every skipped session, however many there are.
function skippedWarning(skipped) {
  const byReason = countReasons(skipped.map(s => s.reason))
  const reasons = reasonList(byReason)
  const ids = skipped.slice(0, SKIPPED_IDS).map(s => s.id).join(', ')
  const more = skipped.length > SKIPPED_IDS ? ` and ${skipped.length - SKIPPED_IDS} more` : ''
  const format = byReason.has(NO_USAGE) ? '; the transcript format may have changed' : ''
  return `skipped ${skipped.length} session(s) [${reasons}]: ${ids}${more}${format}`
}

const isUnder = (dir, root) => {
  const rel = path.relative(root, dir)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

// --project names a transcripts folder, <config>/projects/<name>. A working directory is
// taken too: a folder outside <config>/projects with no transcripts of its own is mapped
// to the transcripts folder Claude Code keeps for it, and the warning says which.
function projectDirFor(ctx) {
  const dir = path.resolve(ctx.cwd, ctx.project)
  // A working directory that cannot be listed can still have a transcripts folder.
  if (isUnder(dir, path.join(ctx.config, 'projects')) || listSessions(dir, () => {}).length) return dir
  const p = projectForCwd(ctx.config, dir)
  if (p.warning) return dir
  ctx.warnings.push(`--project ${dir} holds no transcripts; using its transcripts folder ${p.dir}`)
  return p.dir
}

function finishWarnings(ctx) {
  const w = [...ctx.warnings]
  const newest = [...ctx.versions].sort(compareVersions).pop()
  if (newest && compareVersions(newest, TESTED_MAX_VERSION) > 0) {
    w.push(`transcripts from Claude Code ${newest} are newer than the tested ${TESTED_MAX_VERSION}; figures may be wrong`)
  }
  if (ctx.bad) w.push(`${ctx.bad} unparsable transcript line(s) skipped`)
  if (ctx.badVersions) w.push(`${ctx.badVersions} record(s) with a version of unknown shape; their version was ignored`)
  if (ctx.badTimestamps) w.push(`${ctx.badTimestamps} record(s) with a timestamp of unknown shape; their timestamp was ignored`)
  if (ctx.noUsage) w.push(`${ctx.noUsage} assistant record(s) without usage data skipped`)
  if (ctx.badSubagents.length) {
    w.push(`${ctx.badSubagents.length} subagent transcript(s) unreadable [${reasonList(countReasons(ctx.badSubagents))}]; their tokens are left out`)
  }
  if (ctx.badSubagentDirs.length) {
    w.push(`${ctx.badSubagentDirs.length} subagent folder(s) unreadable [${reasonList(countReasons(ctx.badSubagentDirs))}]; the tokens of any transcripts in them are left out`)
  }
  return w
}

// A project folder that cannot be listed may hold the session looked for, or a second one
// the prefix fits.
const unsearched = ctx => (dir, code) => ctx.warnings.push(`cannot read ${dir}: ${code}; it was not searched`)

function resolveTarget(ctx) {
  const t = ctx.target
  if (t.endsWith('.jsonl') || t.includes('/') || t.includes('\\')) return sessionFromPath(path.resolve(ctx.cwd, t))
  const projectDir = ctx.project ? projectDirFor(ctx) : projectForCwd(ctx.config, ctx.cwd).dir
  return findSession(ctx.config, t, projectDir, unsearched(ctx))
}

function rank(ctx) {
  let projectDir
  let currentId = null
  if (ctx.session) {
    try {
      const s = findSession(ctx.config, ctx.session, undefined, unsearched(ctx))
      projectDir = s.projectDir
      currentId = s.id
    } catch (e) {
      if (!(e instanceof AuditError) || e.exitCode !== 2) throw e
      // A new session may not have written its transcript yet.
      ctx.warnings.push(`no transcript for session ${ctx.session} yet; ranking the working directory's project`)
    }
  }
  if (!projectDir && ctx.project) projectDir = projectDirFor(ctx)
  if (!projectDir) {
    const p = projectForCwd(ctx.config, ctx.cwd)
    if (p.warning) ctx.warnings.push(p.warning)
    projectDir = p.dir
  }
  const files = listSessions(projectDir)
  if (!files.length) throw new AuditError(`no session transcripts in ${projectDir}`, 2)

  const sessions = []
  const skipped = []
  for (const s of files) {
    // Files are listed first and read later, so one can go between the two. Reading is
    // the check: a failed read skips that session, not the whole ranking.
    let loaded
    try {
      loaded = loadSession(ctx, { ...s, projectDir })
    } catch (e) {
      if (!fileError(e)) throw e
      skipped.push({ id: s.id, reason: e.code })
      continue
    }
    const { parsed, subagents } = loaded
    if (unreadable(parsed)) {
      skipped.push({ id: s.id, reason: NO_USAGE })
      continue
    }
    const totals = sessionTotals(parsed, subagents, ctx.weights)
    if (!totals.all.calls) continue
    sessions.push({ id: s.id, title: parsed.stats.title, first: parsed.stats.first, last: parsed.stats.last, totals, responses: sessionResponses(parsed, subagents), current: s.id === currentId })
  }
  if (skipped.length) ctx.warnings.push(skippedWarning(skipped))
  if (!sessions.length) throw new AuditError(`no session in ${projectDir} has usable token data`, 2)
  sessions.sort((a, b) => b.totals.all.total - a.totals.all.total || a.id.localeCompare(b.id))
  // A session's row holds all of its transcript, as `session` shows it. The project's totals
  // count a response once, in the highest-ranked session that has it.
  const grand = projectTotals(sessions.map(s => s.responses), ctx.weights)
  sessions.forEach((s, i) => { Object.assign(s, { rank: i + 1, ...grand.perSession[i] }) })
  const cur = sessions.find(s => s.current)
  const d = {
    project: path.basename(projectDir), weights: ctx.weights, sessions, skipped, grand,
    top: ctx.top ?? DEFAULT_TOP.rank,
    current: cur ? { id: cur.id, rank: cur.rank, total: cur.totals.all.total } : null,
    warnings: ctx.warnings,
  }
  return ctx.json ? JSON.stringify(rankJson({ ...d, warnings: finishWarnings(ctx) }), null, 2) : rankText(d)
}

function sessionData(ctx) {
  const s = resolveTarget(ctx)
  let loaded
  try {
    loaded = loadSession(ctx, s)
  } catch (e) {
    if (!fileError(e)) throw e
    throw new AuditError(`cannot read ${e.path ?? s.file}: ${e.code}`, 2)
  }
  const { parsed, subagents } = loaded
  if (unreadable(parsed)) {
    throw new AuditError(`session ${s.id} has ${parsed.stats.assistantRecords} assistant records but no usable usage data; the transcript format may have changed`, 2)
  }
  const analysis = analyzeSession(parsed, { weights: ctx.weights, subagents })
  if (!analysis.totals.all.calls) throw new AuditError(`session ${s.id} has no API calls yet`, 2)
  return {
    id: s.id, title: parsed.stats.title, first: parsed.stats.first, last: parsed.stats.last,
    versions: parsed.stats.versions, weights: ctx.weights,
    analysis,
    top: ctx.top ? { actions: ctx.top, results: ctx.top, prompts: ctx.top, subagents: ctx.top } : DEFAULT_TOP,
  }
}

function session(ctx) {
  const d = sessionData(ctx)
  return ctx.json ? JSON.stringify(sessionJson({ ...d, warnings: finishWarnings(ctx) }), null, 2) : sessionText(d)
}

function categories(ctx) {
  const d = sessionData(ctx)
  return ctx.json ? JSON.stringify(categoriesJson({ ...d, warnings: finishWarnings(ctx) }), null, 2) : categoriesText(d)
}

const COMMANDS = { rank, session, categories }

// Node loads the entry point by its real path (unless --preserve-symlinks-main), so a
// path through a symlink or junction is compared both as given and resolved.
const isMain = arg => !!arg && [path.resolve(arg), realPath(arg)].some(p => p && pathToFileURL(p).href === import.meta.url)

if (isMain(process.argv[1])) {
  const { code, stdout, stderr } = run(process.argv.slice(2))
  if (stdout) process.stdout.write(`${stdout}\n`)
  if (stderr) process.stderr.write(`${stderr}\n`)
  process.exitCode = code
}
