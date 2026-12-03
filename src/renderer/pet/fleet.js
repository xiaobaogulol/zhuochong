/**
 * DSH fleet client.
 *
 * Talks to the `dsh-fleet-bridge` Host plugin over loopback: one snapshot on
 * start, then a server-sent event stream of the same shape. Everything here is
 * read-only and failure is silent by design — a pet that cannot reach DSH must
 * keep behaving like a pet, not show an error.
 */
(function () {
  'use strict'

  const STATE = { connecting: 'connecting', offline: 'offline', online: 'online' }

  class FleetClient {
    constructor(options) {
      const opts = options || {}
      this.baseUrl = (opts.baseUrl || 'http://127.0.0.1:17301').replace(/\/+$/, '')
      this.pollMs = opts.pollMs || 2000
      this.onUpdate = opts.onUpdate || null
      this.onStatus = opts.onStatus || null

      this.status = STATE.connecting
      this.snapshot = null
      this.lastRev = -1
      this.lastOkAt = 0
      this.failures = 0
      this.timer = null
      this.source = null
      this.stopped = false
    }

    start() {
      this.stopped = false
      this.connectStream()
      // Safety net: if the stream never connects (or dies silently), polling
      // still keeps the badge roughly right.
      this.timer = setInterval(() => this.poll(), this.pollMs)
      this.poll()
    }

    stop() {
      this.stopped = true
      if (this.timer) clearInterval(this.timer)
      this.timer = null
      if (this.source) {
        try {
          this.source.close()
        } catch (err) {
          /* ignore */
        }
        this.source = null
      }
    }

    setStatus(next) {
      if (this.status === next) return
      this.status = next
      if (this.onStatus) this.onStatus(next)
    }

    apply(snapshot) {
      if (!snapshot || typeof snapshot.rev !== 'number') return
      this.lastOkAt = Date.now()
      this.failures = 0
      this.setStatus(STATE.online)
      if (snapshot.rev === this.lastRev) return
      this.lastRev = snapshot.rev
      this.snapshot = snapshot
      if (this.onUpdate) this.onUpdate(snapshot)
    }

    async poll() {
      if (this.stopped) return
      try {
        const res = await fetch(this.baseUrl + '/snapshot', { cache: 'no-store' })
        if (!res.ok) throw new Error('HTTP ' + res.status)
        this.apply(await res.json())
      } catch (err) {
        this.failures += 1
        if (this.failures >= 2) this.setStatus(STATE.offline)
      }
    }

    connectStream() {
      if (this.stopped || typeof EventSource === 'undefined') return
      try {
        const source = new EventSource(this.baseUrl + '/stream')
        this.source = source

        source.addEventListener('hello', (event) => {
          try {
            this.apply(JSON.parse(event.data))
          } catch (err) {
            /* ignore malformed frame */
          }
        })

        source.addEventListener('snapshot', (event) => {
          try {
            this.apply(JSON.parse(event.data))
          } catch (err) {
            /* ignore malformed frame */
          }
        })

        source.onerror = () => {
          // EventSource reconnects on its own; just reflect the interruption.
          this.setStatus(STATE.offline)
        }
      } catch (err) {
        this.source = null
      }
    }
  }

  window.PetFleet = { FleetClient, STATE }
})()
