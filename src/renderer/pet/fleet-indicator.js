/**
 * Fleet readout: a small badge with the number of working agents, plus a line
 * when one of them is waiting for an approval.
 *
 * This is deliberately separate from the clip player: the animation says "the
 * pet is busy", the readout says "three agents are busy and one needs you".
 */
(function () {
  'use strict'

  const MODE = { offline: 'offline', idle: 'idle', busy: 'busy', alert: 'alert', error: 'error' }

  class FleetIndicator {
    constructor(options) {
      const opts = options || {}
      this.root = opts.root
      this.bubble = opts.bubble
      this.badge = opts.badge
      this.count = opts.count
      this.onBadgeClick = opts.onBadgeClick || null
      this.lastText = null
      this.lastBadge = null
      this.lastMode = null
      this.visible = false
      this.agents = []

      if (this.badge && this.onBadgeClick) {
        this.badge.addEventListener('click', (event) => {
          event.stopPropagation()
          this.onBadgeClick(this.agents)
        })
      }
    }

    /** Apply the merged fleet state; `info` comes from FleetView.update(). */
    render(info) {
      if (!this.root) return
      const mode = info.mode
      const counts = info.counts || {}
      const running = counts.running || 0
      const waiting = counts.waiting || 0
      this.agents = info.agents || []

      const show = mode === MODE.busy || mode === MODE.alert || mode === MODE.error
      this.visible = show
      this.root.classList.toggle('visible', show)
      this.root.classList.toggle('hidden', !show)
      if (!show) {
        this.agents = []
        this.setText('')
        return
      }

      // Big number: who needs attention now, else how many are working.
      let badgeNumber = running
      let badgeClass = ''
      if (waiting > 0) {
        badgeNumber = waiting
        badgeClass = 'alert'
      } else if (mode === MODE.error) {
        badgeClass = 'error'
      }
      this.setBadge(String(badgeNumber), badgeClass)

      this.setText(this.bubbleText(mode, counts))
    }

    bubbleText(mode, counts) {
      const waiting = counts.waiting || 0
      const running = counts.running || 0
      const error = counts.error || 0

      if (mode === MODE.alert && waiting > 0) {
        return waiting === 1 ? '有 1 件事等你确认' : '有 ' + waiting + ' 件事等你确认'
      }
      if (mode === MODE.error && error > 0) {
        return error === 1 ? '有 Agent 出错了' : '有 ' + error + ' 个 Agent 出错'
      }
      // Busy alone stays quiet: the count badge already says it, and a
      // permanent bubble would cover the desktop all day.
      return ''
    }

    setText(text) {
      if (!this.bubble || text === this.lastText) return
      this.lastText = text
      this.bubble.textContent = text
      this.bubble.classList.toggle('show', Boolean(text))
    }

    setBadge(text, cls) {
      const key = text + '|' + cls
      if (key === this.lastBadge) return
      this.lastBadge = key
      this.count.textContent = text
      this.badge.className = cls
    }

    /** Follow the pet inside the window the same way the stage does. */
    setTransform(offX, offY, bob) {
      if (!this.root) return
      this.root.style.transform =
        'translate3d(' +
        (Math.round(offX * 10) / 10) +
        'px,' +
        (Math.round(((bob || 0) + (offY || 0)) * 10) / 10) +
        'px,0)'
    }
  }

  window.PetFleetIndicator = { FleetIndicator }
})()
