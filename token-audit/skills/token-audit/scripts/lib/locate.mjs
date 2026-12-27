// Finding transcripts on disk: config dir, project folder, session files, subagent files.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'

// exitCode: 1 usage error, 2 nothing found.
export class AuditError extends Error {
  constructor(message, exitCode) {
    super(message)
    this.exitCode = exitCode
  }
}

export function configDir(explicit, env = process.env) {
  return path.resolve(explicit || env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'))
}

const projectsRoot = config => path.join(config, 'projects')

// Claude Code names a project folder after its working directory, with every character
// other than a letter or digit replaced by `-`. Names over 200 characters are truncated
// and get a hash suffix, which is not reproduced here.
export const projectFolderName = cwd => cwd.replace(/[^a-zA-Z0-9]/g, '-')
const MAX_FOLDER_NAME = 200

const isDir = p => {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}
const isFile = p => {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}
// A folder's entries. One that is not there has none; one that is there and cannot be
// listed (EACCES, EIO, EMFILE, ...) goes to `onError`, so it is never taken for empty.
function entriesOf(dir, onError) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
  } catch (e) {
    if (typeof e?.code !== 'string') throw e
    if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') onError(dir, e.code)
    return []
  }
}
const subdirs = (dir, onError) => entriesOf(dir, onError).filter(e => e.isDirectory()).map(e => path.join(dir, e.name))

// The project folder for the working directory. Returns { dir, warning }. Claude Code names
// it after the real path, so a directory reached through a symlink is looked up by both.
export function projectForCwd(config, cwd) {
  const root = projectsRoot(config)
  const folderFor = p => {
    const name = projectFolderName(p)
    const dir = path.join(root, name)
    if (isDir(dir)) return dir
    if (name.length <= MAX_FOLDER_NAME) return null
    const prefix = name.slice(0, MAX_FOLDER_NAME)
    const match = subdirs(root, () => {}).filter(d => path.basename(d).startsWith(prefix))
    return match.length === 1 ? match[0] : null
  }
  const real = realPath(cwd)
  const found = folderFor(cwd) ?? (real && real !== cwd ? folderFor(real) : null)
  if (found) return { dir: found }
  const dir = path.join(root, projectFolderName(real ?? cwd))
  return { dir, warning: `no transcripts folder for ${cwd} (looked for ${dir}); pass --session <id>, or --project with the project's working directory or its folder under ${root}` }
}

const cannotList = (dir, code) => {
  throw new AuditError(`cannot read ${dir}: ${code}`, 2)
}

export function listSessions(projectDir, onError = cannotList) {
  return entriesOf(projectDir, onError)
    .filter(e => e.isFile() && e.name.endsWith('.jsonl'))
    .map(e => ({ id: e.name.slice(0, -'.jsonl'.length), file: path.join(projectDir, e.name) }))
    .sort((a, b) => a.id.localeCompare(b.id))
}

// A session by full id or unique prefix. Looks in `projectDir` first when given, then in
// every project. Returns { id, file, projectDir }. A folder that cannot be listed is passed
// to `onError` and the search goes on.
export function findSession(config, idOrPrefix, projectDir, onError = cannotList) {
  const id = String(idOrPrefix || '').trim()
  if (!/^[\w.-]+$/.test(id)) throw new AuditError(`not a session id: ${JSON.stringify(id)}`, 1)
  const all = subdirs(projectsRoot(config), onError)
  const dirs = projectDir ? [projectDir, ...all.filter(d => d !== projectDir)] : all
  for (const dir of dirs) {
    const file = path.join(dir, `${id}.jsonl`)
    if (isFile(file)) return { id, file, projectDir: dir }
  }
  const matches = []
  for (const dir of dirs) {
    for (const s of listSessions(dir, onError)) if (s.id.startsWith(id)) matches.push({ ...s, projectDir: dir })
    if (projectDir && dir === projectDir && matches.length) break
  }
  if (matches.length === 1) return matches[0]
  if (matches.length > 1) {
    throw new AuditError(`session prefix ${id} is ambiguous: ${matches.slice(0, 5).map(m => m.id).join(', ')}`, 1)
  }
  throw new AuditError(`no session ${id} under ${projectsRoot(config)}`, 2)
}

// A session given as a path to its .jsonl file.
export function sessionFromPath(file) {
  if (!isFile(file)) throw new AuditError(`no such transcript: ${file}`, 2)
  const abs = path.resolve(file)
  return { id: path.basename(abs, '.jsonl'), file: abs, projectDir: path.dirname(abs) }
}

// Subagent transcripts: every .jsonl under <project>/<session-id>/, recursively. A folder
// that cannot be listed is passed to `onError`: what is below it is missing from the list.
export function subagentFiles(projectDir, sessionId, onError = cannotList) {
  const out = []
  const walk = dir => {
    for (const e of entriesOf(dir, onError)) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p)
    }
  }
  walk(path.join(projectDir, sessionId))
  return out.sort()
}

// What a subagent transcript's sidecar file says about it: agent-<id>.meta.json next to
// agent-<id>.jsonl. Only `agentType` is read. A missing, oversized or unparsable file is
// an agent of unknown type, not an error.
const META_MAX_BYTES = 64 * 1024
export function subagentMeta(file) {
  const meta = file.replace(/\.jsonl$/, '.meta.json')
  try {
    if (fs.statSync(meta).size > META_MAX_BYTES) return {}
    const o = JSON.parse(fs.readFileSync(meta, 'utf8'))
    return o && typeof o === 'object' ? { agentType: o.agentType } : {}
  } catch {
    return {}
  }
}

// A path with every symlink and junction resolved, or null when it cannot be resolved.
export function realPath(file) {
  try {
    return fs.realpathSync(file)
  } catch {
    return null
  }
}

// Lines of a file, read in chunks so a large transcript never becomes one string.
export function* readLines(file) {
  const fd = fs.openSync(file, 'r')
  const buf = Buffer.alloc(1 << 20)
  const decoder = new StringDecoder('utf8')
  let rest = ''
  try {
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) {
      const parts = (rest + decoder.write(buf.subarray(0, n))).split('\n')
      rest = parts.pop()
      yield* parts
    }
    rest += decoder.end()
    if (rest) yield rest
  } finally {
    fs.closeSync(fd)
  }
}
