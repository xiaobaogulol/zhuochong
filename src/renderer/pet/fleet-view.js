/**
 * Fleet state -> pet behaviour.
 *
 * Folds the raw snapshots from every source into one "fleet mode" and decides
 * which clip to play. Three rules keep it from twitching:
 *
 *   1. per-source damping: a source going quiet does not immediately count as
 *      idle, because two agents taking turns would make the pet flicker.
 *   2. slow sources fall slower: ZCode is inferred from a database, so its
 *      "no longer busy" is less trustworthy than DSH's event and is held
 *      longer before the pet trusts it.
 *   3. alert wins: "something is waiting for you" jumps the queue immediately.
 */
(function () {
  'use strict'

  const MODE = { offline: 'offline', idle: 'idle', busy: 'busy', alert: 'alert', error: 'error' }

  // The dsh-pet pack ships one clip per work state; these are the ones that
  // read as "what the fleet is doing".
  const CLIP = {
    thinking: '工作状态-思考冒泡',
    working: '工作状态-忙碌点按',
    result: '工作状态-清点归档',
    waiting: '工作状态-原地踱步张望',
    success: '工作状态-雀跃庆祝',
    error: '工作状态-垂头叹气冒汗',
  }

  const DEFAULTS = {
    dsh: { holdMs: 1500 },
    zcode: { holdMs: 10000 },
  }

  class FleetView {
    constructor(options) {
      const opts = options || {}
      this.hold = { ...DEFAULTS, ...(opts.hold || {}) }
      this.mode = MODE.offline
      this.lastBusyAt = 0
      this.sources = {}
      this.lastCounts = { running: 0, waiting: 0, error: 0, idle: 0 }
      this.lastSnapshot = null
    }

    /** Merge one source's counts into the combined view. */
    countsFor(now) {
      const counts = { running: 0, waiting: 0, error: 0, idle: 0 }
      let live = 0

      for (const [id, entry] of Object.entries(this.sources)) {
        if (!entry || !entry.snapshot) continue
        const holdMs = (this.hold[id] && this.hold[id].holdMs) || 1500
        const c = entry.snapshot.counts || {}

        let running = c.running || 0
        let waiting = c.waiting || 0
        let error = c.error || 0

        if (running > 0) {
          entry.lastBusyAt = now
        } else if (running === 0 && entry.lastBusyAt && now - entry.lastBusyAt < holdMs) {
          // Still inside the hold window: keep reporting busy.
          running = 1
        }

        counts.running += running
        counts.waiting += waiting
        counts.error += error
        counts.idle += c.idle || 0
        live += 1
      }

      return { counts, live }
    }

    fold(now) {
      const { counts, live } = this.countsFor(now)
      if (live === 0) return MODE.offline
      if (counts.waiting > 0) return MODE.alert
      if (counts.error > 0) return MODE.error
      if (counts.running > 0) return MODE.busy
      return MODE.idle
    }

    /**
     * The agents behind the badge number, most demanding first.
     * Idle sessions are left out: the readout answers "who is working".
     */
    agentsFor() {
      const rank = { waiting: 0, error: 1, running: 2 }
      const out = []
      for (const [sourceId, entry] of Object.entries(this.sources)) {
        if (!entry || !entry.snapshot) continue
        for (const agent of entry.snapshot.agents || []) {
          if (!(agent.status in rank)) continue
          out.push({
            id: agent.id,
            status: agent.status,
            waiting: agent.waiting || null,
            role: agent.role || (agent.parentId ? 'subagent' : 'root'),
            cwd: agent.cwd || null,
            title: agent.title || null,
            outcome: agent.outcome || null,
            ageMs: Number.isFinite(agent.ageMs) ? agent.ageMs : null,
            source: sourceId,
          })
        }
      }
      out.sort((a, b) => rank[a.status] - rank[b.status] || (a.ageMs || 0) - (b.ageMs || 0))
      return out
    }

    /** Which clip name should represent this mode right now. */
    clipFor(mode) {
      switch (mode) {
        case MODE.alert:
          return CLIP.waiting
        case MODE.busy:
          return CLIP.working
        case MODE.error:
          return CLIP.error
        default:
          return null
      }
    }

    /** Update one source; returns the merged change since the last call. */
    update(sourceId, snapshot) {
      const now = Date.now()
      const previous = this.mode
      const previousCounts = this.lastCounts

      const entry = this.sources[sourceId] || { lastBusyAt: 0 }
      entry.snapshot = snapshot
      this.sources[sourceId] = entry
      this.lastSnapshot = snapshot

      this.mode = this.fold(now)
      this.lastCounts = this.countsFor(now).counts

      return {
        changed: this.mode !== previous,
        mode: this.mode,
        previous,
        counts: this.lastCounts,
        agents: this.agentsFor(),
        source: sourceId,
        sources: Object.keys(this.sources).filter((k) => this.sources[k] && this.sources[k].snapshot),
        justFinished:
          previous === MODE.busy && this.mode === MODE.idle && (previousCounts.running || 0) > 0,
      }
    }

    /** Mark a source as gone; its counts stop contributing immediately. */
    drop(sourceId) {
      if (this.sources[sourceId]) this.sources[sourceId].snapshot = null
      return this.update(sourceId, null)
    }
  }

  window.PetFleetView = { FleetView, MODE, CLIP }
})()
