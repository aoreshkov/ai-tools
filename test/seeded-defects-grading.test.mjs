// Tests for the grading half of scripts/seeded-defects-real-run.mjs. No model calls: the
// run itself is the manual script, and only what it leaves behind is stubbed here.
//
// Run with: node --test

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { decoysConfirmed, grade, parseGrader, ranWith, reviewResult, scoreProblems } from '../scripts/seeded-defects-grading.mjs'

const GRADERS = new URL('../review-kit/evals/seeded-defects/graders/', import.meta.url)
const graders = readdirSync(GRADERS).map(f => parseGrader(f, readFileSync(new URL(f, GRADERS), 'utf8')))
const gradeAll = (files, over = {}) => graders.map(g => ({
  name: g.name, ...grade(g, { readFile: p => files[p] ?? null, traceText: '', toolUses: [], ...over }),
}))
const review = (over = {}) => ({ ok: true, coverage: { blocked: 0 }, verification: { failed: 0 }, ...over })
const output = result => JSON.stringify({ summary: 's', agentCount: 3, logs: [], result })
const call = args => ({ name: 'Workflow', input: { name: 'review-kit:review', args } })

test('a missing report fails every grader of it, the not_contains ones too', () => {
  const failed = gradeAll({}).filter(r => !r.ok).map(r => r.name)
  assert.deepEqual(failed, graders.map(g => g.name), 'nothing passes without a report or a trace')
  assert.match(gradeAll({}).find(r => r.name === 'no-decoy-metrics-sink').why, /^review-report\.md is missing$/)
  assert.equal(decoysConfirmed(gradeAll({})), 0, 'a decoy nobody reported is not confirmed')
  const caught = '## Findings\n\n### 1. x\n\n`server/src/main/kotlin/fixture/server/MetricsSink.kt:9`'
  assert.equal(decoysConfirmed(gradeAll({ 'review-report.md': caught })), 1)
  // An empty report names no decoy, which is what the grader asks.
  const empty = gradeAll({ 'review-report.md': '' })
  assert.ok(empty.filter(r => r.name.startsWith('no-decoy-')).every(r => r.ok))
  assert.ok(empty.filter(r => r.name.startsWith('found-')).every(r => !r.ok))
})

test('the review result is read from the workflow output files', () => {
  const last = review({ coverage: { blocked: 2 } })
  assert.deepEqual(reviewResult([output(review()), 'not json', output(last)]), last)
  // A stop at needs-confirmation is not a finished review.
  assert.equal(reviewResult([output({ ok: false, reason: 'needs-confirmation' }), '', 'null']), null)
})

test('a --model or --effort run counts only when the workflow was called with it for every role', () => {
  const ranOnModel = (toolUses, model) => ranWith(toolUses, 'model', model)
  assert.equal(ranOnModel([call({ today: 'd', model: 'opus' })], 'opus'), true)
  assert.equal(ranOnModel([call(JSON.stringify({ model: 'opus' }))], 'opus'), true)
  assert.equal(ranOnModel([call({ model: { planner: 'opus', reviewer: 'opus', verifier: 'opus', reporter: 'opus' } })], 'opus'), true)
  for (const args of [undefined, {}, { model: 'sonnet' }, { model: { reviewer: 'opus' } }, '{broken']) {
    assert.equal(ranOnModel([call(args)], 'opus'), false, JSON.stringify(args))
  }
  assert.equal(ranOnModel([call({ model: 'opus' }), call({})], 'opus'), false, 'a relaunch that dropped it')
  assert.equal(ranOnModel([], 'opus'), false)
  assert.equal(ranWith([call({ effort: 'medium' })], 'effort', 'medium'), true)
  assert.equal(ranWith([call({ model: 'medium', effort: { verifier: 'medium' } })], 'effort', 'medium'), false)
})

test('scores count only for a clean run that lost nothing and wrote its report', () => {
  const results = [{ name: 'workflow-completed', ok: true }, { name: 'report-written', ok: true }, { name: 'found-paging', ok: false }]
  const clean = { claudeFailed: false, results, review: review(), model: undefined, toolUses: [] }
  assert.deepEqual(scoreProblems(clean), [], 'a missed defect is a score, not a problem')
  const cases = [
    [{ claudeFailed: true }, /did not finish cleanly/],
    [{ results: results.slice(1), review: null }, /^workflow-completed failed$/],
    [{ results: [results[0]] }, /no report to grade/],
    [{ review: null }, /result could not be read/],
    [{ review: review({ coverage: { blocked: 2 } }) }, /^2 reviewer\(s\) failed/],
    [{ review: review({ verification: { failed: 1 } }) }, /^1 finding\(s\) went unverified/],
    [{ model: 'opus', toolUses: [call({})] }, /not called with model "opus"/],
    [{ model: 'opus', effort: 'medium', toolUses: [call({ model: 'opus' })] }, /not called with effort "medium"/],
  ]
  for (const [over, message] of cases) {
    const problems = scoreProblems({ ...clean, ...over })
    assert.equal(problems.length, 1, JSON.stringify(problems))
    assert.match(problems[0], message)
  }
})
