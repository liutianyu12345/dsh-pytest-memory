import { createHash } from 'node:crypto'
import { closeSync, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export const hash = value => createHash('sha256').update(value).digest('hex')
export const slash = value => value.replaceAll('\\', '/')

export function memoryDir() {
  const home = process.env.DSH_HOME?.trim() || path.join(homedir(), '.dsh')
  return path.resolve(process.env.PYTEST_MEMORY_HOME || path.join(home, 'data', 'pytest-memory'))
}

// The session's directory, never the plugin process's cwd, owns the project.
export function project(cwd, sessionId, dir = memoryDir()) {
  if (!cwd || !path.isAbsolute(cwd) || !sessionId) throw new Error('需要本地项目会话。')
  const root = realpathSync.native(cwd)
  const key = hash(process.platform === 'win32' ? root.toLowerCase() : root)
  return { root, key, db: path.join(dir, key + '.sqlite'), session: hash(String(sessionId)) }
}

export function relative(root, target) {
  const rel = path.relative(root, target)
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error('路径超出当前项目。')
  }
  return slash(rel)
}

// Only read small, local, ordinary files. Refuse symlinks escaping the root.
export function readProjectFile(root, file, limit = 192 * 1024) {
  if (!file || path.isAbsolute(file) || file.includes(':') || slash(file).split('/').includes('..')) {
    throw new Error('请提供项目内的相对路径。')
  }
  const actual = realpathSync.native(path.resolve(root, file))
  const name = relative(root, actual)
  if (file.endsWith('.py') && !name.endsWith('.py')) throw new Error('目标必须是 Python 文件。')
  if (!statSync(actual).isFile()) throw new Error('目标必须是普通文件。')
  const fd = openSync(actual, 'r')
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > limit) throw new Error('文件过大或不是普通文件，请缩小范围。')
    const bytes = Buffer.alloc(stat.size)
    let pos = 0
    while (pos < stat.size) {
      const n = readSync(fd, bytes, pos, stat.size - pos, pos)
      if (!n) break
      pos += n
    }
    return bytes.subarray(0, pos).toString('utf8').replace(/^\uFEFF/, '')
  } finally {
    closeSync(fd)
  }
}

export function isImplementation(file) {
  return file.endsWith('.py') && !/(^|\/)(?:tests?|__pycache__|\.venv|venv|\.git|site-packages)\//i.test(file)
    && !/(^|\/)(?:test_[^/]*|check_[^/]*|[^/]*_test|conftest)\.py$/i.test(file)
}
