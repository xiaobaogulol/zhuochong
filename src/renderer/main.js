/**
 * Renderer entry.
 *
 * The pet is a set of transparent WebM animations (dsh-pet asset pack) laid out
 * inside a window that is three cells wide. Walking slides the stage inside the
 * window; the window itself only jumps near the edges, so the transparent
 * surface is almost never re-composited.
 */
(function () {
  'use strict'

  window.addEventListener('error', (event) => {
    try {
      window.petApi.log('renderer error: ' + event.message + ' @ ' + (event.filename || '?') + ':' + event.lineno)
    } catch (err) {
      /* logging must never throw */
    }
  })
  window.addEventListener('unhandledrejection', (event) => {
    try {
      window.petApi.log('unhandled rejection: ' + String(event.reason))
    } catch (err) {
      /* ignore */
    }
  })

  const { Pet, STATE, clamp } = window.PetModel
  const { FleetClient } = window.PetFleet
  const { FleetView, MODE } = window.PetFleetView
  const { FleetIndicator } = window.PetFleetIndicator

  /** Clips that count as dancing — the menu's "一起跳舞" picks one of these. */
  const DANCE_CLIPS = new Set(['可爱宅舞', '轻快摇摆舞', '优雅女仆舞', '舞狮头'])

  const stage = document.getElementById('stage')

  const DRAG_SLOP = 4
  const HIT_PAD = 2.6

  let pet = null
  let cell = 0
  let slack = 16
  let clips = null
let fleet = null
let fleetView = null
let fleetOverride = null
let indicator = null
let fleetTestMode = false
  let lastState = null
  let lastFrame = performance.now()
  let lastSent = { x: Number.NaN, y: Number.NaN }
  let interactive = false
  // Last cursor-poll verdict. The poll is the single source of truth for
  // "is the pointer on the pet": it derives both sides from one coordinate
  // basis, unlike forwarded pointer events.
  let pollHit = false
  let pollHitAt = 0
  let press = null
  let capturedId = null

  /* -------------------------------- layout -------------------------------- */

  function layout() {
    // The window is one cell plus the vertical slack tall, so the cell height
    // is derived rather than taken from min(w, h).
    const w = window.innerWidth
    const h = window.innerHeight
    cell = Math.max(40, Math.min(w, h - slack))
    stage.dataset.cell = String(cell)
    stage.style.width = cell + 'px'
    // The fleet readout lives in the same cell as the pet, so its badge and
    // bubble line up with the art instead of the window edge.
    const fleetRoot = document.getElementById('fleet')
    if (fleetRoot) fleetRoot.style.width = cell + 'px'
    if (clips) clips.layout(cell)
  }

  /* --------------------------------- hit ---------------------------------- */

  /** Shape test in the clip's 100x100 cell space (head, torso+hair, feet). */
  function inShape(x, y, pad) {
    const p = pad || 0
    let dx = (x - 50) / (19.6 + p)
    let dy = (y - 29) / (17.6 + p)
    if (dx * dx + dy * dy <= 1) return true
    dx = (x - 50) / (24 + p)
    dy = (y - 60) / (26 + p)
    if (dx * dx + dy * dy <= 1) return true
    dx = (x - 50) / (12 + p)
    dy = (y - 86) / (8 + p)
    return dx * dx + dy * dy <= 1
  }

  /** Badge rectangle in cell units (0..100), or null when it is hidden. */
  function badgeBox() {
    if (!indicator || !indicator.visible) return null
    const badge = document.getElementById('fleet-badge')
    if (!badge) return null
    const r = badge.getBoundingClientRect()
    const stageBox = stage.getBoundingClientRect()
    if (!stageBox.width) return null
    return {
      x0: ((r.left - stageBox.left) / stageBox.width) * 100,
      x1: ((r.right - stageBox.left) / stageBox.width) * 100,
      y0: ((r.top - stageBox.top) / stageBox.height) * 100,
      y1: ((r.bottom - stageBox.top) / stageBox.height) * 100,
    }
  }

  function hitCell(dx, dy, pad) {
    if (!cell) return false
    const x = (dx / cell) * 100
    const y = (dy / cell) * 100
    if (inShape(x, y, pad)) return true

    // The fleet badge is a click target of its own, so the pointer must count as
    // "on the pet" while it is over the badge (the window is otherwise
    // click-through there and the badge could never be pressed).
    const box = badgeBox()
    if (box) {
      const m = 1.5
      if (x >= box.x0 - m && x <= box.x1 + m && y >= box.y0 - m && y <= box.y1 + m) return true
    }
    return false
  }

  function setInteractive(next, source, detail) {
    if (next === interactive) return
    interactive = next
    window.petApi.setInteractive(next)
    document.body.classList.toggle('hovering', next)
    if (!next) document.body.classList.remove('grabbing')
    // Which of the three callers flipped it, and with what coordinates. Every
    // click-through toggle is an OS call, so unexplained churn here is exactly
    // what wedges the window after a lock/unlock.
    window.petApi.log('interactive=' + next + ' via ' + (source || '?') + (detail ? ' ' + detail : ''))
  }

  /**
   * Pointer health counters.
   *
   * "I cannot drag it any more" has two very different causes and they need
   * opposite fixes: either the OS never delivers the click (click-through flag
   * wedged) or the click arrives and the gesture state is stuck. Counting the
   * events the window actually sees is the only way to tell them apart, because
   * Electron cannot read the OS flag back.
   */
  const pointerStats = { move: 0, down: 0, up: 0, buttons: 0, lastAt: performance.now(), lastDownAt: -1e9 }

  function notePointer(kind, event) {
    pointerStats.lastAt = performance.now()
    pointerStats.buttons = event && typeof event.buttons === 'number' ? event.buttons : 0
    if (kind === 'move') {
      pointerStats.move += 1
      return
    }
    if (kind === 'down') pointerStats.lastDownAt = pointerStats.lastAt
    pointerStats[kind] += 1
    window.petApi.log(
      'pointer' +
        kind +
        ' interactive=' +
        interactive +
        ' buttons=' +
        pointerStats.buttons +
        ' target=' +
        ((event.target && (event.target.id || event.target.className)) || '-')
    )
  }

  /* -------------------------------- clips --------------------------------- */

  function pickRandom(list) {
    if (!list || !list.length) return null
    return list[Math.floor(Math.random() * list.length)]
  }

  /** Every random-action clip, flattened across the manifest's categories. */
  function actionPool() {
    const groups = (clips.manifest && clips.manifest.actions) || {}
    const all = []
    for (const names of Object.values(groups)) all.push(...names)
    return all
  }

  function enterState(state, previous) {
    if (!clips) return
    const manifest = clips.manifest || {}

    if (state === STATE.SLEEP) {
      clips.onEnded = (name) => {
        if (name === manifest.sleepLoop || name === 'sleepLoop') return
        if (pet && pet.state === STATE.SLEEP) clips.play('sleepLoop')
      }
      clips.play('sleepStart', { force: true })
      return
    }

    if (state === STATE.REACT) {
      const key = pickRandom(manifest.clicks)
      if (!key) return
      clips.onEnded = (name) => {
        if (name === key && pet) pet.endReact()
      }
      clips.play(key, { force: true })
      const duration = clips.duration(key)
      if (pet && duration) pet.reactDuration = Math.max(0.7, duration)
      return
    }

    if (state === STATE.ACT) {
      // `forcedAct` lets a menu command pick the performance (dance, ...),
      // instead of always drawing from the random pool.
      const forced = pet && pet.forcedAct
      const key = forced || pickRandom(actionPool())
      if (!key) return
      clips.onEnded = (name) => {
        if (name === key && pet) pet.endAction()
      }
      clips.play(key, { force: true })
      const duration = clips.duration(key)
      if (pet) {
        pet.reactDuration = Math.max(0.6, duration || 6)
        if (forced) pet.forcedAct = null
      }
      return
    }

    if (previous === STATE.SLEEP && state === STATE.IDLE) {
      clips.onEnded = (name) => {
        if (name === manifest.sleepEnd || name === 'sleepEnd') {
          if (pet && pet.state === STATE.IDLE) clips.play('idle')
        }
      }
      clips.play('sleepEnd', { force: true })
      return
    }

    clips.onEnded = null
    if (state === STATE.DRAG || state === STATE.FALL) clips.play('drag')
    else if (state === STATE.WALK) clips.play(pickRandom(manifest.moves) || 'walk')
    else clips.play('idle')
  }

  /**
   * Force one specific performance clip instead of drawing from the random
   * pool. `setState(ACT)` alone cannot do this: when the pet is already acting
   * the state does not change and enterState() is never re-entered.
   */
  function startAct(key) {
    if (!pet || !clips || !key) return
    if (pet.state === STATE.DRAG || pet.state === STATE.FALL) return
    pet.wake()
    pet.forcedAct = key
    pet.reactDuration = clips.duration(key) || 4
    if (pet.state === STATE.ACT) {
      pet.stateTime = 0
      lastState = STATE.ACT
      enterState(STATE.ACT, STATE.ACT)
    } else {
      pet.setState(STATE.ACT)
    }
  }

  /**
   * DSH state overrides the idle pool: while the fleet is busy or waiting, the
   * pet plays that work clip instead of breathing. Drag/drag gestures, clicks
   * and sleep still win — being grabbed must always feel immediate.
   */
  function applyFleetClip() {
    if (!clips || !pet || !fleetView) return
    const busyStates = [STATE.IDLE, STATE.WALK, STATE.ACT, STATE.REACT]
    if (!busyStates.includes(pet.state)) return

    const clip = fleetView.clipFor(fleetView.mode)
    if (!clip) {
      fleetOverride = null
      clips.onEnded = null
      clips.play('idle')
      return
    }
    if (fleetOverride === clip) return
    fleetOverride = clip
    clips.onEnded = null
    clips.play(clip, { force: true })
  }

  /* ------------------------------- screen -------------------------------- */

  /**
   * Screen perception. Only the strongest scenes get a matching clip; the
   * detailed readout lives in the "look once" dialog, so the pet never has to
   * wear a floating speech bubble on the desktop.
   */
  const SCREEN_ACTS = { night: '哈欠连天', video: '东张西望' }
  const SCREEN_ACT_GAP = 180000

  let screenOn = false
  let screenScene = null
  let latestScreen = null
  let lastScreenActAt = -1e9

  function setScreenOn(next) {
    screenOn = Boolean(next)
    const eye = document.getElementById('screen-eye')
    if (eye) eye.classList.toggle('active', screenOn)
    if (!screenOn) screenScene = null
  }

  function onScreenSample(features) {
    if (!features) return
    latestScreen = features
    screenScene = features.scene
    if (!screenOn || !pet) return
    if (features.look) return
    if (pet.state !== STATE.IDLE) return
    const now = performance.now()
    if (now - lastScreenActAt < SCREEN_ACT_GAP) return
    const clip = SCREEN_ACTS[features.scene]
    if (!clip) return
    lastScreenActAt = now
    startAct(clip)
  }

  /* -------------------------------- input --------------------------------- */

  window.addEventListener('pointermove', (event) => {
    if (!pet) return
    notePointer('move', event)

    if (press) {
      const dx = event.screenX - press.screenX
      const dy = event.screenY - press.screenY
      if (!press.moved && Math.abs(dx) + Math.abs(dy) > DRAG_SLOP) {
        press.moved = true
        pet.beginDrag()
        document.body.classList.add('grabbing')
      }
      if (press.moved) {
        pet.placeSprite(press.spriteX + dx)
        pet.placeSpriteY(press.spriteY + dy)
      }
      return
    }

    const pad = interactive ? HIT_PAD : 0
    const dx = event.clientX - pet.offX
    const dy = event.clientY - pet.offY
    const hit = hitCell(dx, dy, pad)
    if (hit && pet.state === STATE.WALK) pet.pauseWander()
    // Enter only. Leaving is decided by the cursor poll, which uses one
    // coordinate basis for both the pointer and the pet; the forwarded event
    // coordinates disagree with it by tens of pixels, which used to toggle the
    // click-through flag several times a second.
    if (hit) setInteractive(true, 'move', 'x=' + Math.round(dx) + ' y=' + Math.round(dy))
  })

  window.addEventListener('pointerdown', (event) => {
    if (!pet) return
    notePointer('down', event)
    if (event.button === 2) {
      window.petApi.showMenu()
      return
    }
    // The fleet badge handles its own click; starting a drag here would swallow
    // it (press + capture steal the click from the element).
    if (event.target && event.target.closest && event.target.closest('#fleet-badge')) {
      return
    }
    // Do NOT require `interactive` here.
    //
    // Receiving a left pointerdown at all means Windows already decided this
    // window is not click-through, i.e. the OS flag and this variable disagree
    // — and the variable is the stale one. Gating the press on it is what made
    // "cannot drag it any more" survive every previous fix: the hit test from a
    // forwarded move ran first, flipped the flag to click-through, and the press
    // that was already in flight got dropped on this line.
    if (event.button !== 0) return
    press = {
      screenX: event.screenX,
      screenY: event.screenY,
      spriteX: pet.spriteX,
      spriteY: pet.spriteY,
      moved: false,
    }
    pet.wake()
    try {
      stage.setPointerCapture(event.pointerId)
      capturedId = event.pointerId
    } catch (err) {
      /* best effort */
    }
  })

  function endPress(event) {
    notePointer('up', event)
    if (!press) return
    const wasDrag = press.moved
    press = null
    document.body.classList.remove('grabbing')
    try {
      stage.releasePointerCapture(event.pointerId)
    } catch (err) {
      /* ignore */
    }
    capturedId = null
    if (!pet) return
    if (wasDrag) pet.endDrag()
    else pet.react()
  }

  window.addEventListener('pointerup', endPress)
  window.addEventListener('pointercancel', endPress)
  // Leaving the window means we can no longer be over the pet; drop the
  // interactive state immediately instead of waiting for the next cursor poll,
  // otherwise a fast move+click can be swallowed by the pet window.
  document.addEventListener('pointerleave', () => {
    if (press) return
    // The poll is the authority: if it just said the pointer is on the pet, a
    // forwarded leave is noise (the two event sources disagree while the window
    // is click-through) and flipping the flag here only causes churn.
    if (pollHit && performance.now() - pollHitAt < 120) return
    setInteractive(false, 'leave')
  })
  window.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    // Same reasoning as pointerdown: if the event arrived, the OS let it through.
    window.petApi.showMenu()
  })

  window.addEventListener('resize', () => {
    layout()
    if (pet) pet.setSize(cell, window.innerWidth, slack)
  })

  /* ------------------------------- frame loop ------------------------------ */

  function loop(now) {
    requestAnimationFrame(loop)
    const dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000))
    lastFrame = now
    if (!pet || !clips) return

    pet.update(dt)

    if (pet.state !== lastState) {
      const previous = lastState
      lastState = pet.state
      enterState(pet.state, previous)
      // Entering a neutral state must re-apply the fleet clip, not the idle one.
      if (pet.state === STATE.IDLE) applyFleetClip()
    }

    const pose = pet.pose()
    clips.setTransform(pet.offX, pet.offY, pose.bob, pose.sx, pose.sy)
    if (indicator) indicator.setTransform(pet.offX, pet.offY, pose.bob)

    if (Math.abs(pet.pos.x - lastSent.x) >= 1 || Math.abs(pet.pos.y - lastSent.y) >= 1) {
      lastSent = { x: pet.pos.x, y: pet.pos.y }
      window.petApi.moveWindow({ x: Math.round(pet.pos.x), y: Math.round(pet.pos.y) })
    }
  }

  async function runMeasure(player) {
    window.petApi.log('measure: start 114 clips')
    const result = await window.PetMeasure.run(player, { samples: 8 })
    window.petApi.log('measure: done ' + Object.keys(result.bounds).length + '/' + result.total)
    for (const name of result.failures.slice(0, 5)) {
      window.petApi.log('measure failure: ' + name)
    }
    const payload = { rev: Date.now(), crop: player.manifest.crop, bounds: result.bounds }
    try {
      await window.petApi.saveMeasure(payload)
    } catch (err) {
      window.petApi.log('measure save failed: ' + (err && err.message))
    }
  }

  /* -------------------------------- bootstrap ------------------------------ */

  async function boot() {
    const env = await window.petApi.env()
    slack = Number(env.slack) || 16
    pet = new Pet(env)
    layout()
    pet.setSize(cell, window.innerWidth, slack)

    const manifest = window.PET_CLIP_MANIFEST
    if (!manifest) throw new Error('clip manifest missing')
    clips = new window.PetClips.ClipPlayer(stage)
    await clips.load(manifest)
    clips.layout(cell)

    // Measurement mode: write per-clip bounds instead of running the pet.
    if (location.search.indexOf('measure') >= 0) {
      await runMeasure(clips)
      return
    }

    // Diagnostic: render one named clip so framing can be checked per clip.
    const forced = new URLSearchParams(location.search).get('clip')
    if (forced) {
      clips.play(forced, { force: true })
      clips.onEnded = () => {
        if (window.petApi && window.petApi.log) window.petApi.log('clip finished: ' + forced)
      }
      return
    }

    // DSH integration is optional: if the bridge is not running, the pet just
    // stays a plain pet. Nothing below ever surfaces an error to the user.
    // PET_NO_FLEET disables it wholesale, which is how screenshots of the pet
    // itself are taken without agent state overriding the animation.
    const fleetDisabled = env.noFleet === true
    if (!fleetDisabled) fleetView = new FleetView()

    // Screen-vision indicator: into the stage, so it sits in the pet's cell and
    // rides along with the stage transform.
    const eye = document.getElementById('screen-eye')
    if (eye) stage.appendChild(eye)
    setScreenOn(env.screen === true)

    const fleetRoot = document.getElementById('fleet')
    if (fleetRoot && !fleetDisabled) {
      fleetRoot.classList.remove('hidden')
      indicator = new FleetIndicator({
        root: fleetRoot,
        bubble: document.getElementById('fleet-bubble'),
        badge: document.getElementById('fleet-badge'),
        count: document.getElementById('fleet-count'),
        // Clicking the number lists the agents behind it.
        onBadgeClick: (agents) => {
          window.petApi.log('fleet badge clicked, agents=' + agents.length)
          window.petApi.showFleetMenu(agents)
        },
      })
    }

    const reportFleet = (sourceId) => (snapshot) => {
      const change = fleetView.update(sourceId, snapshot)
      // Only log transitions: counts alone churn every couple of seconds and
      // would bury everything else in pet.log.
      if (change.changed && change.mode !== MODE.offline) {
        window.petApi.log(
          'fleet ' + change.mode +
          ' (' + change.sources.join('+') + ')' +
          ' running=' + change.counts.running +
          ' waiting=' + change.counts.waiting +
          ' error=' + change.counts.error
        )
      }
      if (indicator && !fleetTestMode) indicator.render(change)
      applyFleetClip()
    }

    if (!fleetDisabled) {
      fleet = new FleetClient({
        baseUrl: 'http://127.0.0.1:17301',
        pollMs: 2000,
        onUpdate: reportFleet('dsh'),
        onStatus: (status) => {
          window.petApi.log('dsh link ' + status)
          if (status === 'offline') {
            fleetView.drop('dsh')
            applyFleetClip()
          }
        },
      })
      fleet.start()
    }

    // ZCode: the main process polls its SQLite database and pushes snapshots.
    if (window.petApi.onZcode && !fleetDisabled) {
      const onZcode = reportFleet('zcode')
      window.petApi.onZcode(onZcode)
      window.petApi.onZcodeStatus((status) => {
        window.petApi.log('zcode link ' + status)
        if (status === 'offline') {
          fleetView.drop('zcode')
          applyFleetClip()
        }
      })
      // Attach may happen after the first poll; pull whatever is already known.
      if (window.petApi.zcodeLatest) {
        window.petApi
          .zcodeLatest()
          .then((latest) => {
            if (latest && latest.snapshot) onZcode(latest.snapshot)
          })
          .catch(() => {})
      }
    }

    window.petApi.log('clips loaded: ' + Object.keys(manifest.files).length)

    // Diagnostic: render a synthetic fleet state so the readout can be checked
    // without waiting for a real approval. Never used in normal runs.
    const fake = new URLSearchParams(location.search).get('fleet-test')
    if (fake && indicator) {
      fleetTestMode = true
      const counts =
        fake === 'alert'
          ? { running: 3, waiting: 1, error: 0, idle: 2 }
          : fake === 'error'
            ? { running: 1, waiting: 0, error: 2, idle: 3 }
            : { running: 4, waiting: 0, error: 0, idle: 1 }
      indicator.render({ mode: fake, counts, sources: ['test'], changed: true })
      window.petApi.log('fleet-test: rendered ' + fake + ' ' + JSON.stringify(counts))
    }

    lastState = pet.state
    enterState(pet.state, null)
    lastSent = { x: pet.pos.x, y: pet.pos.y }

    if (window.petApi.onScreen) window.petApi.onScreen(onScreenSample)

    window.petApi.onCursor((point) => {
      if (!pet) return
      const spriteX = pet.pos.x + pet.offX
      const cx = spriteX + pet.cell / 2
      const cy = pet.pos.y + pet.cell * 0.56
      if (pet.state === STATE.SLEEP && Math.hypot(point.x - cx, point.y - cy) < 130) pet.wake()

      if (!press) {
        const pad = interactive ? HIT_PAD : 0
        const dx = point.x - spriteX
        const dy = point.y - (pet.pos.y + pet.offY)
        const hit = hitCell(dx, dy, pad)
        pollHit = hit
        pollHitAt = performance.now()
        setInteractive(hit, 'poll', 'x=' + Math.round(dx) + ' y=' + Math.round(dy) + ' pad=' + pad)
        // A walking pet slides under a still pointer, flipping the hit test and
        // dropping clicks that land in a click-through frame. Stop moving while
        // the pointer is on the pet so it can actually be grabbed.
        if (hit && pet.state === STATE.WALK) pet.pauseWander()
      }
    })

    window.petApi.onWorkArea((area) => {
      if (pet) pet.setWorkArea(area)
    })

    window.petApi.onAction((action) => {
      if (!pet) return
      // Two resets, because the two halves have different risks:
      //   reset-gesture   only drops a half-finished drag (safe anywhere)
      //   reset           also forces click-through off (touches an OS-level
      //                   window flag, so only after hide/show)
      if (action === 'reset' || action === 'reset-gesture') {
        if (capturedId !== null) {
          try {
            stage.releasePointerCapture(capturedId)
          } catch (err) {
            /* already released */
          }
          capturedId = null
        }
        press = null
        document.body.classList.remove('grabbing')
        // A drag that never received pointerup also leaves the pet stuck in its
        // dragging pose, which reads as "it won't move any more".
        if (pet.state === STATE.DRAG) pet.endDrag()
        if (action === 'reset') setInteractive(false, 'reset')
        return
      }
      if (action === 'dance') {
        // Menu command: the pet picks a dance clip and performs it.
        const list = Array.from(DANCE_CLIPS)
        startAct(list[Math.floor(Math.random() * list.length)])
        return
      }
      if (action === 'wake' || action === 'say') pet.react()
      else if (action === 'sleep') pet.sleep()
      else if (action === 'center') {
        const wa = pet.workArea
        pet.placeSprite(wa.x + (wa.width - pet.cell) / 2)
        pet.pos.y = wa.y + (wa.height - pet.cell) / 2
      }
    })

    window.petApi.onConfig((config) => {
      if (!pet || !config) return
      if (typeof config.wander === 'boolean') pet.wander = config.wander
      if (typeof config.screen === 'boolean') setScreenOn(config.screen)
    })

    lastFrame = performance.now()
    requestAnimationFrame(loop)

    // Health beat for the main process. Cheap (4/s, plain numbers) and the only
    // way main can see whether pointer events are reaching the page at all.
    setInterval(() => {
      window.petApi.reportInput({
        interactive,
        pressing: press !== null,
        dragging: pet ? pet.state === STATE.DRAG : false,
        sincePointer: Math.round(performance.now() - pointerStats.lastAt),
        // How long since the page last saw a pointerdown. The main process
        // needs this to tell "the OS swallowed the press" from "this press was
        // received but deliberately ignored (fleet badge, early boot)".
        lastDownAgo: Math.round(performance.now() - pointerStats.lastDownAt),
        counts: { move: pointerStats.move, down: pointerStats.down, up: pointerStats.up },
        buttons: pointerStats.buttons,
      })
    }, 250)

    // Debug hook used by the interface test to know where the pet really is.
    window.__spriteRect = () => ({
      x: Math.round(pet.pos.x + pet.offX),
      y: Math.round(pet.pos.y + pet.offY),
      cell: pet.cell,
    })

    // Force the walk state so the flicker check can run deterministically.
    window.__forceWalk = () => {
      pet.setState(STATE.WALK)
      pet.walkUntil = pet.stateTime + 3
    }
    // Same predicate the cursor poll uses, so a test can prove the hit area and
    // click-through agree.
    window.__hit = (dx, dy) => hitCell(dx, dy, 0)
    window.__petState = () => (pet ? pet.state : null)
    // Screen perception: what the last sample said, and a way to inject a
    // synthetic scene so the reaction path can be tested without a video.
    window.__screenState = () => ({ on: screenOn, scene: screenScene, latest: latestScreen })
    window.__screenSim = (scene) =>
      onScreenSample({
        at: Date.now(),
        scene: scene || 'video',
        lum: 0.33,
        sat: 0.22,
        motion: 0.07,
        detail: 0.1,
        warm: 0,
        simulated: true,
      })
    window.__inputState = () => ({
      pressing: press !== null,
      dragging: pet.state === STATE.DRAG,
      petState: pet.state,
      interactive,
      captured: capturedId,
      pos: { x: Math.round(pet.pos.x), y: Math.round(pet.pos.y) },
      offX: Math.round(pet.offX * 10) / 10,
      pointer: {
        sincePointer: Math.round(performance.now() - pointerStats.lastAt),
        sinceDown: Math.round(performance.now() - pointerStats.lastDownAt),
        move: pointerStats.move,
        down: pointerStats.down,
        up: pointerStats.up,
        buttons: pointerStats.buttons,
      },
    })
  }

  boot().catch((err) => {
    console.error('[pet] renderer boot failed:', err)
    window.petApi.log('boot failed: ' + (err && err.message))
  })
})()
