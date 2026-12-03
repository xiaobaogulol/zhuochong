/**
 * Per-clip opaque bounds measurement.
 *
 * A single crop rectangle cannot frame every animation: some raise props above
 * the head or fly across the frame, and a tight crop clips them. This module
 * samples each clip over time, finds the union of its opaque pixels, and
 * reports it in source pixels so the renderer can frame each clip on its own.
 *
 * Needs canvas readback from file:// videos, so the app runs it with
 * --allow-file-access-from-files; it is only used in measurement mode.
 */
(function () {
  'use strict'

  const W = 320
  const H = 180
  const ALPHA_MIN = 8

  function seek(video, time) {
    return new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        video.removeEventListener('seeked', finish)
        resolve()
      }
      video.addEventListener('seeked', finish)
      try {
        video.currentTime = time
      } catch (err) {
        finish()
        return
      }
      // Some builds do not fire `seeked` for very small deltas.
      setTimeout(finish, 400)
    })
  }

  async function measureOne(video, samples) {
    if (!video.videoWidth) {
      await new Promise((resolve) => {
        const done = () => resolve()
        video.addEventListener('loadedmetadata', done, { once: true })
        setTimeout(done, 3000)
        try {
          video.load()
        } catch (err) {
          /* ignore */
        }
      })
    }

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 10
    const canvas = document.createElement('canvas')
    canvas.width = W
    canvas.height = H
    const ctx = canvas.getContext('2d', { willReadFrequently: true })

    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity

    for (let i = 0; i < samples; i += 1) {
      const t = duration * ((i + 0.5) / samples)
      await seek(video, Math.min(t, Math.max(0, duration - 0.05)))
      ctx.clearRect(0, 0, W, H)
      try {
        ctx.drawImage(video, 0, 0, W, H)
      } catch (err) {
        break
      }
      let data
      try {
        data = ctx.getImageData(0, 0, W, H).data
      } catch (err) {
        // Canvas tainted: measurement cannot run without the file access switch.
        throw new Error('canvas tainted: ' + err.message)
      }
      for (let y = 0; y < H; y += 1) {
        const row = y * W * 4
        for (let x = 0; x < W; x += 1) {
          if (data[row + x * 4 + 3] > ALPHA_MIN) {
            if (x < minX) minX = x
            if (x > maxX) maxX = x
            if (y < minY) minY = y
            if (y > maxY) maxY = y
          }
        }
      }
    }

    if (!Number.isFinite(minX)) return null

    const sx = (video.videoWidth || 640) / W
    const sy = (video.videoHeight || 360) / H
    return {
      x: Math.floor(minX * sx),
      y: Math.floor(minY * sy),
      w: Math.ceil((maxX - minX + 1) * sx),
      h: Math.ceil((maxY - minY + 1) * sy),
    }
  }

  async function run(clips, options) {
    const opts = options || {}
    const samples = opts.samples || 10
    const names = Object.keys(clips.manifest.files)
    const out = {}
    const failures = []

    for (let i = 0; i < names.length; i += 1) {
      const name = names[i]
      const video = clips.els.get(name)
      if (!video) continue
      try {
        await clips.ensure(name)
        const box = await measureOne(video, samples)
        if (box) out[name] = box
        else failures.push(name)
      } catch (err) {
        failures.push(name + ': ' + err.message)
        break
      }
      if (i % 20 === 0) {
        await new Promise((r) => setTimeout(r, 0))
      }
    }

    return { bounds: out, failures, total: names.length }
  }

  window.PetMeasure = { run }
})()
