/**
 * Transparent-WebM clip player.
 *
 * The pet's appearance comes from the dsh-pet asset pack: each state is a real
 * animation (alpha WebM). The project ships 114 clips, but Chromium will not
 * keep that many decoders alive, so only the clips a state actually needs are
 * loaded up front; everything else is loaded the first time it is played.
 */
(function () {
  'use strict'

  function waitReady(video) {
    return new Promise((resolve) => {
      if (video.readyState >= 2) return resolve()
      const done = () => {
        video.removeEventListener('loadeddata', done)
        video.removeEventListener('error', done)
        resolve()
      }
      video.addEventListener('loadeddata', done)
      video.addEventListener('error', done)
      setTimeout(done, 8000)
    })
  }

  class ClipPlayer {
    constructor(stage) {
      this.stage = stage
      this.els = new Map()
      this.manifest = null
      this.alias = {}
      this.currentName = null
      this.currentEl = null
      this.onEnded = null
      this.baseUrl = '../../assets/clips/'
    }

    async load(manifest, baseUrl) {
      this.manifest = manifest
      if (baseUrl) this.baseUrl = baseUrl

      // Semantic aliases: manifest.idle / walk / drag ... point at real clip
      // keys (the Chinese file names), so behaviour code never hard-codes one.
      for (const [key, value] of Object.entries(manifest)) {
        if (typeof value === 'string' && manifest.files[value]) this.alias[key] = value
      }

      const loops = new Set((manifest.loops || []).map((n) => this.alias[n] || n))

      for (const key of Object.keys(manifest.files)) {
        const video = document.createElement('video')
        video.className = 'clip'
        video.dataset.clip = key
        video.muted = true
        video.defaultMuted = true
        video.playsInline = true
        video.preload = 'none'
        video.loop = loops.has(key)
        video.addEventListener('ended', () => {
          if (this.onEnded) this.onEnded(key)
        })
        this.stage.appendChild(video)
        this.els.set(key, video)
      }

      // Only the idle clip blocks startup; the rest of the hot set is warmed in
      // the background so the window is never blank for long.
      const hot = new Set()
      for (const key of ['turn', 'drag', 'walk', 'sleepStart', 'sleepLoop', 'sleepEnd']) {
        if (this.alias[key]) hot.add(this.alias[key])
      }
      for (const name of manifest.clicks || []) hot.add(this.alias[name] || name)
      for (const name of manifest.moves || []) hot.add(this.alias[name] || name)

      await this.ensure(this.alias.idle)
      setTimeout(() => {
        for (const key of hot) this.ensure(key)
      }, 400)
      return this
    }

    /** Load one clip on demand; safe to call repeatedly. */
    ensure(key) {
      const video = this.els.get(key)
      if (!video) return Promise.resolve(null)
      if (video.dataset.loaded === '1') return Promise.resolve(video)
      if (video._ready) return video._ready

      video.preload = 'auto'
      video.src = this.baseUrl + encodeURIComponent(this.manifest.files[key])
      video.load()
      video._ready = waitReady(video).then(() => {
        video.dataset.loaded = '1'
        return video
      })
      return video._ready
    }

    resolve(name) {
      return (this.alias && this.alias[name]) || name
    }

    info(name) {
      const el = this.els.get(this.resolve(name || this.currentName))
      if (!el) return null
      return {
        name: name || this.currentName,
        width: el.videoWidth,
        height: el.videoHeight,
        duration: Number.isFinite(el.duration) ? el.duration : null,
      }
    }

    duration(name) {
      const el = this.els.get(this.resolve(name))
      if (!el) return null
      return Number.isFinite(el.duration) ? el.duration : null
    }

    /**
     * Frame each clip on its own measured rectangle.
     *
     * One shared crop cannot work: some clips raise props above the head
     * (y=0 in the source) or sweep across the whole frame, and a tight crop
     * cuts them off.
     *
     * Per clip:
     *   - vertical is strict. The window is only one cell tall, so a clip is
     *     scaled down just enough for its own box to fit; ordinary clips keep
     *     the shared scale unchanged.
     *   - horizontal may overflow the cell into the rest of the window (it is
     *     three cells wide and fully transparent), so wide effects stay big
     *     instead of shrinking the character.
     */
    layout(cell) {
      const base = this.manifest.crop
      const bounds = this.manifest.clipBounds || {}
      if (!base || !cell) return

      const baseScale = cell / base.h
      // Keep a little air above and below the tallest clips instead of letting
      // them touch the cell edge.
      const fitRoom = cell * 0.96

      for (const [key, video] of this.els) {
        const sw = video.videoWidth || 640
        const sh = video.videoHeight || 360
        const box = bounds[key] || base

        // Fit the clip's own box vertically, never enlarging past the shared
        // scale (that would make the character grow between animations).
        const scale = Math.min(baseScale, fitRoom / box.h)

        video.style.width = Math.round(sw * scale) + 'px'
        video.style.height = Math.round(sh * scale) + 'px'
        video.style.left = Math.round(cell / 2 - (box.x + box.w / 2) * scale) + 'px'
        video.style.top = Math.round((cell - box.h * scale) / 2 - box.y * scale) + 'px'
      }
      this.cell = cell
      this.scale = baseScale
    }

    play(name, options) {
      const opts = options || {}
      if (!name) return
      const key = this.resolve(name)
      if (key === this.currentName && !opts.force) return
      const video = this.els.get(key)
      if (!video) return

      const swap = () => {
        const prev = this.currentEl
        this.currentName = key
        this.currentEl = video

        try {
          video.currentTime = 0
        } catch (err) {
          /* seeking before metadata is ready is harmless */
        }
        const started = video.play()
        if (started && typeof started.catch === 'function') started.catch(() => {})

        video.classList.add('visible')
        if (prev && prev !== video) {
          prev.classList.remove('visible')
          setTimeout(() => {
            if (this.currentEl !== prev) prev.pause()
          }, 240)
        }
      }

      if (video.dataset.loaded === '1') swap()
      else this.ensure(key).then(swap)
    }

    pause() {
      if (this.currentEl) this.currentEl.pause()
    }

    /** Apply the pet's squeeze / bob to the whole stage (cheap: CSS transform). */
    setTransform(offX, offY, bob, sx, sy) {
      this.stage.style.width = this.stage.dataset.cell + 'px'
      this.stage.style.transform =
        'translate3d(' +
        (Math.round(offX * 10) / 10) +
        'px,' +
        (Math.round(((bob || 0) + (offY || 0)) * 10) / 10) +
        'px,0) scale(' +
        (sx || 1).toFixed(3) +
        ',' +
        (sy || 1).toFixed(3) +
        ')'
    }
  }

  window.PetClips = { ClipPlayer }
})()
