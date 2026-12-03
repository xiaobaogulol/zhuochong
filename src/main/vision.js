/**
 * Screen vision.
 *
 * The pet can "see" the screen: every few seconds this samples a small
 * thumbnail of the display the pet is on and reduces it to a handful of
 * numbers — brightness, saturation, warmth, detail and how much the picture
 * changed since last time. Those numbers are all that ever leaves this module.
 *
 * Privacy is the design constraint, not an afterthought:
 *   - no pixels are sent to the renderer (only the feature numbers);
 *   - nothing is written to disk here — `capture()` returns an image only to
 *     the explicit "look once" action, which is user-initiated;
 *   - sampling stops while the pet is hidden, locked or suspended.
 *
 * The thumbnail is 320x180 regardless of the real screen size, so the cost is
 * one small GPU readback every few seconds rather than a real screenshot.
 */
'use strict'

const { desktopCapturer, screen } = require('electron')

const SAMPLE_W = 320
const SAMPLE_H = 180
const GRID_W = 32
const GRID_H = 18

/**
 * Motion is measured two ways:
 *   - `motion`: mean luminance delta across all cells (sensitive, but a moving
 *     window or a blinking cursor already moves it);
 *   - `moving`: fraction of cells that changed by more than CELL_DELTA.
 * The second one is what separates "a video is playing" (most of the frame
 * changes) from "something small happened in the corner" (a few cells change).
 * The first version of this file used only the mean and a pet animating in a
 * corner was enough to call the whole screen a video, which made the scene
 * flap between `video` and `bright` every couple of seconds.
 */
const CELL_DELTA = 0.05
const MOVING_ACTIVE = 0.22

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

function round3(v) {
  return Math.round(v * 1000) / 1000
}

/**
 * Reduce a BGRA bitmap to per-cell luminance plus a few global aggregates.
 * Averaging each cell (instead of point sampling) keeps compression noise and
 * thin text from dominating the motion estimate.
 */
function featuresFromBitmap(bitmap, width, height) {
  const grid = new Float32Array(GRID_W * GRID_H)
  const cellW = width / GRID_W
  const cellH = height / GRID_H

  let lumSum = 0
  let satSum = 0
  let warmSum = 0
  let pixels = 0

  for (let gy = 0; gy < GRID_H; gy += 1) {
    for (let gx = 0; gx < GRID_W; gx += 1) {
      const x0 = Math.floor(gx * cellW)
      const x1 = Math.max(x0 + 1, Math.floor((gx + 1) * cellW))
      const y0 = Math.floor(gy * cellH)
      const y1 = Math.max(y0 + 1, Math.floor((gy + 1) * cellH))
      let cellLum = 0
      let cellN = 0

      // Step 2 in both axes: 320x180 still gives ~25 samples per cell.
      for (let y = y0; y < y1; y += 2) {
        const row = y * width
        for (let x = x0; x < x1; x += 2) {
          const i = (row + x) * 4
          const b = bitmap[i]
          const g = bitmap[i + 1]
          const r = bitmap[i + 2]
          const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
          const mx = r > g ? (r > b ? r : b) : g > b ? g : b
          const mn = r < g ? (r < b ? r : b) : g < b ? g : b
          cellLum += lum
          lumSum += lum
          satSum += mx === 0 ? 0 : (mx - mn) / mx
          warmSum += (r - b) / 255
          cellN += 1
          pixels += 1
        }
      }
      grid[gy * GRID_W + gx] = cellN ? cellLum / cellN : 0
    }
  }

  let mean = 0
  for (let i = 0; i < grid.length; i += 1) mean += grid[i]
  mean /= grid.length

  let variance = 0
  for (let i = 0; i < grid.length; i += 1) {
    const d = grid[i] - mean
    variance += d * d
  }

  return {
    grid,
    lum: clamp01(lumSum / Math.max(1, pixels)),
    sat: clamp01(satSum / Math.max(1, pixels)),
    warm: pixels ? warmSum / pixels : 0,
    detail: Math.sqrt(variance / grid.length),
  }
}

/** Mean and changed-cell fraction between two grids. */
function gridDelta(a, b) {
  if (!a || !b || a.length !== b.length) return { mean: 0, moving: 0 }
  let sum = 0
  let changed = 0
  for (let i = 0; i < a.length; i += 1) {
    const d = Math.abs(a[i] - b[i])
    sum += d
    if (d > CELL_DELTA) changed += 1
  }
  return { mean: sum / a.length, moving: changed / a.length }
}

function classify(features) {
  if (features.lum < 0.16) return 'night'
  if (features.moving > MOVING_ACTIVE && features.motion > 0.008) return 'video'
  if (features.sat > 0.34) return 'colorful'
  if (features.lum > 0.8) return 'bright'
  return 'calm'
}

/** One-line description, used by the "look once" dialog and the log. */
function describe(features) {
  if (!features) return '还没看过屏幕'
  const head =
    {
      night: '屏幕很暗',
      dark: '屏幕是深色的',
      video: '画面在动，像在放视频或游戏',
      colorful: '画面颜色很丰富',
      bright: '屏幕很亮',
      calm: '画面比较安静',
    }[features.scene] || '看不出来'
  return (
    head +
    '（亮度 ' +
    Math.round(features.lum * 100) +
    '%，动的区域 ' +
    Math.round((features.moving || 0) * 100) +
    '%）'
  )
}

class ScreenVision {
  constructor(opts) {
    const options = opts || {}
    this.intervalMs = Math.max(500, Number(options.intervalMs) || 3000)
    this.log = options.log || (() => {})
    this.onSample = options.onSample || (() => {})
    this.onError = options.onError || (() => {})
    this.getDisplay = options.getDisplay || (() => screen.getPrimaryDisplay())
    this.shouldSample = options.shouldSample || (() => true)

    this.timer = null
    this.running = false
    this.busy = false
    this.samples = 0
    this.prevGrid = null
    // The first two grabs are warm-up: the first frame of a fresh capture can
    // be black while the compositor spins up, and diffing it against the real
    // desktop would read as a full-screen video. They prime the grid but are
    // never reported.
    this.warmupSamples = 2
    // Scene hysteresis: a new scene must survive two samples before it is
    // reported, otherwise a cursor blink can flip `calm` ↔ `video` forever.
    this.stableScene = null
    this.pendingScene = null
    this.pendingCount = 0
  }

  isRunning() {
    return this.running
  }

  start() {
    if (this.timer) return
    this.running = true
    this.prevGrid = null
    this.tick()
    this.timer = setInterval(() => this.tick(), this.intervalMs)
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.running = false
    this.prevGrid = null
    this.stableScene = null
    this.pendingScene = null
    this.pendingCount = 0
  }

  async tick() {
    if (!this.running || this.busy) return
    let ok = true
    try {
      ok = this.shouldSample() !== false
    } catch (err) {
      ok = false
    }
    if (!ok) return

    this.busy = true
    try {
      const features = await this.sample()
      // Swallow the warm-up samples: they only exist to prime the grid.
      if (this.samples > this.warmupSamples) this.onSample(features)
    } catch (err) {
      this.onError(err)
    } finally {
      this.busy = false
    }
  }

  async sample() {
    const { features } = await this.capture({ full: false })
    this.samples += 1
    return features
  }

  /**
   * Grab one frame of the display the pet is on.
   * `full` asks for the real pixel size — only the explicit "look once" action
   * uses that, and it is the only path that ever hands the image back.
   */
  async capture(options) {
    const full = Boolean(options && options.full)
    const display = this.getDisplay() || screen.getPrimaryDisplay()
    const scale = Number(display.scaleFactor) || 1
    const size = full
      ? {
          width: Math.max(1, Math.round(display.size.width * scale)),
          height: Math.max(1, Math.round(display.size.height * scale)),
        }
      : { width: SAMPLE_W, height: SAMPLE_H }

    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: size,
      fetchWindowIcons: false,
    })
    if (!sources || !sources.length) throw new Error('no screen source')

    const source =
      sources.find((s) => s.display_id && String(s.display_id) === String(display.id)) || sources[0]
    const image = source.thumbnail
    if (!image || image.isEmpty()) throw new Error('empty screen thumbnail')

    const actual = image.getSize()
    const base = featuresFromBitmap(image.toBitmap(), actual.width, actual.height)
    const warming = this.samples < this.warmupSamples
    const delta = full || warming ? { mean: 0, moving: 0 } : gridDelta(this.prevGrid, base.grid)
    if (!full) this.prevGrid = base.grid

    const features = {
      at: Date.now(),
      scene: '',
      lum: round3(base.lum),
      sat: round3(base.sat),
      warm: round3(base.warm),
      detail: round3(base.detail),
      motion: round3(delta.mean),
      moving: round3(delta.moving),
      size: { width: actual.width, height: actual.height },
      display: String(display.id),
      full,
    }
    // A one-shot look describes the frame it just took; continuous sampling is
    // stabilised so the pet does not narrate every flicker.
    const raw = classify(features)
    features.rawScene = raw
    features.scene = full ? raw : this.stabilize(raw)
    return { image, features }
  }

  stabilize(raw) {
    if (!this.stableScene) {
      this.stableScene = raw
      return raw
    }
    if (raw === this.stableScene) {
      this.pendingScene = null
      this.pendingCount = 0
      return this.stableScene
    }
    if (raw === this.pendingScene) this.pendingCount += 1
    else {
      this.pendingScene = raw
      this.pendingCount = 1
    }
    if (this.pendingCount >= 2) {
      this.stableScene = raw
      this.pendingScene = null
      this.pendingCount = 0
    }
    return this.stableScene
  }
}

module.exports = { ScreenVision, describe, classify, featuresFromBitmap, MOVING_ACTIVE, CELL_DELTA }
