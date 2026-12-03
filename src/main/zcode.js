'use strict'

/**
 * ZCode source: reads the desktop app's local SQLite state.
 *
 * ZCode exposes no port and no event stream, so unlike DSH this source has to
 * *infer* what is happening from what it writes to disk:
 *
 *   session.last_outcome      terminal state (completed / error / interrupted)
 *   session.time_updated      last activity
 *   session.time_compacting   set while context is being compacted
 *   message (recent writes)   an assistant message whose time_updated still
 *                             equals time_created is being generated right now
 *   session_runtime_presence  "someone touched this session"; stale rows and
 *                             recycled PIDs mean it must never be trusted alone
 *
 * Everything here is read-only, throttled, and failure is silent: if ZCode is
 * closed or the schema changes, the pet simply reports this source as offline.
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const POLL_MS = 2000
const STALE_RUNNING_MS = 60 * 1000 // no writes for this long -> not running
const INFLIGHT_WINDOW_MS = 10 * 1000 // time_updated - time_created under this = in flight
const RECENT_ERROR_MS = 60 * 1000 // an error stops being "current" after this

function defaultPaths() {
  const home = process.env.USERPROFILE || os.homedir()
  const base = process.env.ZCODE_DATA_BASE_DIR || path.join(home, '.zcode')
  return {
    db: path.join(base, 'cli', 'db', 'db.sqlite'),
    tasksIndex: path.join(base, 'v2', 'tasks-index.sqlite'),
  }
}

function pidAlive(pid) {
  if (!pid || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM' // exists but owned by someone else
  }
}

class ZcodeSource {
  constructor(options) {
    // `agent` would collide with the business meaning of "agent" (a ZCode
    // session row); this parameter only carries source options.
    const opts = options || {}
    const paths = defaultPaths()
    this.dbPath = opts.dbPath || paths.db
    this.pollMs = opts.pollMs || POLL_MS
    this.onUpdate = opts.onUpdate || null
    this.onStatus = opts.onStatus || null

    this.db = null
    this.timer = null
    this.stopped = false
    this.rev = 0
    this.failures = 0
    this.status = 'starting'
    this.lastSnapshot = null
    this.lastSignature = ''
  }

  /* ------------------------------ lifecycle ------------------------------ */

  start() {
    this.stopped = false
    this.tick()
    this.timer = setInterval(() => this.tick(), this.pollMs)
  }

  stop() {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.closeDb()
  }

  closeDb() {
    if (!this.db) return
    try {
      this.db.close()
    } catch (err) {
      /* already closed */
    }
    this.db = null
  }

  setStatus(next, detail) {
    if (this.status === next) return
    this.status = next
    if (this.onStatus) this.onStatus(next, detail)
  }

  /* --------------------------------- data -------------------------------- */

  openDb() {
    if (this.db) return this.db
    // Required lazily: a Node build without node:sqlite should degrade to
    // "source unavailable" instead of crashing the pet at startup.
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(this.dbPath, { readOnly: true })
    // Never block ZCode's own writes, and never let a slow query hang the pet.
    try {
      db.exec('PRAGMA busy_timeout = 1500')
    } catch (err) {
      /* read-only connections may reject pragmas; harmless */
    }
    this.db = db
    return db
  }

  /** Read the current state and turn it into the same shape the DSH source uses. */
  read() {
    const db = this.openDb()
    const now = Date.now()

    const sessions = db
      .prepare(
        `SELECT id, title, task_type, parent_id, directory, last_outcome,
                time_updated, time_compacting, time_archived, time_deleted
           FROM session
          WHERE time_deleted IS NULL AND time_archived IS NULL
            AND time_updated > ?
          ORDER BY time_updated DESC
          LIMIT 120`,
      )
      .all(now - 24 * 60 * 60 * 1000)

    // Recent message writes tell us which sessions are generating right now.
    const inflight = new Map()
    const rows = db
      .prepare(
        `SELECT session_id,
                SUM(CASE WHEN time_updated - time_created < ? THEN 1 ELSE 0 END) AS inflight,
                MAX(time_updated) AS last_write
           FROM message
          WHERE time_updated > ?
          GROUP BY session_id`,
      )
      .all(INFLIGHT_WINDOW_MS, now - 10 * 60 * 1000)

    for (const row of rows) {
      inflight.set(row.session_id, {
        count: Number(row.inflight) || 0,
        lastWrite: Number(row.last_write) || 0,
      })
    }

    const presence = new Map()
    try {
      for (const row of db.prepare('SELECT session_id, process_id FROM session_runtime_presence').all()) {
        const pid = Number(row.process_id)
        if (!presence.has(row.session_id)) presence.set(row.session_id, [])
        presence.get(row.session_id).push({ pid, alive: pidAlive(pid) })
      }
    } catch (err) {
      /* presence is advisory only */
    }

    const agents = []
    const counts = { running: 0, waiting: 0, error: 0, idle: 0 }

    for (const row of sessions) {
      const updatedAt = Number(row.time_updated) || 0
      const age = now - updatedAt
      const flight = inflight.get(row.id)
      const live = (presence.get(row.id) || []).some((p) => p.alive)

      let status = 'idle'

      if (row.time_compacting) {
        status = 'running' // compacting is active work
      } else if (flight && flight.count > 0 && now - flight.lastWrite < STALE_RUNNING_MS) {
        // An assistant message was written and not yet completed: generating.
        status = 'running'
      } else if (row.last_outcome === null && age < STALE_RUNNING_MS) {
        status = 'running'
      } else if (row.last_outcome === 'error' && age < RECENT_ERROR_MS) {
        status = 'error'
      } else if (row.last_outcome !== null && age < STALE_RUNNING_MS && live) {
        status = 'running'
      }

      counts[status] += 1

      agents.push({
        id: row.id,
        status,
        waiting: null,
        role: row.parent_id ? 'subagent' : 'root',
        parentId: row.parent_id || null,
        cwd: row.directory || null,
        title: typeof row.title === 'string' ? row.title.slice(0, 80) : null,
        outcome: row.last_outcome || null,
        activityAt: updatedAt,
        ageMs: age,
      })
    }

    const rank = { waiting: 0, error: 1, running: 2, idle: 3 }
    agents.sort((a, b) => rank[a.status] - rank[b.status] || b.activityAt - a.activityAt)

    return {
      source: 'zcode',
      rev: 0,
      ts: now,
      counts,
      agents: agents.slice(0, 64),
      truncated: agents.length > 64,
      capabilities: { waiting: false, subagents: true, realtime: false },
    }
  }

  tick() {
    if (this.stopped) return

    if (!fs.existsSync(this.dbPath)) {
      this.setStatus('offline', 'database not found')
      return
    }

    try {
      const snapshot = this.read()
      this.failures = 0
      this.setStatus('online')

      // Only republish when something actually changed: the pet does not need
      // an update per tick, and unchanged frames waste work downstream.
      const signature = JSON.stringify({ counts: snapshot.counts, agents: snapshot.agents.map((a) => a.id + a.status) })
      if (signature === this.lastSignature) return
      this.lastSignature = signature
      this.rev += 1
      snapshot.rev = this.rev
      this.lastSnapshot = snapshot
      if (this.onUpdate) this.onUpdate(snapshot)
    } catch (err) {
      this.failures += 1
      // A locked or half-written database is normal while ZCode runs; retry a
      // few times before calling the source offline.
      this.closeDb()
      if (this.failures >= 3) this.setStatus('offline', err.message)
    }
  }
}

module.exports = { ZcodeSource, defaultPaths }
