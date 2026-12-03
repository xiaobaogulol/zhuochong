'use strict'

const path = require('node:path')
const fs = require('node:fs')
const { app, Tray, ipcMain, screen, nativeImage, globalShortcut, powerMonitor, Menu, clipboard, shell, dialog } = require('electron')

const { createSettings } = require('./settings')
const { buildMenu } = require('./menu')
const { createPetWindow, clampWindow, spanFor, BASE_CELL, WINDOW_SPAN, WINDOW_SLACK } = require('./window')
const { init: initLog, log } = require('./log')
const { ZcodeSource } = require('./zcode')
const { ScreenVision, describe: describeScreen } = require('./vision')

const DEV = !app.isPackaged
const START_HIDDEN = process.argv.includes('--hidden')

// This machine refuses Chromium's sandbox initialisation (mojo named pipes are
// denied), which kills the packaged app before any of our code runs. There is
// no retry loop inside a packaged build, so disable the renderer sandbox up
// front; the app only ever loads local files it ships with.
app.commandLine.appendSwitch('no-sandbox')

/**
 * Pick a data directory Chromium can actually write to.
 *
 * Chromium creates its profile (lock file, GPU cache, ...) before any of our
 * code runs, and dies silently when that directory is read-only. Probing here
 * turns "double-click does nothing" into a working app on a temp profile.
 */
function resolveDataDir() {
  const fs = require('node:fs')
  const os = require('node:os')

  const writable = (dir) => {
    try {
      fs.mkdirSync(dir, { recursive: true })
      const probe = path.join(dir, '.write-probe')
      fs.writeFileSync(probe, 'ok')
      // Deleting the probe is a bonus, not a requirement: sandboxes often allow
      // creating files but deny removing them, and treating that as "unwritable"
      // used to leave the app pointing at a directory that does not exist.
      try {
        fs.unlinkSync(probe)
      } catch (err) {
        /* keep the probe file; the directory is still usable */
      }
      return true
    } catch (err) {
      return false
    }
  }

  // Packaged builds keep their profile next to the executable: a portable
  // folder the user owns, which cannot be a half-broken profile left behind by
  // earlier runs. Development keeps using LocalAppData.
  const localAppData = process.env.LOCALAPPDATA
  const exeDir = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath)
  const portableDir = path.join(exeDir, 'data')

  const preferred = process.env.PET_DATA_DIR
    ? path.resolve(process.env.PET_DATA_DIR)
    : app.isPackaged
      ? portableDir
      : localAppData
        ? path.join(localAppData, 'zhuochong-pet')
        : app.getPath('userData')

  if (writable(preferred)) return { dir: preferred, fallback: false }

  // Chromium needs a writable profile even when the preferred folder is not
  // available. The app's own folder comes next so a confined launch (where only
  // the project directory is writable) still works.
  const appRoot = path.join(__dirname, '..', '..')
  const candidates = [
    path.join(appRoot, '.data'),
    localAppData ? path.join(localAppData, 'zhuochong-pet') : null,
    app.getPath('userData'),
    localAppData ? path.join(localAppData, 'zhuochong-data') : null,
    path.join(os.tmpdir(), 'zhuochong-data'),
  ].filter(Boolean)

  for (const dir of candidates) {
    if (writable(dir)) return { dir, fallback: true }
  }

  // Nothing probed clean: still create the preferred folder so the profile path
  // exists, and let Chromium report whatever it cannot do.
  try {
    fs.mkdirSync(preferred, { recursive: true })
  } catch (err) {
    /* ignore */
  }
  return { dir: preferred, fallback: false }
}

const dataDir = resolveDataDir()
try {
  app.setPath('userData', dataDir.dir)
} catch (err) {
  console.warn('[pet] cannot set userData:', err.message)
}

// Log before anything can fail: a launch that dies before `ready` (sandbox or
// single-instance handover) still leaves a trace instead of vanishing silently.
initLog(dataDir.dir)
log('main loaded', { argv: process.argv.slice(1), pid: process.pid })

let settings = null
let win = null
let tray = null
let trayImage = null
let toggleShortcut = null
let repairShortcut = null
// Last health beat from the renderer (pointer event counters). The main process
// cannot read the Windows click-through flag back, so this is the only evidence
// available about whether the page is actually receiving input.
let lastInputReport = null
let lastRepairAt = 0
let petCell = BASE_CELL
let petSpanW = BASE_CELL * WINDOW_SPAN
let petSpanH = BASE_CELL + WINDOW_SLACK
// The window rect Windows reports includes a few invisible border pixels that
// are NOT part of the page. Pinning that outer size on every move is required:
// setPosition() alone re-derives the rect from physical pixels and, on
// fractional display scales (125%), grows the window by 1-2px per call.
let pinnedOuter = null
let hidden = START_HIDDEN
let cursorTimer = null
let saveTimer = null
let workAreaKey = ''
let quitting = false
let zcode = null
let lastZcodeSnapshot = null
let lastZcodeStatus = 'starting'
let vision = null
let latestScreen = null
let lastScreenScene = ''
let screenPaused = false

if (!app.requestSingleInstanceLock()) {
  // Distinguish "another copy owns the lock" from "the lock cannot be created
  // at all" (restricted token, denied namespace). The difference matters: the
  // first case is normal handover, the second one means this launch is doomed
  // and saying "another instance is running" just hides the real problem.
  let detail = 'unknown'
  try {
    const probePath = path.join(app.getPath('userData'), 'lock-probe.tmp')
    const fd = fs.openSync(probePath, 'wx')
    fs.closeSync(fd)
    fs.unlinkSync(probePath)
    detail = 'data dir is writable, another instance owns the lock'
  } catch (err) {
    detail = 'cannot write data dir: ' + err.code
  }
  console.log('[pet] 单实例锁获取失败（' + detail + '）')
  log('single instance lock failed', { detail })
  app.quit()
} else {
  app.on('second-instance', () => revealPet())
  app.whenReady().then(init).catch((err) => {
    console.error('[pet] boot failed:', err)
    app.quit()
  })
}

/**
 * Create the pet window and wire everything that belongs to it.
 *
 * Extracted from init() so the window can be rebuilt: after a lock/unlock
 * cycle the OS-level window state (click-through, layered attributes, input
 * routing) cannot be trusted, and no amount of setIgnoreMouseEvents() calls
 * reliably clears it. Building a new window is the only deterministic reset.
 */
function spawnWindow(why) {
  const created = createPetWindow({ settings })
  win = created.win
  petCell = created.cell
  petSpanW = created.spanW
  petSpanH = created.spanH
  const initialBounds = win.getBounds()
  pinnedOuter = { width: initialBounds.width, height: initialBounds.height }
  log('window created', {
    why,
    cell: petCell,
    span: [petSpanW, petSpanH],
    pos: created.pos,
    outer: pinnedOuter,
  })

  win.webContents.on('console-message', (...args) => {
    const event = args[0]
    if (event && typeof event === 'object' && 'message' in event) {
      log('console', event.level ?? '', event.message, event.lineNumber ?? '', event.sourceId ?? '')
    } else {
      log('console', args[1], args[2])
    }
  })
  win.webContents.on('did-fail-load', (_e, code, desc) => log('did-fail-load', code, desc))
  win.webContents.on('render-process-gone', (_e, details) => log('render-process-gone', details))
  win.webContents.on('preload-error', (_e, p, err) => log('preload-error', p, err))

  win.on('move', onWindowMove)
  win.on('resize', () => {
    if (!win || win.isDestroyed()) return
    log('window resized', win.getBounds())
  })
  win.on('closed', () => {
    win = null
  })

  let shown = false
  const fallback = setTimeout(() => showOnce('timeout'), 1500)
  function showOnce(via) {
    if (shown) return
    shown = true
    clearTimeout(fallback)
    if (!win || win.isDestroyed()) return
    log('showOnce via', via, { hidden })
    if (!hidden) win.showInactive()
    startCursorLoop()
    setTimeout(() => {
      if (!win || win.isDestroyed()) return
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      log('window state', {
        visible: win.isVisible(),
        bounds: win.getBounds(),
        opacity: win.getOpacity(),
        topmost: win.isAlwaysOnTop(),
        display: {
          id: display.id,
          scale: display.scaleFactor,
          bounds: display.bounds,
          workArea: display.workArea,
        },
      })
    }, 1200)
  }
  win.once('ready-to-show', () => showOnce('ready-to-show'))
  win.webContents.once('did-finish-load', () => showOnce('did-finish-load'))

  return win
}

/**
 * Replace the window with a fresh one, keeping its position.
 *
 * Used after lock/unlock: rebuilding is the only way to guarantee a clean
 * click-through and input state, at the cost of reloading the clips (~0.3s).
 */
function rebuildWindow(why) {
  if (!win || win.isDestroyed()) {
    spawnWindow(why)
    return
  }
  const bounds = win.getBounds()
  settings.set('position', { x: bounds.x, y: bounds.y })
  settings.flush()

  const old = win
  win = null
  stopCursorLoop()

  log('rebuilding window', { why, bounds })
  // A fresh page means the old counters are meaningless; leaving them around
  // would make the very first health beat look like a wedge.
  lastInputReport = null
  // Build the replacement FIRST: destroying the last window fires
  // 'window-all-closed', which quits the app before the new one exists.
  spawnWindow(why)

  try {
    old.removeAllListeners()
    old.destroy()
  } catch (err) {
    log('rebuild: destroy failed', err.message)
  }

  // Prove the replacement is alive and receiving input rather than assuming it,
  // because "the rebuild fixed it" was claimed twice without evidence.
  setTimeout(() => {
    if (!win || win.isDestroyed()) return
    win.webContents
      .executeJavaScript('window.__inputState && window.__inputState()', true)
      .then((state) => log('post-rebuild input state', state))
      .catch((err) => log('post-rebuild probe failed', err.message))
  }, 1800)
}

function init() {
  settings = createSettings(app.getPath('userData'))
  log('boot', {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    dataDir: app.getPath('userData'),
    fallbackDataDir: dataDir.fallback,
    argv: process.argv.slice(1),
  })
  process.on('uncaughtException', (err) => log('uncaughtException', err))

  spawnWindow('boot')
  initScreenVision()

  if (process.env.PET_IFACE_TEST) {
    setTimeout(() => {
      log('iface test: hide')
      hidePet()
    }, 2500)
    setTimeout(() => {
      log('iface test: reveal')
      revealPet()
    }, 4500)
    setTimeout(async () => {
      try {
        const rect = await win.webContents.executeJavaScript('window.__spriteRect && window.__spriteRect()', true)
        log('sprite rect', rect)
      } catch (err) {
        log('sprite rect failed', err.message)
      }
    }, 6200)
  }

  if (process.env.PET_PROBE) {
    if (process.env.PET_PROBE_SAY) setTimeout(() => sendAction('say'), 900)
    setTimeout(() => probeRenderer(), 2500)
  }

  if (process.env.PET_BADGE_TEST) {
    setTimeout(async () => {
      try {
        const result = await win.webContents.executeJavaScript(
          `(() => {
            const badge = document.getElementById('fleet-badge')
            if (!badge) return 'no badge element'
            const r = badge.getBoundingClientRect()
            const info = { text: badge.textContent, rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] }
            badge.dispatchEvent(new MouseEvent('click', {
              bubbles: true, cancelable: true,
              clientX: r.x + r.width / 2, clientY: r.y + r.height / 2,
            }))
            return info
          })()`,
          true,
        )
        log('badge test: clicked', result)
      } catch (err) {
        log('badge test failed', err)
      }
    }, 4500)
  }

  if (process.env.PET_INPUT_TEST) {
    setTimeout(() => runInputTest(), 4000)
  }

  if (process.env.PET_DRAG_TEST) {
    setTimeout(() => runDragTest(), 2200)
  }

  if (process.env.PET_SCREEN_TEST) {
    setTimeout(() => runScreenTest(), 3200)
  }

  // Periodically publish the sprite rect in screen coordinates. Diagnostics
  // that drive the real mouse from outside need to know where the pet actually
  // is, and the pet walks, so a one-shot reading is never enough.
  if (process.env.PET_PROBE_RECT) {
    setInterval(() => {
      if (!win || win.isDestroyed()) return
      win.webContents
        .executeJavaScript('window.__spriteRect && window.__spriteRect()', true)
        .then((rect) => log('probe rect', rect))
        .catch(() => {})
    }, 2500)
  }

  if (process.env.PET_SCALE_TEST) {
    setTimeout(() => {
      actions.setScale(1.35)
      setTimeout(() => log('scale 1.35 ->', win.getBounds()), 400)
    }, 2000)
    setTimeout(() => {
      actions.setScale(1)
      setTimeout(() => log('scale 1.00 ->', win.getBounds()), 400)
    }, 3200)
    setTimeout(() => {
      actions.setScale(0.75)
      setTimeout(() => log('scale 0.75 ->', win.getBounds()), 400)
    }, 4400)
  }

  registerIpc()
  createTray()
  registerToggleShortcut()
  registerRepairShortcut()
  startZcode()
  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    if (zcode) {
      zcode.stop()
      zcode = null
    }
  })

  screen.on('display-added', onDisplaysChanged)
  screen.on('display-removed', onDisplaysChanged)
  screen.on('display-metrics-changed', onDisplaysChanged)

  const powerHandlers = registerPowerEvents()

  // Lets the unlock path be exercised without actually locking the screen.
  if (process.env.PET_POWER_TEST) {
    setTimeout(() => {
      log('power test: simulating lock')
      powerHandlers.onSuspend('test-lock')
      setTimeout(() => {
        log('power test: simulating unlock')
        powerHandlers.onResume('test-unlock')
      }, 1500)
    }, 4000)
  }

  /**
   * Diagnostic: reproduce the click-through wedge on demand.
   *
   * The real failure only happens around a lock/unlock, which cannot be driven
   * from a script. Forcing setIgnoreMouseEvents(true) from the main process
   * while the page still believes it is interactive reproduces the same OS
   * state, so the recovery path can be measured instead of assumed.
   *
   * `soft` wedges once; `hard` keeps re-wedging, which defeats the cheap flag
   * reset and forces the window-rebuild rung.
   */
  if (process.env.PET_WEDGE_SIM) {
    const hard = process.env.PET_WEDGE_SIM === 'hard'
    // The sim needs the mouse driven onto the sprite from outside the app, so
    // publish the sprite rect in screen coordinates before wedging.
    const publishSprite = () => {
      if (!win || win.isDestroyed()) return
      win.webContents
        .executeJavaScript('window.__spriteRect && window.__spriteRect()', true)
        .then((rect) => log('wedge sim: sprite rect', rect))
        .catch((err) => log('wedge sim: sprite rect failed', err.message))
    }
    setTimeout(publishSprite, 4500)
    setTimeout(() => {
      publishSprite()
      if (!win || win.isDestroyed()) return
      log('wedge sim: forcing click-through', { hard })
      win.setIgnoreMouseEvents(true, { forward: true })
      if (!hard) return
      const timer = setInterval(() => {
        if (!win || win.isDestroyed()) return
        win.setIgnoreMouseEvents(true, { forward: true })
        log('wedge sim: re-forced click-through')
      }, 700)
      setTimeout(() => {
        clearInterval(timer)
        log('wedge sim: stopped re-forcing')
      }, 9000)
    }, 6000)
  }

  app.on('window-all-closed', () => {
    log('window-all-closed -> quit')
    app.quit()
  })
  app.on('activate', () => revealPet())
  app.on('before-quit', () => {
    log('before-quit', { quitting })
    quitting = true
    stopCursorLoop()
    if (saveTimer) clearTimeout(saveTimer)
    if (settings) settings.flush()
  })
  win.on('close', () => log('window close'))
}

/* ------------------------------------------------------------------ */
/* zcode source                                                         */
/* ------------------------------------------------------------------ */

/**
 * ZCode keeps its state in a local SQLite database with no event stream, so the
 * main process polls it and pushes plain snapshots to the renderer. Failure is
 * never surfaced: no ZCode installed simply means this source stays offline.
 */
function startZcode() {
  try {
    zcode = new ZcodeSource({
      onUpdate: (snapshot) => {
        lastZcodeSnapshot = snapshot
        if (!win || win.isDestroyed()) return
        win.webContents.send('pet:zcode', snapshot)
        log('zcode', {
          rev: snapshot.rev,
          running: snapshot.counts.running,
          error: snapshot.counts.error,
          agents: snapshot.agents.length,
        })
      },
      onStatus: (status, detail) => {
        lastZcodeStatus = status
        log('zcode link ' + status, detail || '')
        if (win && !win.isDestroyed()) win.webContents.send('pet:zcode-status', status)
      },
    })
    zcode.start()
  } catch (err) {
    log('zcode source failed', err)
    zcode = null
  }
}

/* ------------------------------------------------------------------ */
/* power events (lock / sleep)                                          */
/* ------------------------------------------------------------------ */

/**
 * Locking the screen or suspending can swallow the pointerup that ends a drag,
 * and can leave the OS click-through flag out of sync with the page. Either
 * one shows up as "the pet will not move any more" until it is restarted, so
 * both transitions push the app back to a known state.
 *
 * Windows reports lock/unlock and suspend/resume separately and sometimes only
 * one pair fires, which is why the same recovery runs for all of them.
 */
/**
 * Click-through wedge detector.
 *
 * Electron cannot read the Windows click-through flag back, so the only usable
 * evidence is what the page actually receives. With `forward: true` the mouse
 * *moves* keep reaching the page even while it is click-through, but a button
 * press does not: a real press starts with pointerdown. So a report that says
 * "left button held, cursor already on the pet, and the page has no press"
 * means the OS swallowed the click — exactly the "cannot drag it any more"
 * state, and it is observable without guessing.
 *
 * The rungs are ordered by cost: re-applying the OS flag (cheap, sometimes
 * enough) and then rebuilding the window (expensive, always works).
 */
const wedge = { pressedBefore: false, armedAt: 0, armedDown: -1, rung: 0, repairAt: 0 }

function checkInputWedge(state) {
  if (hidden) return
  const pressing = Boolean(state.pressing)
  const dragging = Boolean(state.dragging)
  const pressed = (Number(state.buttons) & 1) === 1
  const down = state.counts && Number(state.counts.down)

  // A press the page did see is proof the window is fine.
  if (pressing || dragging) {
    wedge.armedAt = 0
    wedge.pressedBefore = pressed
    wedge.armedDown = Number.isFinite(down) ? down : -1
    return
  }

  const rising = pressed && !wedge.pressedBefore
  wedge.pressedBefore = pressed

  if (!pressed) {
    wedge.armedAt = 0
    return
  }

  if (rising) {
    // Only a press that began while the pointer was already on the pet counts;
    // dragging in from elsewhere with the button held is not a wedge. A press
    // the page DID receive recently is not a wedge either — that covers clicks
    // it deliberately ignores, like the fleet badge.
    const lastDownAgo = Number(state.lastDownAgo)
    wedge.armedAt = state.interactive && lastDownAgo > 500 ? Date.now() : 0
    wedge.armedDown = Number.isFinite(down) ? down : -1
    return
  }

  if (!wedge.armedAt) return
  if (Number.isFinite(down) && down !== wedge.armedDown) {
    // The click did arrive, just late.
    wedge.armedAt = 0
    return
  }

  const now = Date.now()
  if (now - wedge.armedAt < 400) return
  if (now - wedge.repairAt < 8000) return

  const heldMs = now - wedge.armedAt
  wedge.repairAt = now
  wedge.armedAt = 0
  wedge.rung += 1
  log('input wedge detected', {
    rung: wedge.rung,
    heldMs,
    interactive: state.interactive,
  })

  if (!win || win.isDestroyed()) return
  if (wedge.rung === 1) {
    // Cheapest possible repair: re-apply the OS flag and drop any gesture state.
    try {
      win.setIgnoreMouseEvents(false)
    } catch (err) {
      log('wedge reset failed', err.message)
    }
    sendAction('reset')
    return
  }

  wedge.rung = 0
  rebuildWindow('wedge')
}

function onInputReport(state) {
  if (!state || typeof state !== 'object') return
  const previous = lastInputReport
  lastInputReport = { ...state, at: Date.now() }
  if (state.counts && previous && state.counts.down !== previous.counts.down) {
    log('input beat: press received', {
      interactive: state.interactive,
      down: state.counts.down,
      move: state.counts.move,
    })
  }
  // Whether forwarded moves carry the real button state decides whether the
  // wedge can be detected at all, so record every change.
  if (previous && previous.buttons !== state.buttons) {
    log('input beat: buttons', { buttons: state.buttons, interactive: state.interactive })
  }
  try {
    checkInputWedge(state)
  } catch (err) {
    log('wedge check failed', err.message)
  }
}

function registerPowerEvents() {
  const handlers = {}

  handlers.onSuspend = (why) => {
    log('power: ' + why)
    stopCursorLoop()
    screenPaused = true
    // A press that never ended would otherwise look like a wedge right after
    // the screen comes back.
    wedge.armedAt = 0
    wedge.pressedBefore = false
    lastInputReport = null
    // Only drop the gesture: touching the click-through flag here can wedge it
    // on Windows, and nothing needs to change while the screen is locked.
    if (win && !win.isDestroyed()) win.webContents.send('pet:action', 'reset-gesture')
  }

  handlers.onResume = (why) => {
    if (!win || win.isDestroyed()) return
    screenPaused = false
    wedge.armedAt = 0
    wedge.pressedBefore = false
    wedge.rung = 0
    lastInputReport = null
    log('power: ' + why, { opacity: win.getOpacity(), visible: win.isVisible() })
    // Rebuild rather than poke at window flags.
    //
    // setIgnoreMouseEvents controls an OS-level layered-window attribute that
    // Windows can leave wedged after a lock/unlock cycle — even a later
    // setIgnoreMouseEvents(false) does not clear it, and the pet then ignores
    // every click ("cannot drag it any more"). Nothing short of a fresh window
    // reliably resets that state, so pay the ~0.3s clip reload and rebuild.
    setTimeout(() => {
      if (!win || win.isDestroyed()) return
      rebuildWindow('power-' + why)
    }, 250)
  }

  powerMonitor.on('lock-screen', () => handlers.onSuspend('lock-screen'))
  powerMonitor.on('suspend', () => handlers.onSuspend('suspend'))
  powerMonitor.on('unlock-screen', () => handlers.onResume('unlock-screen'))
  powerMonitor.on('resume', () => handlers.onResume('resume'))

  return handlers
}

/* ------------------------------------------------------------------ */
/* window plumbing                                                      */
/* ------------------------------------------------------------------ */

function workAreaNearPet() {
  const [x, y] = win.getPosition()
  const display = screen.getDisplayNearestPoint({
    x: Math.round(x + petSpanW / 2),
    y: Math.round(y + petCell / 2),
  })
  return display.workArea
}

function makeEnv() {
  const [x, y] = win.getPosition()
  const display = screen.getDisplayNearestPoint({ x: Math.round(x + petSpanW / 2), y: Math.round(y + petCell / 2) })
  return {
    cell: petCell,
    spanW: petSpanW,
    spanH: petSpanH,
    slack: WINDOW_SLACK,
    snap: snapStepFor(display.scaleFactor),
    position: { x, y },
    workArea: workAreaNearPet(),
    // Diagnostic override: tests that drive the real mouse need a pet that
    // stays where it was measured.
    wander: process.env.PET_WANDER_OFF ? false : Boolean(settings.get('wander')),
    sleepAfterSec: Number(settings.get('sleepAfterSec')) || 180,
    // Diagnostic: run as a plain pet with no DSH/ZCode status overriding clips.
    noFleet: process.env.PET_NO_FLEET === '1',
    // Whether screen vision is already allowed (the menu toggles it at runtime).
    screen: screenWanted(),
    devMode: DEV,
  }
}

/**
 * DIP spacing whose multiples land exactly on physical pixels.
 * At 125% that is 4 DIP (4 * 1.25 = 5 physical px), which is what keeps a
 * window move from rounding the reported size up or down by one.
 */
function snapStepFor(scale) {
  const value = Number(scale) || 1
  const frac = Math.abs(value - Math.round(value))
  if (frac < 1e-6) return 1
  const step = Math.round(1 / frac)
  return step >= 1 && step <= 16 ? step : 1
}

/* ------------------------------------------------------------------ */
/* screen vision                                                        */
/* ------------------------------------------------------------------ */

/**
 * Screen vision is opt-in. `settings.screen` stays undefined until the user
 * answers the consent dialog, so "never asked" can be told apart from "said no".
 * PET_SCREEN_TEST / PET_SCREEN exist for development only.
 */
function screenWanted() {
  return (
    settings.get('screen') === true ||
    process.env.PET_SCREEN === '1' ||
    process.env.PET_SCREEN_TEST === '1'
  )
}

function initScreenVision() {
  if (vision) return
  vision = new ScreenVision({
    intervalMs: process.env.PET_SCREEN_TEST ? 1000 : 3000,
    log,
    // Follow the pet's display, not the primary one: on a multi-monitor desk she
    // should react to what is behind her, not to whatever is on screen 1.
    getDisplay: () => {
      if (!win || win.isDestroyed()) return screen.getPrimaryDisplay()
      const [x, y] = win.getPosition()
      return screen.getDisplayNearestPoint({
        x: Math.round(x + petSpanW / 2),
        y: Math.round(y + petCell / 2),
      })
    },
    // No sampling while hidden, locked or suspended.
    shouldSample: () => !hidden && !screenPaused && Boolean(win) && !win.isDestroyed(),
    onSample: (features) => {
      // A dark UI is not a dark room: only call it `night` late at night,
      // otherwise it is just a dark-mode app and the pet should not tell the
      // user to go to bed at 2 pm.
      if (features.scene === 'night') {
        const hour = new Date().getHours()
        features.scene = hour >= 22 || hour < 6 ? 'night' : 'dark'
      }
      latestScreen = features
      if (features.scene !== lastScreenScene) {
        lastScreenScene = features.scene
        log('screen scene', {
          scene: features.scene,
          lum: features.lum,
          sat: features.sat,
          motion: features.motion,
          moving: features.moving,
        })
      }
      if (win && !win.isDestroyed()) win.webContents.send('pet:screen', features)
    },
    onError: (err) => log('screen sample failed', err && err.message),
  })
  if (screenWanted()) vision.start()
  log('screen vision ready', { enabled: vision.isRunning(), intervalMs: vision.intervalMs })
}

/** Explicit consent, at the moment the user turns it on — never at startup. */
function screenConsentOptions() {
  return {
    type: 'question',
    buttons: ['允许', '先不用'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
    title: '看见屏幕',
    message: '让桌宠看看你的屏幕？',
    detail:
      '开启后，桌宠每隔约 3 秒截一张很小的缩略图，只在本机计算亮度、颜色和画面变化，用来做出反应。\n\n' +
      '缩略图不会上传，平时也不会保存；只有你点「看一眼现在的屏幕」时，才会存一张截图到数据目录。\n\n' +
      '不想被看时，随时在右键菜单里关掉。',
  }
}

function applyScreenPreference(enabled) {
  settings.set('screen', enabled)
  if (!vision) initScreenVision()
  if (enabled) vision.start()
  else vision.stop()
  if (win && !win.isDestroyed()) win.webContents.send('pet:config', { screen: enabled })
  log('screen set', { enabled })
}

/** Keep only the newest look-*.png files: one explicit screenshot per look. */
function pruneLooks(dir, keep) {
  try {
    const files = fs
      .readdirSync(dir)
      .filter((name) => name.startsWith('look-') && name.endsWith('.png'))
      .sort()
    while (files.length > keep) {
      const name = files.shift()
      try {
        fs.unlinkSync(path.join(dir, name))
      } catch (err) {
        /* a locked file is not worth failing the look over */
      }
    }
  } catch (err) {
    /* directory may not exist yet */
  }
}

/**
 * "Look once": a single full-resolution grab on explicit request. This is the
 * only path that writes an image, and it keeps the newest few so the folder
 * cannot grow without bound.
 */
async function lookScreen(options) {
  const silent = Boolean(options && options.silent)
  if (!vision) initScreenVision()
  try {
    const { image, features } = await vision.capture({ full: true })
    const stamp = new Date().toISOString().replace('T', '_').replace(/[:.]/g, '-').slice(0, 19)
    const file = path.join(app.getPath('userData'), 'look-' + stamp + '.png')
    fs.writeFileSync(file, image.toPNG())
    pruneLooks(app.getPath('userData'), 8)
    latestScreen = features
    log('screen look', {
      file,
      scene: features.scene,
      lum: features.lum,
      motion: features.motion,
      size: features.size,
    })
    if (win && !win.isDestroyed()) win.webContents.send('pet:screen', { ...features, look: path.basename(file) })
    if (!silent && win && !win.isDestroyed()) {
      await dialog.showMessageBox(win, {
        type: 'info',
        buttons: ['知道了'],
        noLink: true,
        title: '它看到了',
        message: describeScreen(features),
        detail: '截图已存到：\n' + file,
      })
    }
    return { file, features }
  } catch (err) {
    log('screen look failed', err && err.message)
    if (!silent && win && !win.isDestroyed()) {
      await dialog.showMessageBox(win, {
        type: 'error',
        buttons: ['知道了'],
        noLink: true,
        title: '看不了',
        message: '这次没看到屏幕',
        detail: String((err && err.message) || err),
      })
    }
    return null
  }
}

function onWindowMove() {
  if (!win || win.isDestroyed()) return

  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    if (!win || win.isDestroyed()) return
    const [x, y] = win.getPosition()
    settings.set('position', { x, y })
  }, 600)

  const wa = workAreaNearPet()
  const key = [wa.x, wa.y, wa.width, wa.height].join(',')
  if (key !== workAreaKey) {
    workAreaKey = key
    win.webContents.send('pet:workarea', wa)
  }
}

function onDisplaysChanged() {
  if (!win || win.isDestroyed()) return
  const [x, y] = win.getPosition()
  const clamped = clampWindow(x, y, petCell)
  if (clamped.x !== x || clamped.y !== y) {
    win.setBounds({ x: clamped.x, y: clamped.y, width: pinnedOuter.width, height: pinnedOuter.height })
  }
  const wa = workAreaNearPet()
  workAreaKey = [wa.x, wa.y, wa.width, wa.height].join(',')
  win.webContents.send('pet:workarea', wa)
}

function startCursorLoop() {
  if (cursorTimer) return
  cursorTimer = setInterval(() => {
    if (!win || win.isDestroyed()) return
    const point = screen.getCursorScreenPoint()
    win.webContents.send('pet:cursor', { x: point.x, y: point.y })
  }, 30)
}

function stopCursorLoop() {
  if (!cursorTimer) return
  clearInterval(cursorTimer)
  cursorTimer = null
}

function sendAction(name) {
  if (win && !win.isDestroyed()) win.webContents.send('pet:action', name)
}

/** Diagnostic: synthesize a drag inside the page and watch the window bounds. */
async function runDragTest() {
  if (!win || win.isDestroyed()) return
  log('drag test before', win.getBounds())
  const script = `(() => {
    const stage = document.getElementById('stage')
    const rect = stage.getBoundingClientRect()
    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2
    const mk = (type, x, y, buttons) => new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true,
      clientX: cx, clientY: cy, screenX: x, screenY: y, button: 0, buttons
    })
    window.dispatchEvent(mk('pointermove', 1200, 700, 0))
    window.dispatchEvent(mk('pointerdown', 1200, 700, 1))
    for (let i = 1; i <= 10; i++) window.dispatchEvent(mk('pointermove', 1200 + i * 4, 700 - i * 28, 1))
    window.dispatchEvent(mk('pointerup', 1240, 420, 0))
    return 'ok'
  })()`
  try {
    const out = await win.webContents.executeJavaScript(script, true)
    log('drag test dispatched', out)
  } catch (err) {
    log('drag test failed', err)
  }
  setTimeout(() => {
    if (win && !win.isDestroyed()) log('drag test after', win.getBounds())
  }, 700)
}

/**
 * Diagnostic: simulate a drag that never receives pointerup (what a lock screen
 * does), then the power-hook reset, then a fresh drag. Logs each probe so a
 * stuck gesture is visible instead of guessed at.
 */
async function runInputTest() {
  if (!win || win.isDestroyed()) return
  const js = (code) => win.webContents.executeJavaScript(code, true)

  try {
    await js(`(() => {
      const stage = document.getElementById('stage')
      const cell = Number(stage.dataset.cell) || 176
      const r = stage.getBoundingClientRect()
      const cx = r.left + cell / 2
      const cy = r.top + cell / 2
      const mk = (type, dx, dy) => new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse',
        isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
        clientX: cx + dx, clientY: cy + dy, screenX: 900 + dx, screenY: 700 + dy,
      })
      window.__t = {
        start() {
          window.dispatchEvent(mk('pointermove', 0, 0))
          window.dispatchEvent(mk('pointerdown', 0, 0))
          window.dispatchEvent(mk('pointermove', 40, 12))
          return window.__inputState()
        },
        again() {
          window.dispatchEvent(mk('pointermove', 0, 0))
          window.dispatchEvent(mk('pointerdown', 0, 0))
          window.dispatchEvent(mk('pointermove', 30, 10))
          const s = window.__inputState()
          window.dispatchEvent(mk('pointerup', 30, 10))
          return s
        },
      }
      return true
    })()`)

    log('input test: abandoned drag', await js('window.__t.start()'))

    // Exactly what the power hooks send on lock/suspend.
    if (win && !win.isDestroyed()) win.webContents.send('pet:action', 'reset')
    await new Promise((r) => setTimeout(r, 250))
    log('input test: after reset', await js('window.__inputState()'))

    // Recovery path: the cursor poll re-derives interaction from where the
    // pointer actually is. The live poll would overwrite the injected position
    // within 30ms, so pause it for the duration of the check.
    stopCursorLoop()
    const rect = await js('window.__spriteRect()')
    if (win && !win.isDestroyed()) {
      win.webContents.send('pet:cursor', {
        x: rect.x + rect.cell / 2,
        y: rect.y + rect.cell * 0.55,
      })
    }
    await new Promise((r) => setTimeout(r, 200))
    log('input test: after cursor', await js('window.__inputState()'))

    log('input test: fresh drag', await js('window.__t.again()'))
    startCursorLoop()

    // Flicker check: make the pet walk, then hold the pointer on it. A walking
    // pet used to slide out from under the cursor, flipping click-through and
    // dropping clicks; it must now stop and stay interactive.
    await js(`(() => {
      const s = window.__inputState()
      window.__forceWalk && window.__forceWalk()
      return s
    })()`)
    await new Promise((r) => setTimeout(r, 100))

    stopCursorLoop()
    const rect2 = await js('window.__spriteRect()')
    let flips = 0
    let last = null
    for (let i = 0; i < 12; i += 1) {
      if (win && !win.isDestroyed()) {
        win.webContents.send('pet:cursor', {
          x: rect2.x + rect2.cell / 2,
          y: rect2.y + rect2.cell * 0.55,
        })
      }
      await new Promise((r) => setTimeout(r, 120))
      const state = await js('window.__inputState()')
      if (last !== null && state.interactive !== last) flips += 1
      last = state.interactive
      if (i === 11) log('input test: hold result', state)
    }
    log('input test: interactive flips while holding pointer', flips)
    startCursorLoop()
  } catch (err) {
    log('input test failed', err)
  }
}

/** Temporary introspection hook, enabled with PET_PROBE=1. */async function probeRenderer() {
  if (!win || win.isDestroyed()) return
  const script = `(() => {
    const videos = Array.from(document.querySelectorAll('video.clip'))
    const visible = videos.find((v) => v.classList.contains('visible'))
    const stage = document.getElementById('stage')
    const fleet = document.getElementById('fleet')
    const badge = document.getElementById('fleet-badge')
    const bubble = document.getElementById('fleet-bubble')
    const count = document.getElementById('fleet-count')
    const rect = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
    }
    return {
      inner: [window.innerWidth, window.innerHeight],
      dpr: window.devicePixelRatio,
      stage: stage ? { width: stage.style.width, transform: stage.style.transform } : null,
      clipCount: videos.length,
      decoded: videos.filter((v) => v.readyState >= 2).length,
      visible: visible
        ? {
            clip: visible.dataset.clip,
            size: [visible.videoWidth, visible.videoHeight],
            duration: Number.isFinite(visible.duration) ? Math.round(visible.duration * 100) / 100 : null,
            currentTime: Math.round(visible.currentTime * 100) / 100,
            paused: visible.paused,
          }
        : null,
      fleet: fleet
        ? {
            classes: fleet.className,
            opacity: getComputedStyle(fleet).opacity,
            width: fleet.style.width,
            transform: fleet.style.transform,
            badge: {
              text: count ? count.textContent : null,
              classes: badge ? badge.className : null,
              rect: rect(badge),
            },
            bubble: {
              text: bubble ? bubble.textContent : null,
              shown: bubble ? bubble.classList.contains('show') : false,
              rect: rect(bubble),
            },
          }
        : null,
    }
  })()`
  try {
    const result = await win.webContents.executeJavaScript(script, true)
    log('probe', result)
    const image = await win.capturePage()
    const target = path.join(app.getPath('userData'), 'capture.png')
    require('node:fs').writeFileSync(target, image.toPNG())
    log('capture saved', { size: image.getSize(), file: target })
  } catch (err) {
    log('probe failed', err)
  }
}

/**
 * Diagnostic: prove screen vision actually runs end to end.
 *
 * `PET_SCREEN_TEST=1` enables it, waits for a few samples, logs the feature
 * numbers (the only thing that ever leaves the sampler), performs one explicit
 * "look once" (the only path that writes an image) and then injects a synthetic
 * "video" scene so the renderer's reaction can be captured without a video.
 */
async function runScreenTest() {
  if (!win || win.isDestroyed()) return
  const js = (code) => win.webContents.executeJavaScript(code, true)
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const shot = async (name) => {
    try {
      const image = await win.capturePage()
      const file = path.join(app.getPath('userData'), name + '.png')
      fs.writeFileSync(file, image.toPNG())
      log('screen test: shot', { name, file, size: image.getSize() })
    } catch (err) {
      log('screen test: shot failed', { name, error: err.message })
    }
  }

  log('screen test: begin', { running: vision && vision.isRunning() })
  try {
    // Two warm-up samples are swallowed, so the first report lands around
    // 3 seconds in (1 s interval in test mode).
    await wait(4500)
    log('screen test: sample', latestScreen)
    log('screen test: describe', describeScreen(latestScreen))
    log('screen test: eye', await js('document.getElementById("screen-eye") && document.getElementById("screen-eye").className'))

    const look = await lookScreen({ silent: true })
    log('screen test: look', look && {
      file: look.file,
      scene: look.features.scene,
      lum: look.features.lum,
      size: look.features.size,
    })

    // Deterministic reaction: pretend the screen started moving.
    if (!win || win.isDestroyed()) return
    win.webContents.send('pet:screen', {
      at: Date.now(),
      scene: 'video',
      lum: 0.4,
      sat: 0.3,
      motion: 0.08,
      moving: 0.45,
      detail: 0.12,
      warm: 0,
      simulated: true,
      force: true,
    })
    await wait(800)
    log('screen test: reaction', await js('window.__screenState && window.__screenState()'))
    await shot('screen-reaction')

    // Toggle off through the same config path the menu uses.
    if (win && !win.isDestroyed()) win.webContents.send('pet:config', { screen: false })
    await wait(300)
    log('screen test: eye off', await js('document.getElementById("screen-eye") && document.getElementById("screen-eye").className'))
    log('screen test: done')
  } catch (err) {
    log('screen test failed', err && err.message)
  }
}

function revealPet() {
  hidden = false
  if (!win || win.isDestroyed()) return
  if (!win.isVisible()) win.showInactive()
  win.setOpacity(1)
  win.webContents.send('pet:action', 'reset')
  startCursorLoop()
  log('revealed')
}

/**
 * Hide by making the window transparent instead of hiding it.
 *
 * Electron's hide()/show() leaves the Windows click-through flag stuck on: after
 * a hide/show cycle even an explicit setIgnoreMouseEvents(false) does not clear
 * WS_EX_TRANSPARENT, so the pet can never be clicked again. Keeping the window
 * alive and just fading it out avoids that state entirely.
 */
function hidePet() {
  hidden = true
  if (win && !win.isDestroyed()) {
    // A drag interrupted by hiding never receives pointerup, so drop the
    // gesture state before the window stops receiving input.
    win.webContents.send('pet:action', 'reset')
    win.setIgnoreMouseEvents(true, { forward: true })
    win.setOpacity(0)
  }
  stopCursorLoop()
  log('hidden')
  // Windows 11 tucks new tray icons into the overflow flyout, so a hidden pet
  // must announce how to get back or it looks lost.
  if (tray && !tray.isDestroyed()) {
    try {
      tray.displayBalloon({
        icon: trayImage || undefined,
        title: '桌宠已隐藏',
        content: toggleShortcut ? '按 ' + toggleShortcut + ' 恢复显示' : '点任务栏托盘图标恢复显示',
      })
    } catch (err) {
      log('balloon failed', err.message)
    }
  }
}

/**
 * A global shortcut is the escape hatch: if the tray icon is buried in the
 * overflow area, this still brings the pet back.
 */
function registerToggleShortcut() {
  const candidates = ['Control+Alt+P', 'Control+Alt+Shift+P', 'Control+Alt+O']
  for (const accelerator of candidates) {
    try {
      if (globalShortcut.register(accelerator, () => toggleVisible())) {
        toggleShortcut = accelerator
        log('shortcut registered', accelerator)
        return
      }
    } catch (err) {
      log('shortcut failed', accelerator, err.message)
    }
  }
  log('shortcut registration failed for all candidates')
}

function toggleVisible() {
  if (hidden) revealPet()
  else hidePet()
}

/**
 * Repair shortcut, separate from the show/hide one.
 *
 * Deliberately something the user can hit without the tray icon: if the pet is
 * unresponsive, hunting for a tray item is exactly the wrong moment to need
 * precision. A rebuild costs ~0.4s and loses nothing but the current animation.
 */
function registerRepairShortcut() {
  const candidates = ['Control+Alt+Shift+R', 'Control+Alt+R', 'Control+Alt+Shift+F5']
  for (const accelerator of candidates) {
    try {
      if (globalShortcut.register(accelerator, () => actions.repair())) {
        repairShortcut = accelerator
        log('repair shortcut registered', accelerator)
        return
      }
    } catch (err) {
      log('repair shortcut failed', accelerator, err.message)
    }
  }
  log('repair shortcut registration failed for all candidates')
}

function resizePet(scale) {
  if (!win || win.isDestroyed()) return
  const next = Math.round(BASE_CELL * scale)
  const nextSpans = spanFor(next)
  const nextSpan = nextSpans.spanW
  const before = win.getBounds()
  petCell = next
  petSpanW = nextSpan
  petSpanH = nextSpans.spanH
  // setContentSize keeps the PAGE size exact regardless of the invisible
  // border, so the canvas is never clipped or stretched by a scale change.
  win.setContentSize(nextSpan, nextSpans.spanH)
  const after = win.getBounds()
  pinnedOuter = { width: after.width, height: after.height }
  const x = before.x + Math.round((before.width - after.width) / 2)
  const y = before.y + (before.height - after.height)
  const target = clampWindow(x, y, petCell)
  win.setBounds({ x: target.x, y: target.y, width: after.width, height: after.height })
  win.webContents.send('pet:workarea', workAreaNearPet())
}

function applyAutoStart(enabled) {
  if (!app.isPackaged) return
  // A portable build unpacks into a temp folder on every run, so execPath points
  // at a throwaway copy. electron-builder exposes the real launcher path; using
  // execPath there would register an autostart entry that breaks after reboot.
  const target = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      path: target,
      args: ['--hidden'],
    })
    log('autostart', { enabled, target })
  } catch (err) {
    console.warn('[autostart]', err.message)
  }
}

const actions = {
  toggleVisible,
  /**
   * Force a clean window. The click-through flag, the layered attributes and
   * the input routing are all OS state that Electron cannot read back, so the
   * only guaranteed repair is a new HWND. Exposed in the menu and on a global
   * shortcut because "sometimes it will not drag" must never be a terminal
   * state that requires quitting the app.
   */
  repair() {
    if (Date.now() - lastRepairAt < 1500) return
    lastRepairAt = Date.now()
    log('manual repair requested', { shortcut: repairShortcut })
    revealPet()
    rebuildWindow('manual')
  },
  center() {
    // The renderer owns the sprite offset, so it does the centring; the main
    // process only knows the window rect.
    revealPet()
    sendAction('center')
  },
  setScale(scale) {
    settings.set('scale', scale)
    resizePet(scale)
  },
  setAlwaysOnTop(enabled) {
    settings.set('alwaysOnTop', enabled)
    if (win && !win.isDestroyed()) win.setAlwaysOnTop(enabled, 'screen-saver')
  },
  setWander(enabled) {
    settings.set('wander', enabled)
    if (win && !win.isDestroyed()) win.webContents.send('pet:config', { wander: enabled })
  },
  /**
   * Screen vision is opt-in with an explicit dialog, because "the pet watches
   * the screen" is a bigger promise than a checkbox label can carry. Declining
   * leaves the setting unwritten and the sampler off.
   */
  setScreen(enabled) {
    if (!enabled) {
      applyScreenPreference(false)
      return
    }
    const parent = win && !win.isDestroyed() ? win : null
    let pending
    try {
      pending = parent ? dialog.showMessageBox(parent, screenConsentOptions()) : dialog.showMessageBox(screenConsentOptions())
    } catch (err) {
      // A parent that cannot host a modal (focusable:false) must not make the
      // feature impossible to turn on.
      pending = dialog.showMessageBox(screenConsentOptions())
    }
    pending
      .then((result) => {
        if (result.response === 0) applyScreenPreference(true)
        else log('screen consent declined')
      })
      .catch((err) => log('screen dialog failed', err && err.message))
  },
  look() {
    return lookScreen()
  },
  setAutoStart(enabled) {
    settings.set('autoStart', enabled)
    applyAutoStart(enabled)
  },
  devtools() {
    if (win && !win.isDestroyed()) win.webContents.toggleDevTools()
  },
  quit() {
    quitting = true
    app.quit()
  },
}

/* ------------------------------------------------------------------ */
/* tray + menus                                                         */
/* ------------------------------------------------------------------ */

function menuContext() {
  return {
    settings,
    isVisible: !hidden,
    send: sendAction,
    actions,
    shortcut: toggleShortcut,
    repairKey: repairShortcut,
  }
}

function createTray() {
  const candidates = [
    path.join(__dirname, '..', '..', 'build', 'tray-16.png'),
    path.join(__dirname, '..', '..', 'build', 'tray.png'),
    path.join(__dirname, '..', '..', 'build', 'icon.png'),
  ]
  let image = nativeImage.createEmpty()
  for (const candidate of candidates) {
    const loaded = nativeImage.createFromPath(candidate)
    if (!loaded.isEmpty()) {
      image = loaded
      break
    }
  }
  if (image.isEmpty()) log('tray image missing')
  trayImage = image
  tray = new Tray(image)
  tray.setToolTip('桌宠')
  tray.on('click', () => toggleVisible())
  tray.on('right-click', () => tray.popUpContextMenu(buildMenu(menuContext())))
  log('tray created', { size: image.getSize() })
}

function popupMenu() {
  if (!win || win.isDestroyed()) return
  buildMenu(menuContext()).popup({ window: win })
}

/* ------------------------------------------------------------------ */
/* ipc                                                                  */
/* ------------------------------------------------------------------ */

function registerIpc() {
  ipcMain.handle('pet:env', () => makeEnv())

  // The renderer may attach after the first ZCode poll already fired, so it can
  // pull the current state instead of waiting up to a full poll interval.
  ipcMain.handle('pet:zcode-latest', () => ({
    status: lastZcodeStatus,
    snapshot: lastZcodeSnapshot,
  }))

  ipcMain.handle('pet:save-measure', (_event, payload) => {
    const target = path.join(app.getPath('userData'), 'measure.json')
    fs.writeFileSync(target, JSON.stringify(payload, null, 1), 'utf8')
    log('measure saved', { file: target, clips: Object.keys(payload.bounds || {}).length })
    return target
  })

  ipcMain.on('pet:interactive', (_event, inside) => {
    if (!win || win.isDestroyed()) return
    win.setIgnoreMouseEvents(!inside, { forward: true })
    // Only fires on change (the renderer short-circuits), so this is cheap and
    // is the key trace when the click-through flag misbehaves.
    log('click-through', { ignore: !inside })
  })

  /**
   * Pointer health beat. Kept as plain counters so a later "cannot drag" report
   * can be answered from pet.log instead of guessed at: if `interactive` was
   * true but `down` never moved after a press, the OS swallowed the click.
   */
  ipcMain.on('pet:input-report', (_event, state) => {
    try {
      onInputReport(state)
    } catch (err) {
      log('input report failed', err.message)
    }
  })

  ipcMain.on('pet:move', (_event, pos) => {
    if (!win || win.isDestroyed() || !pos || !pinnedOuter) return
    const x = Number(pos.x)
    const y = Number(pos.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    win.setBounds({
      x: Math.round(x),
      y: Math.round(y),
      width: pinnedOuter.width,
      height: pinnedOuter.height,
    })
  })

  ipcMain.on('pet:menu', () => popupMenu())

  /**
   * Clicking the fleet badge lists which agents are working or waiting.
   *
   * A native popup is used rather than an in-window panel: the pet window is
   * only one cell tall and cannot grow a list, while a native menu draws outside
   * it and closes on its own. Clicking a row copies the session id, which is
   * what a session is actually identified by everywhere else.
   */
  ipcMain.on('pet:fleet-menu', (_event, agents) => {
    if (!win || win.isDestroyed()) return
    const list = Array.isArray(agents) ? agents.slice(0, 15) : []

    const label = (agent) => {
      const mark =
        agent.status === 'waiting' ? '⏳' : agent.status === 'error' ? '⚠' : '▶'
      const where = agent.cwd ? agent.cwd.replace(/^.*[\\/]/, '') : agent.title || ''
      const kind = agent.role === 'subagent' ? '子' : '主'
      const src = agent.source === 'zcode' ? 'ZCode' : 'DSH'
      const what = agent.waiting === 'approval' ? '等你确认' : agent.waiting === 'question' ? '等你回答' : ''
      return [mark, src + '·' + kind, where, what].filter(Boolean).join('  ')
    }

    const template = [
      { label: '在忙 / 等你确认', enabled: false },
      ...list.map((agent) => ({
        label: label(agent),
        sublabel: agent.id ? agent.id.slice(0, 8) + '…' : undefined,
        click: () => {
          try {
            clipboard.writeText(agent.id)
            log('fleet menu: copied id', { id: agent.id })
          } catch (err) {
            /* clipboard can fail while locked */
          }
        },
      })),
    ]

    if (list.length === 0) {
      template.push({ label: '（没有正在运行的 Agent）', enabled: false })
    }

    template.push({ type: 'separator' })
    template.push({
      label: '复制全部 ID',
      enabled: list.length > 0,
      click: () => {
        try {
          clipboard.writeText(list.map((a) => a.id).join('\n'))
        } catch (err) {
          /* ignore */
        }
      },
    })

    Menu.buildFromTemplate(template).popup({ window: win })
    log('fleet menu shown', { agents: list.length })
  })

  ipcMain.on('pet:log', (_event, message) => {
    log('renderer:', String(message))
    if (DEV) console.log('[renderer]', message)
  })
}
