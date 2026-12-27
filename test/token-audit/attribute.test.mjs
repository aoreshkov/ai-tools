// Tests for token-audit's attribution: command keys, categories, per-action split, carry
// and session totals. Synthetic fixtures only; no model calls.
//
// Run with: node --test

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseTranscript } from '../../token-audit/skills/token-audit/scripts/lib/transcript.mjs'
import { readLines } from '../../token-audit/skills/token-audit/scripts/lib/locate.mjs'
import {
  REPLY, actionKey, analyzeSession, categoryBreakdown, categoryOf, commandCategory, commandKey, costEq, describe, estimateTokens, projectTotals, sessionResponses, sessionTotals, subagentBreakdown,
} from '../../token-audit/skills/token-audit/scripts/lib/attribute.mjs'

const fixture = rel => fileURLToPath(new URL(`../fixtures/token-audit/projects/${rel}`, import.meta.url))
const parse = (rel, opts) => parseTranscript(readLines(fixture(rel)), opts)
const byKey = list => Object.fromEntries(list.map(a => [a.key, a]))

test('command keys strip cd, export and env prefixes', () => {
  const cases = [
    ['cd /work/demo && grep -n x a.kt', 'grep'],
    ['cd "C:/with space/dir"; sed -n 1,20p a.kt', 'sed'],
    ['export JAVA_HOME=/opt/jdk && ./gradlew test', 'gradlew test'],
    ['export JAVA_HOME=/opt/jdk PATH="$JAVA_HOME/bin:$PATH" && ./gradlew build', 'gradlew build'],
    ["$env:JAVA_HOME='C:\\jdk'; .\\gradlew.bat test", 'gradlew test'],
    ['$s = Get-Content -Raw a.txt', 'Get-Content'],
    ['f=src/Parser.kt && sed -i -e s/a/b/ $f', 'sed -i'],
    ['C=$(ls -d ~/.gradle); find "$C" -name x', 'find'],
    ['GRADLE_OPTS=-Xmx1g ./gradlew check', 'gradlew check'],
    ['# look first\ncat a.kt', 'cat'],
    ['f=x && \\\n  sed -i s/a/b/ $f', 'sed -i'],
    ['& "C:\\tools\\rg.exe" foo', 'rg'],
    ['for f in a b; do cat $f; done', 'cat'],
    ['/c/jdk/bin/java -jar app.jar', 'java'],
    ['', '(empty)'],
  ]
  for (const [cmd, key] of cases) assert.equal(commandKey(cmd), key, cmd)
})

test('quoted, nested and joined values are stripped whole', () => {
  const cases = [
    ['ROOT=$(git -C "$(pwd)" rev-parse HEAD); cat a.kt', 'cat'],
    ['L=$(gh pr view 1 --jq \'select(.a=="b)c")\'); rg x', 'rg'],
    ['N=$(( $(nproc) / 2 )); make', 'make'],
    ['P="/a b":/usr/bin make', 'make'],
    ['cd "/work dir"/demo && ls', 'ls'],
    ['a=1\nb=2\ncat a.kt', 'cat'],
    ['A= B=2 cat a.kt', 'cat'],
    ["x=it's; cat a.kt", 'cat'],
  ]
  for (const [cmd, key] of cases) assert.equal(commandKey(cmd), key, cmd)
})

// Run in a process of its own: a pattern that backtracks exponentially would never return,
// and node:test cannot stop a synchronous loop.
test('commands with many assignments, equals signs or quotes are read in linear time', () => {
  const commands = [
    `${'a='.repeat(2000)} cmd`,
    `${Array.from({ length: 500 }, (_, i) => `V${i}="x"`).join(' ')} cmd`,
    `${'V="x"'.repeat(500)} cmd`,
    `OTEL_RESOURCE_ATTRIBUTES=${Array.from({ length: 500 }, (_, i) => `k${i}=v`).join(',')} cmd`,
    `export ${'a='.repeat(2000)} cmd`,
    `x=${'$('.repeat(500)} cmd`,
    `a=${'x'.repeat(1e7)} cmd`,
  ]
  const module = new URL('../../token-audit/skills/token-audit/scripts/lib/attribute.mjs', import.meta.url).href
  const code = `const { commandKey } = await import(${JSON.stringify(module)}); console.log(JSON.stringify(${JSON.stringify(commands)}.map(commandKey)))`
  const r = spawnSync(process.execPath, ['--input-type=module', '-'], { input: code, encoding: 'utf8', timeout: 20_000, maxBuffer: 1e7 })
  assert.equal(r.error, undefined, 'timed out')
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(JSON.parse(r.stdout).slice(0, 4), ['cmd', 'cmd', 'cmd', 'cmd'])
})

test('project totals count a response held by two sessions once', () => {
  const r = (id, out, sub = false) => ({ id, sub, usage: { in: 0, cw: 0, cr: 0, out } })
  const t = projectTotals([
    [r('m1', 10), r('m2', 20), r('s1', 5, true), r('#3', 1)],
    [r('m1', 10), r('m3', 40), r('s1', 5, true), r('#3', 1)],
  ])
  assert.equal(t.total, 77)
  assert.equal(t.sub, 5)
  assert.equal(t.costEq, 385)
  assert.deepEqual(t.repeated, { calls: 2, total: 15 })
  // '#3' is a line number standing for a missing id: two files' line 3 are two responses.
  assert.deepEqual(t.perSession, [{ counted: 36, repeated: 0 }, { counted: 41, repeated: 15 }])
})

test('command keys keep git subcommands and collapse gradle module paths', () => {
  assert.equal(commandKey('git -C /work/demo status --short'), 'git status')
  assert.equal(commandKey('git --no-pager log -5'), 'git log')
  assert.equal(commandKey('./gradlew :app:core:test --console=plain 2>&1 | tail -20'), 'gradlew :*:test')
  assert.equal(commandKey('./gradlew -q core:jvmTest :cli:installDist'), 'gradlew :*:jvmTest :*:installDist')
  assert.equal(commandKey('npm test -- --watch'), 'npm test')
  assert.equal(commandKey('perl -0777 -pi -e s/a/b/ x.kt'), 'perl -i')
})

test('the value of a gradle option is not taken for a task', () => {
  for (const args of ['--tests com.foo.BarTest', '--tests "com.foo.*"', '--tests=com.foo.BarTest', '-x lint --tests a.B', '--console plain']) {
    assert.equal(commandKey(`./gradlew :app:test ${args}`), 'gradlew :*:test', args)
  }
  assert.equal(commandKey('gradle -p sub/dir --exclude-task lint check'), 'gradle check')
  assert.equal(commandKey('./gradlew :a:test --tests a.B :b:lint'), 'gradlew :*:test :*:lint')
})

test('only a switch that edits in place makes sed or perl an edit', () => {
  const edits = ['sed -i s/a/b/ f', 'sed -i.bak s/a/b/ f', 'sed -ni /x/p f', 'sed -E -i s/a/b/ f', 'sed --in-place=.bak s/a/b/ f', 'perl -i -pe s/a/b/ f', 'perl -0777pi -e s/a/b/ f', 'perl -lpi.bak -e s/a/b/ f']
  for (const cmd of edits) assert.deepEqual([commandKey(cmd), commandCategory(cmd)], [`${cmd.split(' ')[0]} -i`, 'edit'], cmd)
  const reads = ['perl -Mstrict -ne print f', 'perl -MList::Util=sum -lane print f', 'perl -Ilib script.pl', 'perl -mversion -e 1']
  for (const cmd of reads) assert.deepEqual([commandKey(cmd), commandCategory(cmd)], ['perl', 'other'], cmd)
  assert.deepEqual([commandKey('sed -n -e s/i/j/p f'), commandCategory('sed -n -e s/i/j/p f')], ['sed', 'read/search'])
})

test('categories come from the leading command', () => {
  const cases = [
    // The prototype's regex over the whole command got each of these wrong.
    ['git log --oneline | grep gradlew', 'git'],
    ['grep -n FAILED build/reports/tests/index.html', 'read/search'],
    ['tail -50 build/output.txt', 'read/search'],
    ['cd /work/demo && git status', 'git'],
    ['python -c "open(p,\'w\').write(s)"', 'other'],
    ['export JAVA_HOME=/opt/jdk && ./gradlew test', 'build/test/wait'],
    // Edits through the shell.
    ["cat > notes.md <<'EOF'\nhello\nEOF", 'edit'],
    ["cat <<'EOF' > notes.md\nhello\nEOF", 'edit'],
    ['tee notes.md <<EOF\nhello\nEOF', 'edit'],
    ['sed -i s/a/b/ x.kt', 'edit'],
    ['perl -pi -e s/a/b/ x.kt', 'edit'],
    ['rm build/tmp.txt', 'edit'],
    ['Set-Content -Path a.txt -Value x', 'edit'],
    // Reads.
    ['sed -n 200,630p engine/Engine.kt', 'read/search'],
    ['cat a.kt b.kt', 'read/search'],
    ["cat <<'EOF'\nnot a file\nEOF", 'read/search'],
    ['rg -n foo', 'read/search'],
    ['ls -la build', 'read/search'],
    ['Get-ChildItem -Recurse', 'read/search'],
    // Builds and waits.
    ['until grep -q done log.txt; do sleep 5; done', 'build/test/wait'],
    ['sleep 30', 'build/test/wait'],
    ['timeout 600 ./gradlew test', 'build/test/wait'],
    ['wsl -e bash -lc "make"', 'build/test/wait'],
    ['npm test', 'build/test/wait'],
    ['gh pr view 1', 'git'],
    ['node script.mjs', 'other'],
  ]
  for (const [cmd, cat] of cases) assert.equal(commandCategory(cmd), cat, cmd)
})

test('tool categories and action keys', () => {
  const tu = (name, input = {}) => ({ name, input })
  const categories = {
    subagent: ['Agent', 'Task', 'Workflow'],
    edit: ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'],
    'read/search': ['Read', 'Grep', 'Glob', 'LS', 'LSP'],
    other: ['mcp__x__y', 'Skill', 'WebFetch'],
  }
  for (const [category, names] of Object.entries(categories)) {
    for (const name of names) assert.equal(categoryOf(tu(name)), category, name)
  }
  assert.equal(categoryOf(tu('Bash', { command: 'git status' })), 'git')
  assert.equal(categoryOf(tu('PowerShell', { command: 'Get-Content a.txt' })), 'read/search')
  assert.equal(actionKey(tu('Agent', { subagent_type: 'Explore' })), 'Agent(Explore)')
  assert.equal(actionKey(tu('Agent')), 'Agent(general-purpose)')
  assert.equal(actionKey(tu('Skill', { skill: 'review-kit:review' })), 'Skill(review-kit:review)')
  assert.equal(actionKey(tu('PowerShell', { command: 'git status' })), 'PowerShell: git status')
  assert.equal(actionKey(tu('mcp__x__y')), 'mcp__x__y')
})

test('describe shows paths relative to the session cwd', () => {
  assert.equal(describe({ name: 'Read', input: { file_path: '/work/demo/src/A.kt' } }, '/work/demo'), 'src/A.kt')
  assert.equal(describe({ name: 'Read', input: { file_path: 'C:\\work\\demo\\A.kt' } }, 'C:\\work\\demo'), 'A.kt')
  assert.equal(describe({ name: 'Grep', input: { pattern: 'TODO', path: '/elsewhere' } }, '/work/demo'), 'TODO in /elsewhere')
  assert.equal(describe({ name: 'Agent', input: { description: 'Map  the\nmodules' } }), 'Map the modules')
})

test('describe cuts the cwd out of a command and leaves its other backslashes alone', () => {
  const sh = command => ({ name: 'Bash', input: { command } })
  assert.equal(describe(sh('grep "a\\.b" C:\\work\\p\\x'), 'C:\\work\\p'), 'grep "a\\.b" x')
  assert.equal(describe(sh("sed 's/\\t/ /' c:/Work/P/f.txt"), 'C:\\work\\p'), "sed 's/\\t/ /' f.txt")
  assert.equal(describe(sh('cat src\\a.kt'), 'C:\\work\\p'), 'cat src\\a.kt')
  // A POSIX cwd is matched with its case: /Work/p is another directory.
  assert.equal(describe(sh('ls /Work/p/x /work/p/y'), '/work/p'), 'ls /Work/p/x y')
})

test('result estimates: chars / 3.5, images a fixed 1,600', () => {
  assert.equal(estimateTokens({ chars: 350, images: 0 }), 100)
  assert.equal(estimateTokens({ chars: 700, images: 1 }), 1800)
  assert.equal(estimateTokens(null), 0)
})

test('per-session totals and per-action split', () => {
  const a = analyzeSession(parse('fixture-project/basic.jsonl'))
  assert.deepEqual(a.totals.main, { calls: 4, in: 25, cw: 3300, cr: 3500, out: 370, total: 7195 })
  const k = byKey(a.actions)
  assert.equal(k['Bash: grep'].tokens, 1060)
  assert.equal(k.Edit.tokens, 1305)
  assert.equal(k.Read.tokens, 1325)
  assert.equal(k[REPLY].tokens, 3505)
  assert.equal(a.actions[0].key, REPLY)
  assert.equal(a.grand, 7195)
  assert.deepEqual(a.context.profile, [1010, 1010, 1205, 1305, 3305])
  assert.equal(a.context.peak, 3305)
})

test('carry: result size times the later calls of its segment', () => {
  const k = byKey(analyzeSession(parse('fixture-project/basic.jsonl')).actions)
  assert.equal(k['Bash: grep'].carry, 300)
  assert.equal(k.Edit.carry, 20)
  assert.equal(k.Read.carry, 1800)
})

test('carry stops at a compact boundary', () => {
  const a = analyzeSession(parse('fixture-project/compacted.jsonl'))
  const k = byKey(a.actions)
  assert.equal(k.Read.carry, 100)
  assert.equal(k['Bash: gradlew :*:test'].carry, 0)
  assert.equal(a.context.compactions, 1)
  assert.deepEqual(a.turns.map(t => [t.text, t.calls, t.tokens]), [['go on', 2, 1020], ['run the tests', 2, 320]])
})

test('parallel tool uses split a call equally', () => {
  const a = analyzeSession(parse('fixture-project/parallel.jsonl'))
  const k = byKey(a.actions)
  assert.equal(k.Read.tokens, 100)
  assert.equal(k.Grep.tokens, 100)
  assert.equal(k.Glob.tokens, 100)
  assert.equal(a.parallelCalls, 1)
  assert.deepEqual(categoryBreakdown(parse('fixture-project/parallel.jsonl')).map(c => [c.name, c.uses, c.tokens]), [
    ['read/search', 3, 300],
    ['git', 1, 200],
  ])
})

test('subagent transcripts and sidechain records add to their session', () => {
  const parent = parse('fixture-project/with-subagents.jsonl')
  const sub = parse('fixture-project/with-subagents/subagents/agent-a1.jsonl', { sidechain: true })
  const t = sessionTotals(parent, [sub])
  assert.equal(t.main.total, 1000)
  assert.equal(t.sub.total, 1050)
  assert.equal(t.all.total, 2050)
  assert.equal(t.all.calls, 4)
  assert.equal(t.subagentTranscripts, 1)
  assert.equal(t.costEq, costEq(t.all))
  assert.equal(sessionTotals(parent).sub.total, 50)
})

test('subagent usage is grouped by agent type and model, largest first', () => {
  const parent = parse('fixture-project/with-subagents.jsonl')
  const sub = { ...parse('fixture-project/with-subagents/subagents/agent-a1.jsonl', { sidechain: true }), agentType: 'Explore' }
  const rows = subagentBreakdown(parent, [sub])
  assert.deepEqual(rows.map(r => [r.agentType, r.model, r.transcripts, r.calls, r.total, r.out, r.costEq]), [
    ['Explore', 'claude-fixture-1', 1, 2, 1000, 200, 1425],
    [null, null, 0, 1, 50, 10, 100],
  ])
  assert.equal(rows.reduce((s, r) => s + r.total, 0), sessionTotals(parent, [sub]).sub.total)
  assert.equal(analyzeSession(parent, { subagents: [sub] }).subagents.length, 2)
})

test('a subagent transcript on two models is one row per model; rows without tokens are left out', () => {
  const call = (id, model, out) => JSON.stringify({ type: 'assistant', message: { id, model, usage: { output_tokens: out } } })
  const sub = { ...parseTranscript([call('a', 'big', 30), call('b', 'small', 5), call('c', '<synthetic>', 0)]), agentType: 'worker' }
  const rows = subagentBreakdown(parseTranscript([]), [sub, { ...parseTranscript([call('d', 'small', 5)]) }])
  assert.deepEqual(rows.map(r => [r.agentType, r.model, r.transcripts, r.calls, r.total]), [
    ['worker', 'big', 1, 1, 30],
    [null, 'small', 1, 1, 5],
    ['worker', 'small', 1, 1, 5],
  ])
})

test('cost-eq uses the given weights', () => {
  const t = { in: 1, cw: 2, cr: 10, out: 1 }
  assert.equal(costEq(t), 1 + 2.5 + 1 + 5)
  assert.equal(costEq(t, { in: 0, cw: 0, cr: 0, out: 1 }), 1)
})

test('cost-eq weights cache reads by model and cache writes by lifetime', () => {
  const read = { in: 0, cw: 0, cr: 1000, out: 0 }
  const reads = {
    'claude-opus-5-6': 50, 'claude-opus-5-5[1m]': 50, 'us.anthropic.claude-sonnet-5-6-v1:0': 50, 'claude-sonnet-5-5-20260901': 50,
    'claude-fable-5-2': 25, 'claude-mythos-5-1': 25,
    // Not in the list: an older model, one whose ID only starts like a listed one, no model.
    'claude-opus-5': 100, 'claude-haiku-5-5': 100, 'claude-opus-5-60': 100, 'claude-fable-5-20260101': 100,
  }
  for (const [model, expected] of Object.entries(reads)) assert.equal(Math.round(costEq(read, undefined, model)), expected, model)
  assert.equal(costEq(read), 100)
  const write = { in: 0, cw: 100, cw1h: 60, cr: 0, out: 0 }
  assert.equal(costEq(write), 40 * 1.25 + 60 * 2)
  // Four given weights apply to every model and lifetime.
  const given = { in: 1, cw: 1.25, cr: 0.1, out: 5 }
  assert.equal(costEq(write, given), 125)
  assert.equal(costEq(read, given, 'claude-opus-5-6'), 100)
})

test('each call is weighted by its own model, in a session, a project and a subagent row', () => {
  const call = (id, model, extra) => JSON.stringify({
    type: 'assistant', ...extra, message: { id, model, usage: { cache_read_input_tokens: 1000, output_tokens: 10 } },
  })
  const parent = parseTranscript([call('a', 'claude-opus-5-6'), call('b', 'claude-opus-5'), call('c', 'claude-fable-5-2', { isSidechain: true })])
  const sub = { ...parseTranscript([call('d', 'claude-sonnet-5-6')]), agentType: 'worker' }
  const t = sessionTotals(parent, [sub])
  assert.equal(t.mainCostEq, 100 + 150)
  assert.equal(t.costEq, 100 + 150 + 75 + 100)
  assert.equal(projectTotals([sessionResponses(parent, [sub])]).costEq, t.costEq)
  assert.deepEqual(subagentBreakdown(parent, [sub]).map(r => [r.model, r.costEq]).sort(), [['claude-fable-5-2', 75], ['claude-sonnet-5-6', 100]])
})

// Claude Code writes such a record for an API error: no request was answered.
test('a placeholder record of an API error is not a call', () => {
  const call = (id, model, usage, extra) => JSON.stringify({ type: 'assistant', ...extra, message: { id, model, usage } })
  const lines = [
    call('a', 'big', { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 5 }),
    call('b', '<synthetic>', { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }),
    call('c', '<synthetic>', { input_tokens: 0, output_tokens: 0 }, { isSidechain: true }),
  ]
  const a = analyzeSession(parseTranscript(lines))
  assert.deepEqual([a.totals.main.calls, a.totals.sub.calls, a.totals.all.total], [1, 0, 105])
  assert.equal(a.context.avg, 100)
  assert.deepEqual(a.context.profile, [100, 100, 100, 100, 100])
  assert.deepEqual(a.actions.map(x => [x.key, x.uses]), [[REPLY, 1]])
})
