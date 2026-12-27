// Claude Code session transcript (JSONL) -> normalized calls, tool uses, results and
// user turns. Pure: takes lines, returns data. No filesystem.
//
// The transcript format is internal to Claude Code and changes between releases, so
// this reads as few fields as it can, tolerates missing ones, and counts what it skips.

// Newest Claude Code version whose transcripts this parser was checked against. Bump it
// after checking a newer release's transcripts.
export const TESTED_MAX_VERSION = '2.1.358'

// The formatter's prompt width. A longer prompt is kept to this and flagged as cut, so the
// formatter marks it even when stripped characters make what is left fit.
const PROMPT_SNIPPET = 110

// Claude Code's version as transcripts record it (2.1.306, or with a pre-release or build
// tag). Anything else is counted and left out rather than printed.
const VERSION = /^\d{1,4}(\.\d{1,6}){1,3}([-+][0-9A-Za-z.-]{1,32})?$/

// An ISO 8601 date and time, as transcripts record it (2026-09-01T10:00:00.000Z). Anything
// else is counted and left out rather than printed.
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/
const timestamp = v => (typeof v === 'string' && TIMESTAMP.test(v) ? v : null)

// A model ID or an agent type, as transcripts record them (claude-opus-5-5,
// review-kit:verifier). Anything else, such as the placeholder model of a record that
// made no API call, is null and reported as unknown rather than printed.
const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._:@/[\]-]{0,79}$/
export const safeName = v => (typeof v === 'string' && NAME.test(v) ? v : null)

// A record without a message id gets one from its line number, unique in its file only.
const madeUpId = line => `#${line}`
export const isMessageId = id => typeof id === 'string' && !id.startsWith('#')

// Returns { calls, toolUses, turns, sidechain, stats }.
// - calls: one per API response (deduped by message.id), in order of first appearance,
//   each with the model that answered it (null when absent or of unknown shape).
// - toolUses: Map tool_use id -> { id, name, input, callIdx, result }.
// - turns: user prompts that started work.
// - sidechain: { id, usage, model } of sidechain records found in this file (older versions wrote
//   subagent records into the parent transcript). With { sidechain: true }, the file is a
//   subagent transcript and its sidechain records are ordinary calls instead.
export function parseTranscript(lines, { sidechain = false } = {}) {
  const calls = []
  const byId = new Map()
  const sideById = new Map()
  const toolUses = new Map()
  const turns = []
  const versions = new Set()
  const stats = {
    lines: 0, badLines: 0, badVersions: 0, badTimestamps: 0, assistantRecords: 0, noUsage: 0, compactions: 0,
    title: '', first: null, last: null, cwd: null, versions: [],
  }
  let segment = 0
  let turn = null

  for (const line of lines) {
    if (!line || !line.trim()) continue
    stats.lines++
    let o
    try {
      o = JSON.parse(line)
    } catch {
      stats.badLines++
      continue
    }
    if (!o || typeof o !== 'object') {
      stats.badLines++
      continue
    }
    if (typeof o.version === 'string') {
      if (VERSION.test(o.version)) versions.add(o.version)
      else stats.badVersions++
    }
    if (o.timestamp != null) {
      const ts = timestamp(o.timestamp)
      if (!ts) stats.badTimestamps++
      else {
        if (!stats.first) stats.first = ts
        stats.last = ts
      }
    }
    if (!stats.cwd && typeof o.cwd === 'string') stats.cwd = o.cwd

    switch (o.type) {
      case 'ai-title':
        if (typeof o.aiTitle === 'string') stats.title = o.aiTitle
        break
      case 'summary':
        if (!stats.title && typeof o.summary === 'string') stats.title = o.summary
        break
      case 'system':
        if (/compact/.test(o.subtype || '')) {
          segment++
          stats.compactions++
        }
        break
      case 'user':
        if (o.isSidechain && !sidechain) break
        turn = readUser(o, { calls, toolUses, turns, segment, turn })
        break
      case 'assistant': {
        stats.assistantRecords++
        const msg = o.message
        if (!msg || typeof msg !== 'object') {
          stats.noUsage++
          break
        }
        const usage = readUsage(msg.usage)
        if (!usage) stats.noUsage++
        const id = typeof msg.id === 'string' ? msg.id : madeUpId(stats.lines)
        if (o.isSidechain && !sidechain) {
          if (usage) sideById.set(id, { id, usage, model: safeName(msg.model) })
          break
        }
        let call = byId.get(id)
        if (!call) {
          call = { id, idx: calls.length, segment, turn: turn ? turns.length - 1 : null, usage: null, model: null, tools: [] }
          byId.set(id, call)
          calls.push(call)
        }
        if (usage) call.usage = usage
        if (!call.model) call.model = safeName(msg.model)
        for (const b of Array.isArray(msg.content) ? msg.content : []) {
          if (b?.type !== 'tool_use' || typeof b.id !== 'string' || toolUses.has(b.id)) continue
          const tu = { id: b.id, name: String(b.name || '?'), input: b.input && typeof b.input === 'object' ? b.input : {}, callIdx: call.idx, result: null }
          toolUses.set(b.id, tu)
          call.tools.push(tu)
        }
        break
      }
    }
  }

  stats.versions = [...versions].sort(compareVersions)
  return { calls, toolUses, turns, sidechain: [...sideById.values()], stats }
}

function readUser(o, { calls, toolUses, turns, segment, turn }) {
  const content = o.message?.content
  if (Array.isArray(content)) {
    for (const b of content) {
      if (b?.type !== 'tool_result') continue
      const tu = toolUses.get(b.tool_use_id)
      if (!tu) continue
      const size = resultSize(b.content)
      // The result is first read by the next call, so it is carried from there on.
      tu.result = { ...size, callIdx: calls.length, segment }
    }
  }
  if (o.isMeta || o.isCompactSummary) return turn
  const text = promptText(content)
  if (text == null) return turn
  const next = { text: text.slice(0, PROMPT_SNIPPET), cut: text.length > PROMPT_SNIPPET, ts: timestamp(o.timestamp) }
  turns.push(next)
  return next
}

// Context Claude Code adds next to the user's words, in a text block of its own or in the
// same one: the element is cut out and the rest of the block is kept.
const CONTEXT = /<(system-reminder|ide_\w+)(?:\s[^<>]*)?>/g
// Blocks Claude Code writes in the user's place: dropped whole.
const MACHINE = /^<(?:task-notification|local-command-[\w-]+|bash-(?:input|stdout|stderr)|user-prompt-submit-hook)\b/
const COMMAND = /^<command-(?:name|message|args)>/

// Text without its context elements. One that never closes takes the rest of the text with
// it when it comes first; after other text it is taken for something the user typed.
function withoutContext(text) {
  let kept = ''
  let at = 0
  CONTEXT.lastIndex = 0
  for (let m; (m = CONTEXT.exec(text));) {
    const close = `</${m[1]}>`
    const end = text.indexOf(close, CONTEXT.lastIndex)
    const before = kept + text.slice(at, m.index)
    if (end < 0) return before.trim() ? kept + text.slice(at) : ''
    kept = `${before} `
    at = CONTEXT.lastIndex = end + close.length
  }
  return kept + text.slice(at)
}

// The user's own words, or null for tool results, reminders, command output and the like.
// Text that starts with any other tag is a prompt: people paste HTML and XML.
function promptText(content) {
  let blocks = []
  if (typeof content === 'string') blocks = [content]
  else if (Array.isArray(content) && content[0]?.type === 'text') {
    blocks = content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text)
  }
  let text = blocks.map(b => withoutContext(b).trim()).filter(b => b && !MACHINE.test(b)).join(' ')
  if (COMMAND.test(text)) {
    // A slash command is a prompt; show it as typed, without its expanded body.
    const name = /<command-name>([^<]*)<\/command-name>/.exec(text)
    if (!name) return null
    const args = /<command-args>([^<]*)<\/command-args>/.exec(text)
    text = `${name[1]} ${args ? args[1] : ''}`
  }
  text = text.replace(/\s+/g, ' ').trim()
  return text || null
}

// A usage block without one token count in it is no usage: if the fields are renamed or
// moved, the call is counted as without usage instead of as a call that cost nothing.
const TOKEN_FIELDS = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens']
const finite = v => typeof v === 'number' && Number.isFinite(v)

function readUsage(u) {
  if (!u || typeof u !== 'object' || !TOKEN_FIELDS.some(k => finite(u[k]))) return null
  const n = v => (finite(v) ? v : 0)
  const cw = n(u.cache_creation_input_tokens)
  return {
    in: n(u.input_tokens),
    cw,
    // The part of cw written for one hour, which costs more. Without the split, none of it.
    cw1h: Math.min(cw, n(u.cache_creation?.ephemeral_1h_input_tokens)),
    cr: n(u.cache_read_input_tokens),
    out: n(u.output_tokens),
  }
}

// Characters of text and number of images in a tool result.
export function resultSize(content) {
  if (typeof content === 'string') return { chars: content.length, images: 0 }
  let chars = 0
  let images = 0
  for (const b of Array.isArray(content) ? content : []) {
    if (b?.type === 'image') images++
    else if (typeof b?.text === 'string') chars += b.text.length
  }
  return { chars, images }
}

export function compareVersions(a, b) {
  const pa = String(a).split('.').map(x => parseInt(x, 10) || 0)
  const pb = String(b).split('.').map(x => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d) return d
  }
  return 0
}
