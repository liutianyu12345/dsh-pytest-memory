import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { hash, readProjectFile } from './project.js'
import { exampleKey, observedExampleKeys, safeNodeId } from './pytest.js'

const require = createRequire(import.meta.url)
const TABLE = `CREATE TABLE IF NOT EXISTS failures (
  node TEXT PRIMARY KEY, error TEXT NOT NULL, example TEXT,
  first_seen TEXT NOT NULL, last_failed TEXT NOT NULL, last_seen TEXT NOT NULL,
  first_session TEXT NOT NULL, last_session TEXT NOT NULL,
  failed_count INTEGER NOT NULL, status TEXT NOT NULL
)`

// tools/result is synchronous. Keep transactions short and leave no handles
// open on plugin reload. One database per canonical project, outside the repo.
function using(project, write, run) {
  if (write) mkdirSync(path.dirname(project.db), { recursive: true, mode: 0o700 })
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(project.db, { readOnly: !write })
  try {
    db.exec('PRAGMA busy_timeout=350')
    if (write) {
      db.exec('BEGIN IMMEDIATE')
      db.exec(TABLE)
      db.exec(`CREATE TABLE IF NOT EXISTS evidence (node TEXT PRIMARY KEY REFERENCES failures(node) ON DELETE CASCADE,
                  phase TEXT, location TEXT);
        CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY, at TEXT NOT NULL, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS replays (node TEXT PRIMARY KEY, verified_by TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS metrics (kind TEXT PRIMARY KEY, at TEXT NOT NULL, data TEXT NOT NULL)`)
    }
    const result = run(db)
    if (write) db.exec('COMMIT')
    return result
  } finally {
    db.close()
  }
}

export function remember(project, outcomes, now = new Date().toISOString(), run) {
  if (!run && (!outcomes.length || (!existsSync(project.db) && outcomes.every(o => o.status === 'passed')))) return 0
  return using(project, true, db => {
    const fail = db.prepare(`INSERT INTO failures VALUES(?,?,?,?,?,?,?,?,1,'failed')
      ON CONFLICT(node) DO UPDATE SET error=excluded.error,
        example=coalesce(excluded.example,failures.example),
        first_session=CASE WHEN failed_count=0 THEN excluded.first_session ELSE first_session END,
        last_failed=excluded.last_failed, last_seen=excluded.last_seen,
        last_session=excluded.last_session, failed_count=failed_count+1, status='failed'`)
    const pass = db.prepare("UPDATE failures SET status='passed',last_seen=? WHERE node=?")
    const evidence = db.prepare("INSERT OR REPLACE INTO evidence VALUES(?,?,?)")
    const previous = db.prepare("SELECT status,example FROM failures WHERE node=?")
    const unlink = db.prepare('DELETE FROM replays WHERE node=?')
    const link = db.prepare('INSERT OR REPLACE INTO replays VALUES (?,?)')
    let fixed = 0
    const imported = db.prepare("INSERT OR IGNORE INTO failures VALUES(?,'pytest 缓存',NULL,?,?,?,'','',0,'imported')")
    let changed = 0
    const direct = new Set()
    const passing = new Map(), failing = new Set()
    for (const item of outcomes) {
      direct.add(item.node)
      for (const key of observedExampleKeys(item.example, item.status)) {
        if (item.status === 'passed') passing.set(key, item.node)
        if (item.status === 'failed') failing.add(key)
      }
      if (item.status === 'passed') {
        const old = previous.get(item.node)
        if (old) {
          const stored = old.example && JSON.parse(old.example)
          if (stored?.file && !observedExampleKeys(item.example).includes(exampleKey(stored))) continue
          if (old.status === 'failed') fixed++
          changed += pass.run(now, item.node).changes
          unlink.run(item.node)
        }
      }
      else if (item.status === 'imported') changed += imported.run(item.node, now, now, now).changes
      else if (item.status === 'failed') {
        const example = item.example ? JSON.stringify(item.example) : null
        changed += fail.run(item.node, item.error, example, now, now, now, project.session, project.session).changes
        evidence.run(item.node, item.phase || null, item.location ? JSON.stringify(item.location) : null)
        unlink.run(item.node)
      }
    }
    if (passing.size) {
      for (const row of db.prepare("SELECT node,example FROM failures WHERE status='failed' AND example IS NOT NULL").all()) {
        const sample = JSON.parse(row.example)
        const key = exampleKey(sample)
        const replacement = sample.file && !failing.has(key) && passing.get(key)
        if (!replacement || direct.has(row.node)) continue
        fixed++
        changed += pass.run(now, row.node).changes
        link.run(row.node, replacement)
      }
    }
    if (failing.size) {
      const reopen = db.prepare("UPDATE failures SET status='failed',last_seen=?,last_failed=?,last_session=?,failed_count=failed_count+1 WHERE node=?")
      const replayed = db.prepare("SELECT failures.node,example FROM failures JOIN replays USING(node) WHERE status='passed'")
      for (const row of replayed.all()) {
        if (direct.has(row.node) || !failing.has(exampleKey(JSON.parse(row.example)))) continue
        changed += reopen.run(now, now, project.session, row.node).changes
        unlink.run(row.node)
      }
    }
    // Bound the number of distinct cases, not the number of test runs.
    db.exec(`DELETE FROM failures WHERE node IN
      (SELECT node FROM failures ORDER BY last_seen DESC, node LIMIT -1 OFFSET 2000)`)
    db.exec('DELETE FROM replays WHERE node NOT IN (SELECT node FROM failures)')
    if (run?.action !== 'mutate' && outcomes.some(item => item.status === 'failed' || item.status === 'imported')) {
      const saved = db.prepare("SELECT data FROM metrics WHERE kind='acceptance'").get()
      if (saved) {
        const last = JSON.parse(saved.data)
        if (last.status === 'passed' && !last.invalidated) {
          last.invalidated = true
          db.prepare("UPDATE metrics SET data=? WHERE kind='acceptance'").run(JSON.stringify(last))
        }
      }
    }
    if (run) {
      const { coverage, mutation, ...summary } = run
      db.prepare('INSERT INTO runs(at,data) VALUES(?,?)').run(now, JSON.stringify({ ...summary, fixed }))
      db.exec('DELETE FROM runs WHERE id NOT IN (SELECT id FROM runs ORDER BY id DESC LIMIT 60)')
      const save = db.prepare('INSERT OR REPLACE INTO metrics VALUES(?,?,?)')
      for (const [kind, data] of Object.entries({ coverage, mutation })) {
        if (data != null) save.run(kind, now, JSON.stringify(data))
      }
    }
    return changed
  })
}

function hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
}

export function measurements(project) {
  const result = { runs: [], coverage: null, mutation: null, acceptance: null }
  if (!existsSync(project.db)) return result
  return using(project, false, db => {
    if (hasTable(db, 'runs')) {
      result.runs = db.prepare('SELECT at,data FROM runs ORDER BY id DESC').all()
        .map(row => ({ at: row.at, ...JSON.parse(row.data) }))
      for (const row of db.prepare('SELECT * FROM metrics').all()) {
        result[row.kind] = { at: row.at, ...JSON.parse(row.data) }
      }
    }
    return result
  })
}

export function saveAcceptance(project, report, expectedId) {
  return using(project, true, db => {
    if (expectedId) {
      const latest = db.prepare("SELECT data FROM metrics WHERE kind='acceptance'").get()
      if (!latest || JSON.parse(latest.data).id !== expectedId) return false
    }
    db.prepare("INSERT OR REPLACE INTO metrics(kind,at,data) VALUES ('acceptance',?,?)")
      .run(report.at, JSON.stringify(report))
    return true
  })
}

export function importCache(project) {
  const data = JSON.parse(readProjectFile(project.root, '.pytest_cache/v/cache/lastfailed', 1024 * 1024))
  if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error('lastfailed 缓存格式无效。')
  const cases = Object.keys(data).filter(k => data[k] === true).map(k => safeNodeId(k)).filter(Boolean)
  return remember(project, cases.slice(0, 2000).map(node => ({ node, status: 'imported' })))
}

export function history(project, query = '') {
  if (!existsSync(project.db)) return []
  const needle = query.trim().toLowerCase()
  const rows = using(project, false, db => {
    const joins = ['evidence', 'replays'].filter(name => hasTable(db, name)).map(name => ' LEFT JOIN ' + name + ' USING(node)')
    return db.prepare('SELECT * FROM failures' + joins.join('') + ' ORDER BY last_failed DESC, failed_count DESC, node').all()
  })
  return rows.map(row => ({
    id: hash(row.node).slice(0, 10),
    node: row.node,
    error: row.error,
    phase: row.phase || null, location: row.location ? JSON.parse(row.location) : null,
    example: row.example ? JSON.parse(row.example) : null,
    firstSeen: row.first_seen, lastFailed: row.last_failed, lastSeen: row.last_seen,
    otherSession: Boolean(row.first_session) &&
      (row.first_session !== project.session || row.last_session !== project.session),
    count: row.failed_count,
    status: row.status,
    ...(row.verified_by && { verifiedBy: row.verified_by }),
  })).filter(row => !needle || [row.node, row.error, row.example?.fn, row.id]
    .some(text => text?.toLowerCase().includes(needle)))
}

export function forget(project, id) {
  if (!/^[a-f0-9]{10}$/.test(id)) throw new Error('请从 /pyfail 复制一条记录的十位编号。')
  const rows = history(project).filter(row => row.id === id)
  if (rows.length !== 1) throw new Error('没有唯一匹配的记录。')
  return using(project, true, db => {
    db.prepare('DELETE FROM evidence WHERE node = ?').run(rows[0].node)
    db.prepare('DELETE FROM replays WHERE node = ?').run(rows[0].node)
    return db.prepare('DELETE FROM failures WHERE node = ?').run(rows[0].node).changes
  })
}

export function report(rows, limit = 15) {
  if (!rows.length) return '没有匹配的失败记录。可在本项目运行 python -m pytest -v，或用 /pyfail import 导入 lastfailed。'
  const counts = status => rows.filter(r => r.status === status).length
  const result = [`找到 ${rows.length} 条历史用例 · ${counts('failed')} 条上次失败 · ${counts('passed')} 条已回归通过 · ${counts('imported')} 条仅有缓存`]
  for (const r of rows.slice(0, limit)) {
    const example = r.example ? ` · ${r.example.fn}(${r.example.args.join(', ')}) ${r.example.op || '=='} ${r.example.expected}` : ''
    const status = { passed: '已通过', failed: '失败', imported: '待复测' }[r.status]
    const source = r.count ? (r.otherSession ? '含其他会话' : '当前会话') : '缓存导入'
    const verification = r.verifiedBy ? `\n  由 ${r.verifiedBy} 验证` : ''
    result.push(`[${r.id}] ${r.node}\n  ${status} · ${r.error}${example} · 观测失败 ${r.count} 次 · ${source} · ${r.lastSeen.slice(0, 10)}${verification}`)
  }
  if (rows.length > limit) result.push('仅列出前 ' + limit + ' 条，可按用例名或模块名筛选。')
  return result.join('\n')
}
