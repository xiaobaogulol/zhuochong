/**
 * DSH fleet bridge — read-only agent-state endpoint for the desktop pet.
 *
 * The pet is a separate process, so it cannot subscribe to the Host's events.
 * This plugin keeps a tiny in-memory table of session state, fed by
 * `api-session/*` (which covers every live Agent, including subagents) plus
 * `approval/request` for "waiting on you", and serves it over loopback:
 *
 *   GET /snapshot  full state, one JSON object
 *   GET /stream    SSE; one event per change (throttled)
 *   GET /health    liveness probe
 *
 * Everything is local-only and read-only: no session content, no titles unless
 * `showTitles` is enabled, and nothing is ever written back to DSH.
 */

import { createServer } from 'node:http'

export const name = 'fleet-bridge'

/**
 * Declared so `ctx.sessions` / `ctx.agents` are available; without this the
 * seed below cannot see already-live sessions and the plugin stays inactive in
 * profiles that lack them.
 */
export const inject = ['sessions', 'agents']

/**
 * Plain defaults. A Cordis `Config` value must be a Schema instance, and this
 * bundle validates its settings in `normalize()` instead, so the row can stay
 * dependency-free.
 */
const DEFAULTS = {
  port: 17301,
  bind: '127.0.0.1',
  throttleMs: 200,
  showTitles: false,
  maxAgents: 64,
}

function normalize(config) {
  const raw = config && typeof config === 'object' ? config : {}
  const port = Number(raw.port)
  const throttle = Number(raw.throttleMs)
  const maxAgents = Number(raw.maxAgents)
  return {
    port: Number.isFinite(port) && port > 0 && port < 65536 ? Math.floor(port) : DEFAULTS.port,
    bind: typeof raw.bind === 'string' && raw.bind ? raw.bind : DEFAULTS.bind,
    throttleMs: Number.isFinite(throttle) && throttle >= 0 ? throttle : DEFAULTS.throttleMs,
    showTitles: Boolean(raw.showTitles),
    maxAgents: Number.isFinite(maxAgents) && maxAgents > 0 ? Math.floor(maxAgents) : DEFAULTS.maxAgents,
  }
}

export function apply(ctx, config) {
  const settings = normalize(config)
  /** sessionId -> { id, running, parentId, origin, cwd, waiting, error, updatedAt } */
  const agents = new Map()
  let rev = 0
  let dirty = false
  let timer = null
  const clients = new Set()

  function snapshot() {
    const list = []
    let running = 0
    let waiting = 0
    let error = 0
    let idle = 0

    for (const entry of agents.values()) {
      let status = 'idle'
      if (entry.waiting) {
        status = 'waiting'
        waiting += 1
      } else if (entry.error) {
        status = 'error'
        error += 1
      } else if (entry.running) {
        status = 'running'
        running += 1
      } else {
        idle += 1
      }
      list.push({
        id: entry.id,
        status,
        waiting: entry.waiting || null,
        role: entry.parentId ? 'subagent' : 'root',
        parentId: entry.parentId || null,
        cwd: entry.cwd || null,
        activityAt: entry.updatedAt || null,
      })
    }

    // Busiest first so the pet's badge reflects what matters.
    const rank = { waiting: 0, error: 1, running: 2, idle: 3 }
    list.sort((a, b) => rank[a.status] - rank[b.status] || (b.activityAt || 0) - (a.activityAt || 0))

    return {
      rev,
      ts: Date.now(),
      counts: { running, waiting, error, idle },
      agents: list.slice(0, settings.maxAgents),
      truncated: list.length > settings.maxAgents,
    }
  }

  function broadcast() {
    if (!dirty) return
    dirty = false
    rev += 1
    const payload = 'event: snapshot\ndata: ' + JSON.stringify(snapshot()) + '\n\n'
    for (const res of clients) {
      try {
        res.write(payload)
      } catch (err) {
        clients.delete(res)
      }
    }
  }

  function touch() {
    if (dirty) return
    dirty = true
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      broadcast()
    }, Math.max(50, settings.throttleMs))
  }

  function upsert(id, patch) {
    if (!id) return
    const current = agents.get(id) || { id, running: false, updatedAt: 0 }
    const next = { ...current, ...patch, id }
    if (patch.updatedAt === undefined) next.updatedAt = Date.now()
    agents.set(id, next)
    touch()
  }

  // --- fleet state ---------------------------------------------------------

  // Events only describe transitions, so seed the table from whatever is live
  // right now; without this a plugin installed mid-session would report nothing
  // until the next session starts.
  const offSeed = ctx.effect(() => {
    let sessions = []
    try {
      sessions = ctx.sessions?.list?.() || []
    } catch (err) {
      sessions = []
    }
    for (const session of sessions) {
      const id = session?.id
      if (!id) continue
      const header = session.header || {}

      // `openTurnStartSeq !== null` means a turn was started and has not been
      // closed — the honest "this session is working right now" signal that
      // survives a plugin installed mid-session.
      let openTurn = false
      try {
        const boundary = ctx.agents.turnBoundaryOf(session)
        openTurn = boundary?.openTurnStartSeq != null
      } catch (err) {
        openTurn = false
      }

      agents.set(id, {
        id,
        running: openTurn,
        parentId: header.parentSession || null,
        cwd: header.cwd || null,
        origin: header.origin || null,
        waiting: null,
        error: null,
        updatedAt: Date.now(),
      })
    }
    if (sessions.length) touch()
    return () => {}
  })

  const offAdded = ctx.on('api-session/added', (summary) => {
    if (!summary || !summary.sessionId) return
    upsert(summary.sessionId, {
      running: Boolean(summary.running),
      parentId: summary.parentSessionId || null,
      cwd: summary.cwd || null,
      origin: summary.origin || null,
    })
  })

  const offRemoved = ctx.on('api-session/removed', (sessionId) => {
    if (!sessionId) return
    if (agents.delete(sessionId)) touch()
  })

  const offStatus = ctx.on('api-session/status', (sessionId, running) => {
    upsert(sessionId, { running: Boolean(running) })
  })

  const offActivity = ctx.on('api-session/activity', (sessionId, updatedAt) => {
    if (!agents.has(sessionId)) return
    upsert(sessionId, { updatedAt })
  })

  const offError = ctx.on('api-session/error', (sessionId) => {
    upsert(sessionId, { error: Date.now() })
  })

  // --- "something is waiting for you" --------------------------------------
  // approval/request is a waterfall: observing it must forward with next(),
  // otherwise the approval chain would break.

  const offApproval = ctx.on('approval/request', async (req, next) => {
    const id = req && req.agent && req.agent.id
    if (id) upsert(id, { waiting: 'approval', waitingTool: req.toolName || null })
    try {
      return await next()
    } finally {
      if (id && agents.has(id)) {
        const entry = agents.get(id)
        // Clear only the marker this listener set.
        if (entry.waiting === 'approval') upsert(id, { waiting: null, waitingTool: null })
      }
    }
  })

  const offQuestion = ctx.on('user-questions/request', async (request, next) => {
    const id = request && request.agent && request.agent.id
    if (id) upsert(id, { waiting: 'question' })
    try {
      return await next()
    } finally {
      if (id && agents.has(id)) {
        const entry = agents.get(id)
        if (entry.waiting === 'question') upsert(id, { waiting: null })
      }
    }
  })

  // --- http ----------------------------------------------------------------

  const server = createServer((req, res) => {
    const url = req.url || '/'

    if (url === '/' || url.startsWith('/snapshot')) {
      const body = JSON.stringify(snapshot())
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'access-control-allow-origin': '*',
        'cache-control': 'no-store',
      })
      res.end(body)
      return
    }

    if (url.startsWith('/health')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, rev, clients: clients.size }))
      return
    }

    if (url.startsWith('/stream')) {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'access-control-allow-origin': '*',
      })
      res.write('event: hello\ndata: ' + JSON.stringify(snapshot()) + '\n\n')
      clients.add(res)
      const ping = setInterval(() => {
        try {
          res.write(': ping\n\n')
        } catch (err) {
          /* dropped */
        }
      }, 15000)
      req.on('close', () => {
        clearInterval(ping)
        clients.delete(res)
      })
      return
    }

    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
  })

  let boundPort = null

  const offListen = ctx.effect(() => {
    server.on('error', (err) => {
      ctx.logger?.warn?.('fleet-bridge http error: ' + err.message)
    })
    server.listen(settings.port, settings.bind, () => {
      boundPort = server.address()?.port ?? settings.port
      ctx.logger?.info?.('fleet-bridge listening on http://' + settings.bind + ':' + boundPort)
    })
    return () => {
      for (const res of clients) {
        try {
          res.end()
        } catch (err) {
          /* ignore */
        }
      }
      clients.clear()
      if (timer) clearTimeout(timer)
      server.close()
    }
  })

  // Remove every listener when the plugin unloads.
  ctx.effect(() => () => {
    offSeed?.()
    offAdded?.()
    offRemoved?.()
    offStatus?.()
    offActivity?.()
    offError?.()
    offApproval?.()
    offQuestion?.()
    offListen?.()
  })
}
