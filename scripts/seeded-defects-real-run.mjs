// Runs the seeded-defects eval case as a real `claude -p` session with dynamic
// workflows on, then applies the case's graders to the result.
//
// `claude plugin eval` cannot do this today: it loads no user settings, accepts
// only EVAL_* keys in `execution.env`, and does not pass CLAUDE_CODE_WORKFLOWS
// to its session, so on a plan where workflows default off the eval session has
// no Workflow tool and calls the agents itself. This script runs the same case
// with CLAUDE_CODE_WORKFLOWS=1 and none of your user settings.
//
// It calls the model: a manual pre-release check, never CI. Node 22 or later,
// and `bash` (Git Bash on Windows) for the scaffold script.
//
//   node scripts/seeded-defects-real-run.mjs [--keep] [--model <alias or ID>] [--effort <level>]
//
// The trace, the report and the grader results land in
// review-kit/evals/results/real-run-<time>/ (gitignored). The scratch
// workspace is deleted afterwards unless --keep is passed. --model asks the
// prompt to run every role on that model, for the release's second setting;
// --effort does the same for the effort level.

import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decoysConfirmed, frontmatter, grade, parseGrader, reviewResult, scalar, scoreProblems } from './seeded-defects-grading.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PLUGIN = join(ROOT, 'review-kit')
const CASE = join(PLUGIN, 'evals', 'seeded-defects')
const KEEP = process.argv.includes('--keep')
const MODEL_AT = process.argv.indexOf('--model')
const MODEL = MODEL_AT === -1 ? undefined : process.argv[MODEL_AT + 1]
if (MODEL_AT !== -1 && !/^[\w.:@/[\]-]+$/.test(MODEL || '')) {
  console.error('--model needs a model alias or ID')
  process.exit(2)
}
const EFFORT_AT = process.argv.indexOf('--effort')
const EFFORT = EFFORT_AT === -1 ? undefined : process.argv[EFFORT_AT + 1]
if (EFFORT_AT !== -1 && !['low', 'medium', 'high', 'xhigh', 'max'].includes(EFFORT)) {
  console.error('--effort needs low, medium, high, xhigh or max')
  process.exit(2)
}
// It wins over the effort of every call, so the run would not be at the level asked for.
if (EFFORT && process.env.CLAUDE_CODE_EFFORT_LEVEL) {
  console.error('unset CLAUDE_CODE_EFFORT_LEVEL first: it overrides --effort')
  process.exit(2)
}

// ------------------------------------------------------------- the case --

const promptFile = frontmatter(readFileSync(join(CASE, 'prompt.md'), 'utf8'))
const PROMPT = promptFile.body.trim() +
  (MODEL ? '\n\nRun every role on model "' + MODEL + '".' : '') +
  (EFFORT ? '\n\nRun every role at effort "' + EFFORT + '".' : '')
const MAX_TURNS = Number(scalar(promptFile.head, 'max_turns')) || 30
const TIMEOUT_S = Number(scalar(promptFile.head, 'timeout_seconds')) || 1800
const KILL_GRACE_MS = 10_000
const POSIX = process.platform !== 'win32'

const graders = readdirSync(join(CASE, 'graders'))
  .filter(f => f.endsWith('.md'))
  .sort()
  .map(f => parseGrader(f, readFileSync(join(CASE, 'graders', f), 'utf8')))

// ------------------------------------------------------------- the run --

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const OUT = join(PLUGIN, 'evals', 'results', 'real-run-' + stamp)
// Outside review-kit/: writes inside a --plugin-dir are refused as sensitive.
const WORK = mkdtempSync(join(tmpdir(), 'review-kit-real-run-'))

console.log('workspace: ' + WORK)
// The script goes in on stdin, not as a path: on Windows with WSL, `bash` can be the WSL
// launcher, which cannot open a C:/ path but starts in the working directory all the same.
const scaffold = spawnSync('bash', ['-s'], {
  cwd: WORK, input: readFileSync(join(CASE, 'scaffold.sh')), stdio: ['pipe', 'inherit', 'inherit'],
})
if (scaffold.status !== 0) {
  console.error('scaffold failed (exit ' + scaffold.status + (scaffold.error ? ', ' + scaffold.error.message : '') + ')')
  // Nothing ran, so no results folder was made; the workspace goes as it would after a run.
  if (KEEP) console.error('workspace kept: ' + WORK)
  else rmSync(WORK, { recursive: true, force: true })
  process.exit(2)
}
mkdirSync(OUT, { recursive: true })

// The prompt goes in on stdin, not as an argument: it has newlines, which a
// `.cmd` shim run through cmd.exe would split.
const claudeArgs = [
  '-p',
  '--plugin-dir', PLUGIN,
  // None of your user settings, as in an eval: no hooks, no default mode, no
  // enableWorkflows. Workflows come from the environment variable below.
  '--setting-sources', 'project',
  '--permission-mode', 'acceptEdits',
  // The workflow is offered to the model as a skill too; `-p` denies either
  // call without a rule.
  '--allowedTools', 'Workflow(review-kit:review)', 'Skill(review-kit:review)',
  '--max-turns', String(MAX_TURNS),
  '--output-format', 'stream-json',
  '--verbose',
]

// On Windows, `claude` is either the native claude.exe or an npm `.cmd` shim.
// Node spawns an .exe directly, but a .cmd or .bat only through a shell, and
// with a shell it joins the arguments unescaped, so the command line is built
// here from fixed, quoted arguments.
function claudeCommand(args) {
  if (process.platform !== 'win32') return { file: 'claude', args, shell: false }
  const dirs = (process.env.PATH || '').split(';').filter(Boolean)
  for (const ext of ['.exe', '.cmd', '.bat']) {
    const found = dirs.map(d => join(d, 'claude' + ext)).find(p => existsSync(p))
    if (!found) continue
    if (ext === '.exe') return { file: found, args, shell: false }
    const quote = a => '"' + a.replace(/"/g, '""') + '"'
    return { file: [found, ...args].map(quote).join(' '), args: [], shell: true }
  }
  return { file: 'claude', args, shell: false }
}

console.log('running claude -p (up to ' + TIMEOUT_S + 's, ' + MAX_TURNS + ' turns)...')
const started = process.hrtime.bigint()
const trace = await new Promise(done => {
  const command = claudeCommand(claudeArgs)
  const child = spawn(command.file, command.args, {
    cwd: WORK,
    env: { ...process.env, CLAUDE_CODE_WORKFLOWS: '1' },
    shell: command.shell,
    stdio: ['pipe', 'pipe', 'pipe'],
    // A process group of its own, so a signal can reach everything claude started
    detached: POSIX,
  })
  let out = ''
  let err = ''
  let spawnError = ''
  let timedOut = false
  let interrupted = false
  let settled = false
  const timer = setTimeout(() => {
    timedOut = true
    err += '\n[timed out after ' + TIMEOUT_S + 's]'
    stop()
  }, TIMEOUT_S * 1000)
  // kill() would end only the process Node started, not what that one started: on
  // Windows cmd.exe for a .cmd shim, with claude as its child. taskkill /T ends the
  // whole tree there, and a signal to the process group does elsewhere.
  const signalGroup = signal => {
    try { process.kill(-child.pid, signal) } catch { /* none of the group is left */ }
  }
  // A process left holding the pipes would keep 'close' from firing, so after the kill
  // the run settles on 'exit', or after a grace period at the latest. Whatever of the
  // group is still there by then is killed outright.
  const stop = () => {
    if (!child.pid) return finish(null)
    if (POSIX) signalGroup('SIGTERM')
    else spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    child.on('exit', finish)
    setTimeout(() => finish(null), KILL_GRACE_MS)
  }
  // Ctrl+C reaches only this process's own group, so it is passed on; the run then ends
  // like one that timed out, with its workspace cleaned up.
  const interrupt = () => {
    err += '\n[interrupted]'
    interrupted = true
    stop()
  }
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
  const finish = code => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
    if (POSIX && child.pid && (timedOut || interrupted)) signalGroup('SIGKILL')
    done({ text: out, stderr: err, code, spawnError, timedOut, interrupted })
  }
  // A spawn failure may emit 'error' without a 'close', so either one settles.
  child.on('error', e => {
    spawnError = e.message
    err += String(e) + '\n'
    finish(null)
  })
  child.stdout.on('data', d => { out += d })
  child.stderr.on('data', d => { err += d })
  child.stdin.on('error', () => {})
  child.stdin.end(PROMPT)
  child.on('close', finish)
})
const seconds = Number((process.hrtime.bigint() - started) / 1000000000n)

writeFileSync(join(OUT, 'trace.jsonl'), trace.text)
if (trace.stderr.trim()) writeFileSync(join(OUT, 'stderr.txt'), trace.stderr)
// A run that did not finish cleanly fails the script whatever the graders
// say: a killed or crashed session can still leave a report that passes them.
const claudeFailed = trace.code !== 0 || trace.timedOut || trace.interrupted || !!trace.spawnError

// ----------------------------------------------------------- grading --

const messages = trace.text.split('\n').flatMap(line => {
  try { return [JSON.parse(line)] } catch { return [] }
})
const init = messages.find(m => m.type === 'system' && m.subtype === 'init')
const final = messages.filter(m => m.type === 'result').pop()
const toolUses = messages.flatMap(m =>
  Array.isArray(m.message?.content) ? m.message.content.filter(b => b.type === 'tool_use') : [])

// An eval trace carries a finished workflow's result inline. stream-json only
// names the task's output file, so read each one and grade the trace with
// those results appended.
const taskOutputs = messages
  .filter(m => m.type === 'system' && m.subtype === 'task_notification' && m.output_file)
  .map((m, i) => {
    const text = existsSync(m.output_file) ? readFileSync(m.output_file, 'utf8') : ''
    if (text) writeFileSync(join(OUT, 'task-' + (i + 1) + '-' + m.task_id + '.output'), text)
    return text
  })
const traceText = [trace.text, ...taskOutputs].join('\n')

const readWork = path => {
  const file = join(WORK, path)
  return existsSync(file) ? readFileSync(file, 'utf8') : null
}
const results = graders.map(g => ({ name: g.name, ...grade(g, { readFile: readWork, traceText, toolUses }) }))
if (existsSync(join(WORK, 'review-report.md'))) copyFileSync(join(WORK, 'review-report.md'), join(OUT, 'review-report.md'))

const review = reviewResult(taskOutputs)
// Lost agents read as missed defects and unread decoys, and a report on another model or effort is
// not the setting asked for: such a run is recorded, and its scores are not.
const problems = scoreProblems({ claudeFailed, results, review, model: MODEL, effort: EFFORT, toolUses })
const summary = {
  model: MODEL || 'each agent\'s own',
  effort: EFFORT || 'each agent\'s own',
  claudeExit: trace.code,
  timedOut: trace.timedOut,
  interrupted: trace.interrupted || undefined,
  spawnError: trace.spawnError || undefined,
  seconds,
  costUsd: final?.total_cost_usd,
  workflowToolAvailable: !!init?.tools?.includes('Workflow'),
  passed: results.filter(r => r.ok).length,
  total: results.length,
  claudeFailed,
  // What the workflow itself says went wrong; absent when its result was not read
  blockedPairs: review?.coverage.blocked,
  failedVerifications: review?.verification.failed,
  // A run that lost work, or whose session did not finish cleanly, measures nothing,
  // whatever the graders say
  defectScoresCount: !problems.length,
  scoreProblems: problems,
  // Recall: seeded defects confirmed. Decoys: guarded code confirmed as a
  // defect, the false positives the no-decoy-* graders catch.
  defectsFound: results.filter(r => r.name.startsWith('found-') && r.ok).length,
  defects: results.filter(r => r.name.startsWith('found-')).length,
  decoysConfirmed: decoysConfirmed(results),
  decoys: results.filter(r => r.name.startsWith('no-decoy-')).length,
  graders: results,
}
writeFileSync(join(OUT, 'result.json'), JSON.stringify(summary, null, 2))

console.log('')
console.log('claude exit ' + trace.code +
  (trace.timedOut ? ' (timed out after ' + TIMEOUT_S + 's)' : '') +
  (trace.interrupted ? ' (interrupted)' : '') +
  (trace.spawnError ? ' (could not start: ' + trace.spawnError + ')' : ''))
if (claudeFailed) console.log('claude did not finish cleanly; see stderr.txt. The grader results below do not count.')
console.log('Workflow tool available: ' + (summary.workflowToolAvailable ? 'yes' : 'NO'))
for (const r of results) console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name.padEnd(26) + r.why)
console.log('')
console.log(summary.passed + '/' + summary.total + ' graders passed in ' + seconds + 's' +
  (summary.costUsd !== undefined ? ', $' + summary.costUsd.toFixed(2) : '') + '.')
console.log('Defects confirmed: ' + summary.defectsFound + '/' + summary.defects +
  '. Decoys confirmed: ' + summary.decoysConfirmed + '/' + summary.decoys + '.')
if (!summary.defectScoresCount) {
  console.log('The found-* and no-decoy-* results do not measure the workflow: ' + problems.join('; ') + '.')
}
console.log('results: ' + OUT)

if (KEEP) console.log('workspace kept: ' + WORK)
else rmSync(WORK, { recursive: true, force: true })

process.exit(summary.defectScoresCount && summary.passed === summary.total ? 0 : 1)
