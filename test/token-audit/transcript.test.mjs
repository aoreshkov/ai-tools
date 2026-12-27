// Tests for token-audit's transcript parser. Synthetic fixtures only; no model calls.
//
// Run with: node --test

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { parseTranscript, resultSize, compareVersions } from '../../token-audit/skills/token-audit/scripts/lib/transcript.mjs'
import { readLines } from '../../token-audit/skills/token-audit/scripts/lib/locate.mjs'

const fixture = rel => fileURLToPath(new URL(`../fixtures/token-audit/projects/${rel}`, import.meta.url))
const parse = (rel, opts) => parseTranscript(readLines(fixture(rel)), opts)

test('dedupes assistant records by message.id and keeps the last usage', () => {
  const p = parse('fixture-project/basic.jsonl')
  assert.equal(p.calls.length, 4)
  assert.deepEqual(p.calls[0].usage, { in: 10, cw: 1000, cw1h: 0, cr: 0, out: 50 })
  assert.deepEqual(p.calls[0].tools.map(t => t.name), ['Bash'])
  assert.equal(p.stats.assistantRecords, 5)
})

test('links tool results to their tool use, with the call that first reads them', () => {
  const p = parse('fixture-project/basic.jsonl')
  assert.deepEqual(p.toolUses.get('tu_b1').result, { chars: 350, images: 0, callIdx: 1, segment: 0 })
  assert.deepEqual(p.toolUses.get('tu_b3').result, { chars: 700, images: 1, callIdx: 3, segment: 0 })
})

test('reads title, timestamps, cwd and versions', () => {
  const p = parse('fixture-project/basic.jsonl')
  assert.equal(p.stats.title, 'Fix the parser')
  assert.equal(p.stats.cwd, '/work/demo')
  assert.deepEqual(p.stats.versions, ['2.1.290'])
  assert.ok(p.stats.first < p.stats.last)
})

test('a compact boundary starts a new segment; the compact summary is not a prompt', () => {
  const p = parse('fixture-project/compacted.jsonl')
  assert.equal(p.stats.compactions, 1)
  assert.deepEqual(p.calls.map(c => c.segment), [0, 0, 1, 1])
  assert.deepEqual(p.turns.map(t => t.text), ['run the tests', 'go on'])
  assert.deepEqual(p.calls.map(c => c.turn), [0, 0, 1, 1])
})

test('slash commands count as prompts as typed; meta records do not', () => {
  const p = parse('fixture-project/parallel.jsonl')
  assert.deepEqual(p.turns.map(t => t.text), ['/review src'])
  assert.equal(p.calls[0].tools.length, 3)
})

test('sidechain records in a parent transcript are kept apart as subagent usage', () => {
  const p = parse('fixture-project/with-subagents.jsonl')
  assert.equal(p.calls.length, 1)
  assert.deepEqual(p.sidechain, [{ id: 'msg_side', usage: { in: 0, cw: 40, cw1h: 0, cr: 0, out: 10 }, model: null }])
  const sub = parse('fixture-project/with-subagents/subagents/agent-a1.jsonl', { sidechain: true })
  assert.equal(sub.calls.length, 2)
  assert.equal(sub.sidechain.length, 0)
})

test('a call carries its model; one of unknown shape is null, never printed', () => {
  const sub = parse('fixture-project/with-subagents/subagents/agent-a1.jsonl', { sidechain: true })
  assert.deepEqual(sub.calls.map(c => c.model), ['claude-fixture-1', 'claude-fixture-1'])
  const rec = (id, model) => JSON.stringify({ type: 'assistant', message: { id, model, usage: { output_tokens: 1 } } })
  const p = parseTranscript([
    rec('a', '<synthetic>'), rec('b', 'x\u001b[31m'), rec('c', 'm'.repeat(81)), rec('d', 7), rec('e'),
    rec('f', 'us.anthropic.claude-opus-5-5-v1:0'), rec('g', 'claude-opus-5-5[1m]'),
  ])
  assert.deepEqual(p.calls.map(c => c.model), [null, null, null, null, null, 'us.anthropic.claude-opus-5-5-v1:0', 'claude-opus-5-5[1m]'])
})

test('broken lines and records without usage are counted, not fatal', () => {
  const p = parse('odd-project/garbage.jsonl')
  assert.equal(p.stats.badLines, 3)
  assert.equal(p.stats.noUsage, 1)
  assert.equal(p.calls.filter(c => c.usage).length, 1)
})

test('a transcript with assistant records but no usage yields no usable call', () => {
  const p = parse('odd-project/unreadable.jsonl')
  assert.equal(p.stats.assistantRecords, 2)
  assert.equal(p.calls.filter(c => c.usage).length, 0)
})

test('prompts keep the 110-character snippet, whitespace collapsed, and say when they were cut', () => {
  const long = JSON.stringify({ type: 'user', message: { content: `a\n\n${'b'.repeat(300)}` } })
  const p = parseTranscript([long])
  assert.equal(p.turns[0].text.length, 110)
  assert.ok(p.turns[0].text.startsWith('a b'))
  assert.equal(p.turns[0].cut, true)
  const exact = parseTranscript([JSON.stringify({ type: 'user', message: { content: 'c'.repeat(110) } })])
  assert.equal(exact.turns[0].text.length, 110)
  assert.equal(exact.turns[0].cut, false)
})

test('a prompt keeps its words when injected context comes with it', () => {
  const text = (...parts) => parts.map(t => ({ type: 'text', text: t }))
  const reminder = '<system-reminder>\nnot the user\n</system-reminder>'
  const cases = [
    [text(reminder, 'fix the parser'), 'fix the parser'],
    [text('<ide_opened_file>a.kt</ide_opened_file>', 'fix it', reminder), 'fix it'],
    [`${reminder}\nfix the parser`, 'fix the parser'],
    [`fix the parser\n${reminder}`, 'fix the parser'],
    // Pasted markup is the user's own text.
    ['<div class="a">why is this red?</div>', '<div class="a">why is this red?</div>'],
    ['what does <system-reminder> do?', 'what does <system-reminder> do?'],
    [text(reminder, '<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>src</command-args>'), '/review src'],
  ]
  for (const [content, want] of cases) {
    const p = parseTranscript([JSON.stringify({ type: 'user', message: { content } })])
    assert.deepEqual(p.turns.map(t => t.text), [want], JSON.stringify(content))
  }
})

test('text Claude Code wrote in the user\'s place is not a prompt', () => {
  for (const content of [
    '<system-reminder>a</system-reminder>', '<system-reminder>cut off', '<ide_selection>x</ide_selection>',
    '<task-notification>done</task-notification>\nRead the output file.', '<local-command-stdout>x</local-command-stdout>',
    '<local-command-caveat>x</local-command-caveat>', '<bash-input>ls</bash-input>', '<bash-stdout>x</bash-stdout><bash-stderr></bash-stderr>',
    [{ type: 'text', text: '<system-reminder>a</system-reminder>' }], [{ type: 'text' }],
  ]) {
    const p = parseTranscript([JSON.stringify({ type: 'user', message: { content } })])
    assert.deepEqual(p.turns, [], JSON.stringify(content))
  }
})

test('versions of an unknown shape are counted, not kept', () => {
  const rec = version => JSON.stringify({ type: 'user', version, message: { content: 'hi' } })
  const p = parseTranscript([rec('2.1.300'), rec('x'.repeat(5000)), rec('2.1.300\n\u001b[2J'), rec('2.1.300-beta.1')])
  assert.deepEqual(p.stats.versions, ['2.1.300', '2.1.300-beta.1'])
  assert.equal(p.stats.badVersions, 2)
})

test('timestamps of an unknown shape are counted, not kept', () => {
  const rec = timestamp => JSON.stringify({ type: 'user', timestamp, message: { content: 'hi' } })
  const p = parseTranscript([
    rec('2026-09-01T10:00\n\u001b[2Jfake'), rec('2026-09-01T10:00:00.123Z'), rec(42), rec('2026-09-01T11:00:00+02:00'), rec('soon'),
  ])
  assert.equal(p.stats.first, '2026-09-01T10:00:00.123Z')
  assert.equal(p.stats.last, '2026-09-01T11:00:00+02:00')
  assert.deepEqual(p.turns.map(t => t.ts), [null, '2026-09-01T10:00:00.123Z', null, '2026-09-01T11:00:00+02:00', null])
  assert.equal(p.stats.badTimestamps, 3)
})

test('sidechain usage without a message id is kept, not dropped', () => {
  const side = id => JSON.stringify({ type: 'assistant', isSidechain: true, message: { ...(id ? { id } : {}), usage: { output_tokens: 7 } } })
  const p = parseTranscript([side(null), side(null), side('s1'), side('s1')])
  assert.deepEqual(p.sidechain.map(s => s.usage.out), [7, 7, 7])
})

test('tolerates missing fields and unknown record types', () => {
  const p = parseTranscript([
    '{"type":"assistant"}',
    '{"type":"assistant","message":{"id":"m","usage":{"input_tokens":"x","output_tokens":3}}}',
    '{"type":"something-new","message":{"usage":{"input_tokens":9}}}',
    '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"unknown","content":"x"}]}}',
  ])
  assert.equal(p.calls.length, 1)
  assert.deepEqual(p.calls[0].usage, { in: 0, cw: 0, cw1h: 0, cr: 0, out: 3 })
  assert.equal(p.stats.noUsage, 1)
})

test('the one-hour part of a cache write is read, and is never more than the write', () => {
  const rec = (id, cw, cache_creation) => JSON.stringify({ type: 'assistant', message: { id, usage: { cache_creation_input_tokens: cw, cache_creation } } })
  const p = parseTranscript([
    rec('a', 100, { ephemeral_5m_input_tokens: 30, ephemeral_1h_input_tokens: 70 }),
    rec('b', 100, { ephemeral_1h_input_tokens: 500 }), rec('c', 100, { ephemeral_1h_input_tokens: '70' }), rec('d', 100, null),
  ])
  assert.deepEqual(p.calls.map(c => [c.usage.cw, c.usage.cw1h]), [[100, 70], [100, 100], [100, 0], [100, 0]])
})

test('a usage block without any token count is no usage, not a call that cost nothing', () => {
  const p = parseTranscript([
    '{"type":"assistant","message":{"id":"a","usage":{"tokens":{"input":5,"output":7}}}}',
    '{"type":"assistant","message":{"id":"b","usage":{"input_tokens":null,"output_tokens":"7"}}}',
    '{"type":"assistant","message":{"id":"c","usage":{"cache_read_input_tokens":0}}}',
  ])
  assert.deepEqual(p.calls.map(c => c.usage), [null, null, { in: 0, cw: 0, cw1h: 0, cr: 0, out: 0 }])
  assert.equal(p.stats.noUsage, 2)
})

test('resultSize counts text characters and images', () => {
  assert.deepEqual(resultSize('abc'), { chars: 3, images: 0 })
  assert.deepEqual(resultSize([{ type: 'text', text: 'ab' }, { type: 'image' }, { type: 'tool_reference' }]), { chars: 2, images: 1 })
  assert.deepEqual(resultSize(undefined), { chars: 0, images: 0 })
})

test('compareVersions orders numerically', () => {
  assert.ok(compareVersions('2.1.296', '2.1.30') > 0)
  assert.ok(compareVersions('2.1.9', '2.1.10') < 0)
  assert.equal(compareVersions('2.1.0', '2.1'), 0)
})
