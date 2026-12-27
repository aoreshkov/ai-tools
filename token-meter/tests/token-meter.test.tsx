import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import { alertText, bar, branchOf, clip, dirsUp, gitDirOf, isExpired, isMissing, level, modelName, place, toMeter, tokens, until } from '../hooks/format'

// 2026-10-11T12:00:00Z, the mock clock's start
const NOW = Date.parse('2026-10-11T12:00:00Z')

const CALM = {
  context: { tokens: 50_000, window: 200_000, percent: 25 },
  rateLimits: [{ kind: 'five_hour', percentUsed: 23.5, resetsAt: '2026-10-11T14:10:00Z' }],
  cost: { usd: 1.234 },
}

const HOT = {
  context: { tokens: 184_000, window: 200_000, percent: 92 },
  rateLimits: [{ kind: 'seven_day', percentUsed: 95, resetsAt: '2026-10-13T12:00:00Z' }],
  cost: { usd: 9.5 },
}

const BAND = {
  plugin: 'token-meter',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  viewport: { columns: 120, rows: 40 },
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 115, scroll: { offset: 0, bodyRows: 9 }, view: {} },
} as const

// What the person's Enter on /token-meter carries, less the args
const COMMAND = {
  command: 'token-meter',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 120 },
} as const

const REPO = { root: 'C:\\work\\ai-tools', remote: null, internal: false, name: null }

// Answers the band's live reads of the session's folder, model and repository; `files`
// stands for the disk, a path not in it is missing, an Error in it is a read that fails
// that way, and `reads` lists each path asked for
const stubSession = (
  on: On,
  cwd = 'C:\\work\\ai-tools',
  root = 'C:\\work\\ai-tools',
  files: Record<string, string | Error> = { 'C:/work/ai-tools/.git/HEAD': 'ref: refs/heads/main\n' },
  repo: typeof REPO | null | (() => typeof REPO | null) = REPO,
) => {
  on('session.cwd', () => ({ value: cwd }))
  on('session.root', () => ({ value: root }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.repo', () => ({ value: typeof repo === 'function' ? repo() : repo }))
  const reads: string[] = []
  on('fs.read', ($, e) => {
    // The engine hands the hook the path resolved in the platform's own spelling: on
    // Windows with backslashes, elsewhere with `C:/…` taken as relative to the working
    // directory. A file matches on its whole path or the end of one.
    const path = e.path.replace(/\\/g, '/')
    reads.push(path)
    const key = Object.keys(files).find(k => path === k || path.endsWith(`/${k}`))
    const text = key === undefined ? undefined : files[key]
    // A deny rejects the plugin's call with its reason, as the engine's read rejects with
    // the errno; a hook that threw would be skipped, and the call would fail another way
    if (text === undefined) return { deny: `read ${e.path} failed: ENOENT` }
    if (text instanceof Error) return { deny: text.message }
    return { value: text }
  })
  return { files, reads }
}

// Stands for what Claude Code draws when the hook passes with next(e)
const ENGINE_BAND = () => ({ type: 'Text' as const, props: {}, children: ['drawn by Claude Code'] })

describe('format', () => {
  test('bar clamps to its width', async () => {
    expect(bar(25)).toBe('██░░░░░░░░')
    expect(bar(140)).toBe('██████████')
    expect(bar(-3)).toBe('░░░░░░░░░░')
  })

  test('level turns warning at 70% and error at 90%', async () => {
    expect(level(69)).toBe('success')
    expect(level(70)).toBe('warning')
    expect(level(89)).toBe('warning')
    expect(level(90)).toBe('error')
  })

  test('tokens rounds before it picks the unit, so 999.5k reads 1.0M', async () => {
    expect(tokens(50_000)).toBe('50k')
    expect(tokens(999_499)).toBe('999k')
    expect(tokens(999_500)).toBe('1.0M')
    expect(tokens(1_000_000)).toBe('1.0M')
  })

  test('until counts down to an ISO reset', async () => {
    expect(until('2026-10-11T14:10:00Z', NOW)).toBe('2h10m')
    expect(until('2026-10-13T15:00:00Z', NOW)).toBe('2d3h')
    expect(until('2026-10-11T11:00:00Z', NOW)).toBe('0m')
  })

  test('place names the folder, led by the root when below it', async () => {
    expect(place('C:\\work\\ai-tools', 'C:/work/ai-tools/')).toBe('ai-tools')
    expect(place('C:\\work\\ai-tools\\token-audit', 'C:\\work\\ai-tools')).toBe('ai-tools/…/token-audit')
    expect(place('/repo/ai-tools/token-audit/lib', '/repo/ai-tools')).toBe('ai-tools/…/lib')
    expect(place('/elsewhere/tmp', '/repo/ai-tools')).toBe('tmp')
  })

  test('modelName shortens a Claude model ID and leaves other IDs alone', async () => {
    expect(modelName('claude-opus-5-5')).toBe('Opus 5.5')
    expect(modelName('claude-sonnet-4-5-20250929')).toBe('Sonnet 4.5')
    expect(modelName('claude-fable-5-1[1m]')).toBe('Fable 5.1 1M')
    expect(modelName('us.anthropic.claude-haiku-5-5')).toBe('us.anthropic.claude-haiku-5-5')
  })

  test('alertText names only what crossed 90%', async () => {
    expect(alertText(toMeter(CALM), NOW)).toBeUndefined()
    expect(alertText(toMeter(HOT), NOW)).toBe('context 92%, 7d limit 95%')
  })

  test('alertText leaves out a limit that has reset, and keeps one with no known reset', async () => {
    const reset = Date.parse('2026-10-13T12:00:00Z')
    expect(alertText(toMeter(HOT), reset - 1)).toBe('context 92%, 7d limit 95%')
    expect(alertText(toMeter(HOT), reset)).toBe('context 92%')
    const noReset = { ...CALM, rateLimits: [{ kind: 'spend_limit', percentUsed: 104 }] }
    expect(alertText(toMeter(noReset), reset)).toBe('spend limit 104%')
  })

  test('isExpired turns true at the reset, and never for a reset that is unknown', async () => {
    const limit = { kind: 'five_hour', percentUsed: 95, resetsAt: '2026-10-11T12:00:00Z' }
    expect(isExpired(limit, NOW - 1)).toBe(false)
    expect(isExpired(limit, NOW)).toBe(true)
    expect(isExpired({ ...limit, resetsAt: null }, NOW)).toBe(false)
    expect(isExpired({ ...limit, resetsAt: 'soon' }, NOW)).toBe(false)
  })

  test('branchOf reads a branch, or a detached commit, from HEAD', async () => {
    expect(branchOf('ref: refs/heads/feat/token-meter\n')).toBe('feat/token-meter')
    expect(branchOf('a10af01c0ffee0123456789abcdef0123456789a\n')).toBe('a10af01')
    expect(branchOf('ref: refs/remotes/origin/main')).toBeNull()
    expect(branchOf('')).toBeNull()
    // The stub git writes for `--ref-format=reftable`
    expect(branchOf('ref: refs/heads/.invalid\n')).toBeNull()
  })

  test('gitDirOf follows a .git file to its directory', async () => {
    expect(gitDirOf('gitdir: C:/work/ai-tools/.git/worktrees/fix\n', 'C:/w/fix')).toBe('C:/work/ai-tools/.git/worktrees/fix')
    expect(gitDirOf('gitdir: /repo/.git/worktrees/fix', '/w/fix')).toBe('/repo/.git/worktrees/fix')
    expect(gitDirOf('gitdir: \\\\server\\repo\\.git', 'C:/w')).toBe('\\\\server\\repo\\.git')
    expect(gitDirOf('gitdir: ../.git/modules/lib', '/repo/lib')).toBe('/repo/lib/../.git/modules/lib')
    expect(gitDirOf('[core]', '/repo')).toBeNull()
  })

  test('isMissing takes a missing file for absent, and a lock or a refusal for a failure', async () => {
    expect(isMissing(new Error('read C:\\work\\ai-tools\\.git\\HEAD failed: ENOENT'))).toBe(true)
    expect(isMissing(new Error('ENOTDIR: not a directory, open \'/w/fix/.git/HEAD\''))).toBe(true)
    expect(isMissing(Object.assign(new Error('cannot open'), { code: 'EISDIR' }))).toBe(true)
    expect(isMissing(new Error('EBUSY: resource busy or locked'))).toBe(false)
    expect(isMissing(Object.assign(new Error('cannot open'), { code: 'EACCES' }))).toBe(false)
    expect(isMissing(new Error('denied by a hook'))).toBe(false)
    expect(isMissing(null)).toBe(false)
  })

  test('dirsUp walks from the working directory up to the repository root', async () => {
    expect(dirsUp('C:\\work\\ai-tools\\token-meter\\hooks', 'C:\\Work\\ai-tools\\')).toEqual([
      'C:/work/ai-tools/token-meter/hooks', 'C:/work/ai-tools/token-meter', 'C:/work/ai-tools',
    ])
    expect(dirsUp('/repo/ai-tools', '/elsewhere')).toEqual(['/repo/ai-tools', '/repo'])
  })

  test('clip keeps both ends of a long name', async () => {
    expect(clip('main', 20)).toBe('main')
    expect(clip('feat/a-very-long-branch-name', 11)).toBe('feat/…-name')
  })
})

describe('hooks', () => {
  test('a measurement past 90% sets the alert line and a calm one clears it', async ($, on) => {
    mock.clock(on, { now: NOW })
    const statuses: (string | undefined)[] = []
    on('ui.status', ($, e) => {
      statuses.push(e.text)
      return { value: undefined }
    })
    on('session.measure', ($, e) => ({ changed: e.changed }))

    // The hook observes: what the engine answers comes back unchanged
    expect(await $.session.measure({ ...HOT, changed: ['context', 'rateLimits', 'cost'] }))
      .toEqual({ changed: ['context', 'rateLimits', 'cost'] })
    expect(await $.session.measure({ ...CALM, changed: ['context'] })).toEqual({ changed: ['context'] })

    expect(statuses).toEqual(['context 92%, 7d limit 95%', undefined])
  })

  test('session.start registers /token-meter, refreshes once a minute and passes the result on', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const { files } = stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.usage', () => ({ value: { startedAt: 0, ...CALM } }))
    const registered: string[] = []
    on('command.register', ($, e) => {
      registered.push(e.name)
      return { value: { command: e.name } }
    })
    on('session.start', () => ({ cwd: 'from the engine' }))
    mock.store(on)

    expect(await $.session.start({ cwd: 'C:\\work\\ai-tools', surface: 'terminal', isInteractive: true }))
      .toEqual({ cwd: 'from the engine' })
    expect(registered).toEqual(['token-meter'])

    const bands = await Promise.all((['terminal', 'desktop'] as const).map(surface => $.ui.mount({ ...BAND, surface })))
    for (const ui of bands) {
      expect(await ui.find({ type: 'Text', text: /⎇ main$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: ' ↻2h10m' })).toBeDefined()
    }

    // A minute idle with nothing changed, so no state write redraws the band for the clock
    await clock.advance(60_000)
    for (const ui of bands) expect(await ui.find({ type: 'Text', text: ' ↻2h9m' })).toBeDefined()

    // A checkout outside the session, then a minute idle with no response to measure
    files['C:/work/ai-tools/.git/HEAD'] = 'ref: refs/heads/next\n'
    await clock.advance(60_000)
    for (const ui of bands) {
      expect(await ui.find({ type: 'Text', text: /⎇ next$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: ' ↻2h8m' })).toBeDefined()
      await ui.unmount()
    }
  })

  test('a limit that resets while the session is idle leaves the alert line and the band', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    stubSession(on)
    const statuses: (string | undefined)[] = []
    on('ui.status', ($, e) => {
      statuses.push(e.text)
      return { value: undefined }
    })
    const limits = [
      { kind: 'five_hour', percentUsed: 95, resetsAt: '2026-10-11T12:02:00Z' },
      { kind: 'seven_day', percentUsed: 40, resetsAt: '2026-10-13T12:00:00Z' },
    ]
    on('session.usage', () => ({ value: { startedAt: 0, ...CALM, rateLimits: limits } }))
    on('command.register', ($, e) => ({ value: { command: e.name } }))
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('session.measure', ($, e) => ({ changed: e.changed }))
    mock.store(on)

    await $.session.start({ cwd: 'C:\\work\\ai-tools', surface: 'terminal', isInteractive: true })
    const bands = await Promise.all((['terminal', 'desktop'] as const).map(surface => $.ui.mount({ ...BAND, surface })))

    // Before the reset the minute's refresh keeps the alert
    await clock.advance(60_000)
    expect(statuses.at(-1)).toBe('5h limit 95%')
    for (const ui of bands) {
      expect(await ui.find({ type: 'Text', text: /^95%$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: ' ↻1m' })).toBeDefined()
    }

    // At the reset the old figure goes, with no response to measure; the other limit stays
    await clock.advance(60_000)
    expect(statuses.at(-1)).toBeUndefined()
    for (const ui of bands) {
      expect(await ui.find({ type: 'Text', text: /^95%$/ })).toBeUndefined()
      expect(await ui.find({ type: 'Text', text: ' ↻0m' })).toBeUndefined()
      expect(await ui.find({ type: 'Text', text: /^5h --$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^40%$/ })).toBeDefined()
    }

    // The next measurement brings the new window's figure
    await $.session.measure({ ...CALM, rateLimits: [{ kind: 'five_hour', percentUsed: 91, resetsAt: '2026-10-11T17:02:00Z' }], changed: ['rateLimits'] })
    expect(statuses.at(-1)).toBe('5h limit 91%')
    for (const ui of bands) {
      expect(await ui.find({ type: 'Text', text: /^91%$/ })).toBeDefined()
      await ui.unmount()
    }
  })

  test('session.start still resolves when /token-meter cannot be registered, and logs why', async ($, on) => {
    mock.clock(on, { now: NOW })
    stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.usage', () => ({ value: { startedAt: 0, ...CALM } }))
    on('command.register', () => { throw new Error('name taken') })
    const logs: { text: string; to: string }[] = []
    on('ui.log', ($, e) => {
      logs.push({ text: e.text, to: e.to })
      return { value: undefined }
    })
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    mock.store(on)

    expect(await $.session.start({ cwd: 'C:\\work\\ai-tools', surface: 'desktop', isInteractive: true }))
      .toEqual({ cwd: 'C:\\work\\ai-tools' })
    expect(logs).toHaveLength(1)
    expect(logs[0]?.to).toBe('debug')
    expect(logs[0]?.text).toMatch(/^\/token-meter not registered: /)
  })

  test('a failed usage read still leaves /token-meter registered and the idle refresh running, and logs why', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const { reads } = stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.usage', () => { throw new Error('usage unavailable') })
    const registered: string[] = []
    on('command.register', ($, e) => {
      registered.push(e.name)
      return { value: { command: e.name } }
    })
    const logs: { text: string; to: string }[] = []
    on('ui.log', ($, e) => {
      logs.push({ text: e.text, to: e.to })
      return { value: undefined }
    })
    on('session.start', () => ({ cwd: 'from the engine' }))
    mock.store(on)

    expect(await $.session.start({ cwd: 'C:\\work\\ai-tools', surface: 'terminal', isInteractive: true }))
      .toEqual({ cwd: 'from the engine' })
    expect(registered).toEqual(['token-meter'])
    expect(logs.map(l => l.to)).toEqual(['debug'])
    expect(logs[0]?.text).toMatch(/^reload failed: /)

    // The branch is still read once at the start and again after a minute idle
    const heads = () => reads.filter(r => r.endsWith('/.git/HEAD')).length
    const before = heads()
    expect(before).toBeGreaterThan(0)
    await clock.advance(60_000)
    expect(heads()).toBeGreaterThan(before)
  })

  for (const source of ['clear', 'resume', 'fork'] as const) {
    test(`a failed usage read after ${source} passes the result on, still reads the branch, and logs why`, async ($, on) => {
      mock.clock(on, { now: NOW })
      const { reads } = stubSession(on)
      on('ui.status', () => ({ value: undefined }))
      on('session.usage', () => { throw new Error('usage unavailable') })
      on('classic.SessionStart', () => ({ additionalContext: ['from the engine'] }))
      const logs: string[] = []
      on('ui.log', ($, e) => {
        logs.push(e.text)
        return { value: undefined }
      })
      mock.store(on)

      expect(await $.classic.SessionStart({ source })).toEqual({ additionalContext: ['from the engine'] })
      expect(reads.some(r => r.endsWith('/.git/HEAD'))).toBe(true)
      expect(logs).toHaveLength(1)
      expect(logs[0]).toMatch(/^reload failed: /)
    })
  }

  test('the context figure takes its level\'s colour, and the band shows tokens over the window', async ($, on) => {
    mock.clock(on, { now: NOW })
    stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.measure', ($, e) => ({ changed: e.changed }))

    await $.session.measure({ ...CALM, changed: ['context'] })
    const calm = await $.ui.mount({ ...BAND, surface: 'terminal' })
    // A string query also matches the Text around the one meant, so these are anchored
    expect((await calm.find({ type: 'Text', text: /^██░░░░░░░░ 25%$/ }))?.props.color).toBe('success')
    expect(await calm.find({ type: 'Text', text: /^ 50k\/200k$/ })).toBeDefined()
    await calm.unmount()

    await $.session.measure({ ...HOT, changed: ['context', 'rateLimits'] })
    const hot = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect((await hot.find({ type: 'Text', text: /^█████████░ 92%$/ }))?.props.color).toBe('error')
    expect((await hot.find({ type: 'Text', text: /^95%$/ }))?.props.color).toBe('error')
    expect(await hot.find({ type: 'Text', text: /^ 184k\/200k$/ })).toBeDefined()
  })

  test('the band draws the figures on terminal and desktop, and hides on press', async ($, on) => {
    mock.clock(on, { now: NOW })
    mock.store(on)
    stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.measure', ($, e) => ({ changed: e.changed }))
    on('ui.render', ENGINE_BAND)

    await $.session.measure({ ...CALM, changed: ['context', 'rateLimits', 'cost'] })

    for (const surface of ['terminal', 'desktop'] as const) {
      const ui = await $.ui.mount({ ...BAND, surface })
      expect(await ui.find({ type: 'Text', text: 'ai-tools' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: 'Opus 5.5' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: '██░░░░░░░░ 25%' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: ' ↻2h10m' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: '$1.23' })).toBeDefined()
      await ui.unmount()
    }

    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await ui.press({ key: 'hide' })
    expect(await ui.find({ type: 'Text', text: 'drawn by Claude Code' })).toBeDefined()
  })

  test('a narrow band drops the bar and the countdown', async ($, on) => {
    mock.clock(on, { now: NOW })
    stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.measure', ($, e) => ({ changed: e.changed }))

    await $.session.measure({ ...CALM, changed: ['context'] })

    const ui = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, bodyColumns: 60 } })
    expect(await ui.find({ type: 'Text', text: '25%' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Opus 5.5' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /█/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /↻/ })).toBeUndefined()
  })

  test('before the first response the band shows ctx -- with no bar and no $0.00', async ($, on) => {
    mock.clock(on, { now: NOW })
    stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.measure', ($, e) => ({ changed: e.changed }))

    await $.session.measure({ context: { window: 200_000 }, rateLimits: [], cost: { usd: 0 }, changed: ['context'] })

    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: '--' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /░/ })).toBeUndefined()
    // An empty child would take a column gap of its own
    expect((await ui.find({ type: 'Box' }))?.children).not.toContain('')
    expect(await ui.find({ type: 'Text', text: /\$/ })).toBeUndefined()
  })

  test('the effort comes from the main thread\'s requests, not a subagent\'s', async ($, on) => {
    mock.clock(on, { now: NOW })
    stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.measure', ($, e) => ({ changed: e.changed }))
    const received: unknown[] = []
    on('turn.step', async function* ($, e) {
      received.push({ ...e })
      return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: null }
    })

    // Reads one model request to its end, as the engine does
    const step = async (input: { effort?: 'low' | 'high'; agentId?: string }) => {
      const stream = $.turn.step({ turnId: 't', index: 0, model: 'claude-opus-5-5', messageCount: 1, ...input })
      let r = await stream.next()
      while (r.done !== true) r = await stream.next()
      return r.value
    }

    await $.session.measure({ ...CALM, changed: ['context'] })
    expect((await step({ effort: 'high' })).answer).toBe('ok')
    await step({ effort: 'low', agentId: 'agent-1' })
    // The hook only observes: both requests reach the engine as they were sent
    const sent = { turnId: 't', index: 0, model: 'claude-opus-5-5', messageCount: 1 }
    expect(received).toEqual([{ ...sent, effort: 'high' }, { ...sent, effort: 'low', agentId: 'agent-1' }])

    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: ' high' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: ' low' })).toBeUndefined()
  })

  test('the band names the branch, and follows a checkout at the next measurement', async ($, on) => {
    mock.clock(on, { now: NOW })
    const { files } = stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.measure', ($, e) => ({ changed: e.changed }))

    await $.session.measure({ ...CALM, changed: ['context'] })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: ' ⎇' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /⎇ main$/ })).toBeDefined()
    await ui.unmount()

    files['C:/work/ai-tools/.git/HEAD'] = 'ref: refs/heads/feat/token-meter\n'
    await $.session.measure({ ...CALM, changed: ['context'] })
    const moved = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await moved.find({ type: 'Text', text: /⎇ feat\/token-meter$/ })).toBeDefined()
  })

  test('in a worktree the branch comes from the HEAD its .git file names', async ($, on) => {
    mock.clock(on, { now: NOW })
    stubSession(on, 'C:\\work\\ai-tools\\.claude\\worktrees\\fix\\token-meter', 'C:\\work\\ai-tools\\.claude\\worktrees\\fix', {
      'C:/work/ai-tools/.claude/worktrees/fix/.git': 'gitdir: C:/work/ai-tools/.git/worktrees/fix\n',
      'C:/work/ai-tools/.git/worktrees/fix/HEAD': 'ref: refs/heads/fix/band\n',
      'C:/work/ai-tools/.git/HEAD': 'ref: refs/heads/main\n',
    })
    on('ui.status', () => ({ value: undefined }))
    on('session.measure', ($, e) => ({ changed: e.changed }))

    await $.session.measure({ ...CALM, changed: ['context'] })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: /⎇ fix\/band$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /⎇ main$/ })).toBeUndefined()
  })

  test('outside a repository the band shows no branch and reads no file', async ($, on) => {
    mock.clock(on, { now: NOW })
    const { reads } = stubSession(on, 'C:\\tmp', 'C:\\tmp', {}, null)
    on('ui.status', () => ({ value: undefined }))
    on('session.measure', ($, e) => ({ changed: e.changed }))

    await $.session.measure({ ...CALM, changed: ['context'] })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: /⎇/ })).toBeUndefined()
    expect(reads).toEqual([])
  })

  test('a failed repository read keeps the branch last read, and logs why', async ($, on) => {
    mock.clock(on, { now: NOW })
    let failing = false
    stubSession(on, undefined, undefined, undefined, () => {
      if (failing) throw new Error('repo unavailable')
      return REPO
    })
    on('ui.status', () => ({ value: undefined }))
    on('session.measure', ($, e) => ({ changed: e.changed }))
    const logs: string[] = []
    on('ui.log', ($, e) => {
      logs.push(e.text)
      return { value: undefined }
    })

    await $.session.measure({ ...CALM, changed: ['context'] })
    failing = true
    await $.session.measure({ ...CALM, changed: ['context'] })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: /⎇ main$/ })).toBeDefined()
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/^branch refresh failed: /)
  })

  test('a HEAD that is there but cannot be read keeps the branch last read, and logs why', async ($, on) => {
    mock.clock(on, { now: NOW })
    const { files } = stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.measure', ($, e) => ({ changed: e.changed }))
    const logs: string[] = []
    on('ui.log', ($, e) => {
      logs.push(e.text)
      return { value: undefined }
    })

    await $.session.measure({ ...CALM, changed: ['context'] })
    files['C:/work/ai-tools/.git/HEAD'] = new Error('EBUSY: resource busy or locked')
    await $.session.measure({ ...CALM, changed: ['context'] })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: /⎇ main$/ })).toBeDefined()
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/^branch refresh failed: .*EBUSY/)
  })

  test('a measurement that cannot be read is logged, still reads the branch, and passes the result on', async ($, on) => {
    mock.clock(on, { now: NOW })
    const { reads } = stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.measure', ($, e) => ({ changed: e.changed }))
    const logs: { text: string; to: string }[] = []
    on('ui.log', ($, e) => {
      logs.push({ text: e.text, to: e.to })
      return { value: undefined }
    })

    // A shape the engine's types rule out, so the figures cannot be read
    const broken = { ...CALM, rateLimits: null as unknown as typeof CALM.rateLimits }
    expect(await $.session.measure({ ...broken, changed: ['context'] })).toEqual({ changed: ['context'] })
    expect(logs.map(l => l.to)).toEqual(['debug'])
    expect(logs[0]?.text).toMatch(/^measurement failed: /)
    expect(reads.some(r => r.endsWith('/.git/HEAD'))).toBe(true)
  })

  test('the band yields to a survey', async ($, on) => {
    mock.clock(on, { now: NOW })
    stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.measure', ($, e) => ({ changed: e.changed }))
    on('ui.render', ENGINE_BAND)

    await $.session.measure({ ...CALM, changed: ['context'] })

    const ui = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, hasSurvey: true } })
    expect(await ui.find({ type: 'Text', text: 'drawn by Claude Code' })).toBeDefined()
  })

  // One test each, so every source starts from an empty $.state, as after the reset
  for (const source of ['clear', 'resume', 'fork'] as const) {
    test(`the figures come back after ${source}, and the hook passes the result on`, async ($, on) => {
      mock.clock(on, { now: NOW })
      stubSession(on)
      on('ui.status', () => ({ value: undefined }))
      on('session.usage', () => ({ value: { startedAt: 0, ...CALM } }))
      on('classic.SessionStart', () => ({ additionalContext: ['from the engine'] }))
      on('ui.render', ENGINE_BAND)
      mock.store(on)

      for (const surface of ['terminal', 'desktop'] as const) {
        const before = await $.ui.mount({ ...BAND, surface })
        expect(await before.find({ type: 'Text', text: 'drawn by Claude Code' })).toBeDefined()
        await before.unmount()
      }
      expect(await $.classic.SessionStart({ source })).toEqual({ additionalContext: ['from the engine'] })
      for (const surface of ['terminal', 'desktop'] as const) {
        const ui = await $.ui.mount({ ...BAND, surface })
        expect(await ui.find({ type: 'Text', text: '██░░░░░░░░ 25%' })).toBeDefined()
        await ui.unmount()
      }
    })
  }

  test('hiding and showing the band is kept in the store, past the session', async ($, on) => {
    mock.clock(on, { now: NOW })
    stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.measure', ($, e) => ({ changed: e.changed }))
    on('ui.render', ENGINE_BAND)
    // The store beneath the plugin, kept here so the test can read what was written
    const kept = new Map<string, unknown>()
    on('store.get', ($, e) => ({ value: kept.get(e.key) }))
    on('store.set', ($, e) => {
      kept.set(e.key, e.value)
      return { value: undefined }
    })

    await $.session.measure({ ...CALM, changed: ['context'] })
    const shown = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await shown.press({ key: 'hide' })
    expect(kept.get('hidden')).toBe(true)
    await $.command.run({ ...COMMAND, args: 'show' })
    expect(kept.get('hidden')).toBe(false)
    await $.command.run({ ...COMMAND, args: 'hide' })
    expect(kept.get('hidden')).toBe(true)
  })

  // /clear, /resume and /branch reset $.state; a test's state starts out that way, so
  // the store alone says the band was hidden
  for (const source of ['clear', 'resume', 'fork'] as const) {
    test(`a band hidden before ${source} is still hidden after it`, async ($, on) => {
      mock.clock(on, { now: NOW })
      stubSession(on)
      on('ui.status', () => ({ value: undefined }))
      on('session.usage', () => ({ value: { startedAt: 0, ...CALM } }))
      on('classic.SessionStart', () => ({}))
      on('ui.render', ENGINE_BAND)
      mock.store(on, { hidden: true })

      await $.classic.SessionStart({ source })
      for (const surface of ['terminal', 'desktop'] as const) {
        const ui = await $.ui.mount({ ...BAND, surface })
        expect(await ui.find({ type: 'Text', text: 'drawn by Claude Code' })).toBeDefined()
        await ui.unmount()
      }
    })
  }

  test('a band hidden in an earlier session starts hidden', async ($, on) => {
    mock.clock(on, { now: NOW })
    stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.usage', () => ({ value: { startedAt: 0, ...CALM } }))
    on('command.register', ($, e) => ({ value: { command: e.name } }))
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('ui.render', ENGINE_BAND)
    mock.store(on, { hidden: true })

    await $.session.start({ cwd: 'C:\\work\\ai-tools', surface: 'terminal', isInteractive: true })
    for (const surface of ['terminal', 'desktop'] as const) {
      const ui = await $.ui.mount({ ...BAND, surface })
      expect(await ui.find({ type: 'Text', text: 'drawn by Claude Code' })).toBeDefined()
      await ui.unmount()
    }
  })

  test('a failed store write still hides the band for this session, and logs why', async ($, on) => {
    mock.clock(on, { now: NOW })
    stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.measure', ($, e) => ({ changed: e.changed }))
    on('ui.render', ENGINE_BAND)
    on('store.get', () => ({ value: undefined }))
    on('store.set', () => { throw new Error('store locked') })
    const logs: { text: string; to: string }[] = []
    on('ui.log', ($, e) => {
      logs.push({ text: e.text, to: e.to })
      return { value: undefined }
    })

    await $.session.measure({ ...CALM, changed: ['context'] })
    expect((await $.command.run({ ...COMMAND, args: 'hide' })).text).toBe('band hidden')
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: 'drawn by Claude Code' })).toBeDefined()
    expect(logs.map(l => l.to)).toEqual(['debug'])
    expect(logs[0]?.text).toMatch(/for this session only/)
  })

  test('a failed store read leaves a hidden band hidden, and logs why', async ($, on) => {
    mock.clock(on, { now: NOW })
    stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.usage', () => ({ value: { startedAt: 0, ...CALM } }))
    on('session.measure', ($, e) => ({ changed: e.changed }))
    on('classic.SessionStart', () => ({}))
    on('ui.render', ENGINE_BAND)
    on('store.get', () => { throw new Error('store locked') })
    on('store.set', () => ({ value: undefined }))
    const logs: string[] = []
    on('ui.log', ($, e) => {
      logs.push(e.text)
      return { value: undefined }
    })

    await $.session.measure({ ...CALM, changed: ['context'] })
    await $.command.run({ ...COMMAND, args: 'hide' })
    await $.classic.SessionStart({ source: 'resume' })
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: 'drawn by Claude Code' })).toBeDefined()
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/hidden setting not read/)
  })

  test('/token-meter hide and show toggle the band', async ($, on) => {
    mock.clock(on, { now: NOW })
    mock.store(on)
    stubSession(on)
    on('ui.status', () => ({ value: undefined }))
    on('session.measure', ($, e) => ({ changed: e.changed }))
    on('ui.render', ENGINE_BAND)

    await $.session.measure({ ...CALM, changed: ['context'] })
    const hidden = await $.command.run({ ...COMMAND, args: 'hide' })
    expect(hidden.text).toBe('band hidden')

    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: 'drawn by Claude Code' })).toBeDefined()
    await ui.unmount()

    await $.command.run({ ...COMMAND, args: 'show' })
    const shown = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await shown.find({ type: 'Text', text: '$1.23' })).toBeDefined()

    const unknown = await $.command.run({ ...COMMAND, args: 'status-probe' })
    expect(unknown.text).toBe('Usage: /token-meter [show | hide]')
  })
})
