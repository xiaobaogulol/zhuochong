/**
 * Pet behaviour: a small state machine plus the motion it owns.
 *
 * Coordinate model (this is what keeps the window still):
 *   pos.x / pos.y  — the WINDOW's top-left, in DIP screen coordinates
 *   offX           — where the pet's square cell sits inside that wider window
 *   spriteX        — pos.x + offX, the pet's actual left edge on screen
 *
 * Walking slides the sprite inside the window; the window only jumps when the
 * sprite nears an edge. Per-frame window moves are what made the transparent
 * surface flicker, so they are deliberately rare (about one per cell of travel).
 */
(function () {
  'use strict'

  const GRAVITY = 2400 // px/s^2
  const WALK_SPEED = 44 // px/s
  const DRAG_THRESHOLD = 4 // px

  const PHRASES = ['吃什么？', '好困…', '在忙呀', '摸摸头', '加油！', '发呆中…']

  const STATE = Object.freeze({
    IDLE: 'idle',
    WALK: 'walk',
    DRAG: 'drag',
    FALL: 'fall',
    LAND: 'land',
    REACT: 'react',
    ACT: 'act',
    SLEEP: 'sleep',
  })

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v
  }

  function approach(cur, target, rate, dt) {
    const k = Math.min(1, rate * dt)
    return cur + (target - cur) * k
  }

  class Pet {
    constructor(env) {
      this.cell = env.cell
      this.span = env.spanW
      this.slack = Number(env.slack) || 16
      this.snap = Math.max(1, Number(env.snap) || 1)
      this.pos = { x: env.position.x, y: env.position.y }
      this.offX = Math.round((this.span - this.cell) / 2)
      this.offY = Math.round(this.slack / 2)
      this.workArea = env.workArea
      this.wander = env.wander !== false
      this.sleepAfterSec = Number(env.sleepAfterSec) || 180

      this.state = STATE.IDLE
      this.stateTime = 0
      this.t = 0
      this.dir = -1
      this.vy = 0

      this.blink = 0
      this.nextBlinkAt = 2 + Math.random() * 3
      this.lookX = 0
      this.lookY = 0
      this.targetLookX = 0
      this.targetLookY = 0

      this.sx = 1
      this.sy = 1
      this.bob = 0
      this.mouthOpen = 0.05
      this.earTwist = 0
      this.footL = 0
      this.footR = 0
      this.zAlpha = 0
      this.heartAlpha = 0

      this.decideAt = 4 + Math.random() * 6
      this.walkUntil = 0
      this.dragging = false
      this.reactDuration = 1.05
      // Set by the renderer to force one specific ACT clip (e.g. a dance from
      // the menu) instead of drawing from the random action pool.
      this.forcedAct = null

      this.sway = 0
      this.armSwing = 0
      this.bubbleAlpha = 0
      this.bubbleText = ''
      this.bubbleUntil = 0
    }

    /* ----------------------------- geometry ----------------------------- */

    get spriteX() {
      return this.pos.x + this.offX
    }

    get spriteY() {
      return this.pos.y + this.offY
    }

    /** Sprite top when standing on the work area bottom. */
    get standY() {
      return this.workArea.y + this.workArea.height - this.cell
    }

    /** Window y when standing. */
    get groundY() {
      return this.standY - this.offY
    }

    get minSpriteX() {
      return this.workArea.x
    }

    get maxSpriteX() {
      return this.workArea.x + this.workArea.width - this.cell
    }

    get airborne() {
      return this.spriteY < this.standY - 2
    }

    /**
     * Slide the pet inside the window, then let the window catch up if the pet
     * is approaching an edge. The window position is snapped to the display's
     * physical pixel grid (see `snap`), while the sprite offset keeps the
     * fractional remainder — that is what stops Windows from flipping the
     * window size by a pixel on every move.
     */
    placeSprite(x) {
      const want = clamp(x, this.minSpriteX, this.maxSpriteX)
      const margin = this.cell * 0.5
      const minOff = margin
      const maxOff = this.span - this.cell - margin
      let offX = want - this.pos.x
      if (offX < minOff || offX > maxOff) {
        const target = (this.span - this.cell) / 2
        const step = this.snap || 1
        this.pos.x = Math.round((want - target) / step) * step
        offX = want - this.pos.x
      }
      this.offX = offX
    }

    /** Same idea vertically, using the window's extra height as slack. */
    placeSpriteY(y) {
      const want = clamp(y, this.workArea.y, this.standY)
      let offY = want - this.pos.y
      if (offY < 0 || offY > this.slack) {
        const target = Math.round(this.slack / 2)
        const step = this.snap || 1
        this.pos.y = Math.round((want - target) / step) * step
        offY = want - this.pos.y
      }
      this.offY = offY
    }

    /* ------------------------------ state ------------------------------- */

    setState(name) {
      if (this.state === name) {
        this.stateTime = 0
        return
      }
      this.state = name
      this.stateTime = 0
      if (name === STATE.WALK) this.walkUntil = 1.2 + Math.random() * 2.4
      if (name === STATE.FALL) this.vy = 60
    }

    setWorkArea(wa) {
      if (!wa) return
      this.workArea = wa
      this.placeSprite(this.spriteX)
      if (this.state !== STATE.DRAG && this.state !== STATE.FALL) {
        this.placeSpriteY(this.standY)
      }
    }

    setSize(cell, span, slack) {
      this.cell = cell
      this.span = span
      if (slack) this.slack = slack
      this.offX = Math.round((span - cell) / 2)
      this.placeSprite(this.spriteX)
      if (this.state !== STATE.DRAG && this.state !== STATE.FALL) this.placeSpriteY(this.standY)
    }

    wake() {
      if (this.state === STATE.SLEEP) this.setState(STATE.IDLE)
    }

    sleep() {
      this.setState(STATE.SLEEP)
    }

    react() {
      this.wake()
      this.say(PHRASES[Math.floor(Math.random() * PHRASES.length)])
      this.setState(STATE.REACT)
    }

    /** Leave the click-reaction state (called when its clip finishes). */
    endReact() {
      if (this.state === STATE.REACT) this.setState(STATE.IDLE)
    }

    /** Leave the random-action state (called when its clip finishes). */
    endAction() {
      if (this.state === STATE.ACT) this.setState(STATE.IDLE)
    }

    /**
     * Stop wandering because the pointer came near.
     *
     * While walking, the pet slides under a still cursor, so the hit test flips
     * between "on the pet" and "next to it" several times a second. The window
     * then alternates between clickable and click-through, and a click that
     * lands in a click-through moment is simply lost — which is exactly what
     * makes it feel like the pet "will not be dragged". Standing still while
     * the pointer is on it removes both the flicker and the missed press.
     */
    pauseWander() {
      if (this.state === STATE.WALK) this.setState(STATE.IDLE)
      // Do not immediately wander off again after the pointer leaves.
      this.decideAt = this.t + 5
    }

    /** Show a short speech bubble for a couple of seconds. */
    say(text) {
      if (!text) return
      this.bubbleText = text
      this.bubbleUntil = this.t + 2.4
    }

    beginDrag() {
      this.wake()
      this.dragging = true
      this.setState(STATE.DRAG)
    }

    endDrag() {
      this.dragging = false
      if (this.state !== STATE.DRAG) return
      if (this.airborne) this.setState(STATE.FALL)
      else this.setState(STATE.LAND)
    }

    decide() {
      this.decideAt = 8 + Math.random() * 16
      const r = Math.random()
      if (this.wander && r < 0.34) {
        this.dir = Math.random() < 0.5 ? -1 : 1
        if (this.spriteX <= this.minSpriteX + 1) this.dir = 1
        if (this.spriteX >= this.maxSpriteX - 1) this.dir = -1
        this.setState(STATE.WALK)
      } else if (r < 0.86) {
        // Perform one of the random action clips (writing code, petting the cat,
        // eating, seasonal stuff...). The renderer picks the clip and tells us
        // how long it runs.
        this.setState(STATE.ACT)
      } else {
        this.setState(STATE.REACT)
      }
    }

    /* ------------------------------ update ------------------------------ */

    update(dt) {
      this.t += dt
      this.stateTime += dt

      if (this.blink > 0) this.blink = Math.max(0, this.blink - dt * 7)
      else if (this.t > this.nextBlinkAt) {
        this.blink = 1
        this.nextBlinkAt = this.t + 2.2 + Math.random() * 4.5
      }

      this.lookX = approach(this.lookX, this.targetLookX, 9, dt)
      this.lookY = approach(this.lookY, this.targetLookY, 9, dt)

      let tsx = 1
      let tsy = 1
      let tbob = 0
      let tmouth = 0.05
      let tear = 0
      let tfootL = 0
      let tfootR = 0
      let tz = 0
      let theart = 0

      switch (this.state) {
        case STATE.IDLE: {
          const b = Math.sin(this.t * 1.9)
          tsy = 1 + b * 0.012
          tsx = 1 - b * 0.01
          tmouth = 0.08 + 0.06 * Math.sin(this.t * 0.8)
          if (this.stateTime > this.sleepAfterSec) this.setState(STATE.SLEEP)
          else if (this.stateTime > this.decideAt) this.decide()
          break
        }

        case STATE.WALK: {
          const ph = this.t * 9
          tbob = -Math.abs(Math.sin(ph)) * 1.5
          tsy = 1.015
          tsx = 0.99
          tfootL = Math.sin(ph) * 1.7
          tfootR = -Math.sin(ph) * 1.7
          tmouth = 0.22
          const nextX = this.spriteX + this.dir * WALK_SPEED * dt
          const before = this.spriteX
          this.placeSprite(nextX)
          if (this.spriteX <= this.minSpriteX + 0.5 && this.dir < 0) this.dir = 1
          else if (this.spriteX >= this.maxSpriteX - 0.5 && this.dir > 0) this.dir = -1
          if (Math.abs(this.spriteX - before) < 0.01) this.dir = -this.dir
          if (this.stateTime > this.walkUntil) this.setState(STATE.IDLE)
          break
        }

        case STATE.DRAG: {
          tsx = 1.07
          tsy = 0.94
          tmouth = 0.75
          tear = 0.7
          break
        }

        case STATE.FALL: {
          this.vy += GRAVITY * dt
          // Route through placeSpriteY so the window position stays on the
          // physical pixel grid while the sprite glide stays smooth.
          this.placeSpriteY(this.spriteY + this.vy * dt)
          tsx = 0.95
          tsy = 1.06
          tmouth = 0.5
          if (this.spriteY >= this.standY) {
            this.placeSpriteY(this.standY)
            this.vy = 0
            this.setState(STATE.LAND)
          }
          break
        }

        case STATE.LAND: {
          const k = Math.min(1, this.stateTime / 0.22)
          const s = Math.sin(k * Math.PI)
          tsy = 1 - 0.15 * s
          tsx = 1 + 0.13 * s
          if (this.stateTime > 0.3) this.setState(STATE.IDLE)
          break
        }

        case STATE.REACT: {
          const k = this.stateTime
          tbob = -Math.abs(Math.sin(k * 8.5)) * 2.5 * Math.max(0, 1 - k / 0.9)
          theart = clamp(1 - (k - 0.12) / 0.85, 0, 1)
          tmouth = 0.55
          if (k > this.reactDuration) this.setState(STATE.IDLE)
          break
        }

        case STATE.ACT: {
          // A full one-shot performance: the clip carries all the motion, so
          // the pose stays neutral and the state simply lasts as long as it.
          const b = Math.sin(this.t * 1.9)
          tsy = 1 + b * 0.008
          if (this.stateTime > this.reactDuration) this.setState(STATE.IDLE)
          break
        }

        case STATE.SLEEP: {
          tsy = 1 + Math.sin(this.t * 0.9) * 0.02
          tz = 1
          tmouth = 0
          break
        }
      }

      const rate = 14
      this.sx = approach(this.sx, tsx, rate, dt)
      this.sy = approach(this.sy, tsy, rate, dt)
      this.bob = approach(this.bob, tbob, 22, dt)
      this.mouthOpen = approach(this.mouthOpen, tmouth, 10, dt)
      this.earTwist = approach(this.earTwist, tear, 9, dt)
      this.footL = approach(this.footL, tfootL, 18, dt)
      this.footR = approach(this.footR, tfootR, 18, dt)
      this.zAlpha = approach(this.zAlpha, tz, 4, dt)
      this.heartAlpha = approach(this.heartAlpha, theart, 6, dt)

      let targetSway
      if (this.state === STATE.WALK) targetSway = this.dir * 0.7
      else if (this.state === STATE.FALL) targetSway = 0.35
      else if (this.state === STATE.DRAG) targetSway = 0
      else targetSway = Math.sin(this.t * 1.4) * 0.12
      this.sway = approach(this.sway, targetSway, 6, dt)

      let targetArm = 0
      if (this.state === STATE.WALK) targetArm = Math.sin(this.t * 9) * 0.8
      else if (this.state === STATE.REACT) targetArm = -0.7
      this.armSwing = approach(this.armSwing, targetArm, 12, dt)

      const targetBubble = this.t < this.bubbleUntil ? 1 : 0
      this.bubbleAlpha = approach(this.bubbleAlpha, targetBubble, 8, dt)
    }

    pose() {
      return {
        t: this.t,
        sx: this.sx,
        sy: this.sy,
        bob: this.bob,
        blink: this.blink,
        forceBlink: this.state === STATE.SLEEP ? 1 : 0,
        lookX: this.lookX,
        lookY: this.lookY,
        mouthOpen: this.mouthOpen,
        earTwist: this.earTwist,
        footL: this.footL,
        footR: this.footR,
        zAlpha: this.zAlpha,
        heartAlpha: this.heartAlpha,
        sway: this.sway,
        armSwing: this.armSwing,
        bubbleAlpha: this.bubbleAlpha,
        bubbleText: this.bubbleText,
      }
    }
  }

  window.PetModel = { Pet, STATE, clamp }
})()
