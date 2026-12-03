'use strict'

const path = require('node:path')
const { app, BrowserWindow, screen } = require('electron')

/**
 * Size of the pet's own square cell, in DIP at scale 1.
 *
 * The span values below are not arbitrary: the window frame reports 2 extra
 * DIP of width, so (3*176 + 2) = 530 DIP is a whole number of physical pixels
 * at 100%, 125% and 150% (530 / 662.5 / 795). A frame whose physical size is
 * fractional can be reported 1 DIP wider or narrower after any move, and that
 * 1px flip is what makes a transparent window shimmer.
 */
const BASE_CELL = 176
/** The window is several cells wide and the pet travels inside it. */
const WINDOW_SPAN = 3
const SPAN_EXTRA_WIDTH = 2
/**
 * Extra window height (cell + 16 = 192 DIP, again exact at 100/125/150%).
 * The pet slides inside this slack instead of dragging the window along frame
 * by frame.
 */
const WINDOW_SLACK = 16

function spanFor(cell) {
  return {
    spanW: WINDOW_SPAN * cell + SPAN_EXTRA_WIDTH,
    spanH: cell + WINDOW_SLACK,
  }
}

function offsetFor(cell) {
  return Math.round((spanFor(cell).spanW - cell) / 2)
}

function displayForSprite(spriteLeft, spriteTop, cell) {
  return screen.getDisplayNearestPoint({
    x: Math.round(spriteLeft + cell / 2),
    y: Math.round(spriteTop + cell / 2),
  })
}

/** Clamp so the *pet* stays on screen, not the (wider, taller) window frame. */
function clampWindow(x, y, cell) {
  const off = offsetFor(cell)
  const display = displayForSprite(x + off, y, cell)
  const wa = display.workArea
  const left = Math.min(Math.max(x + off, wa.x), wa.x + wa.width - cell)
  const top = Math.min(Math.max(y, wa.y), wa.y + wa.height - cell)
  return { x: Math.round(left - off), y: Math.round(top) }
}

function defaultWindowPosition(cell) {
  const wa = screen.getPrimaryDisplay().workArea
  const off = offsetFor(cell)
  const left = wa.x + wa.width - cell - 56
  return { x: Math.round(left - off), y: Math.round(wa.y + wa.height - cell - 10) }
}

/**
 * The pet window: frameless, transparent, always on top, out of the taskbar,
 * and unable to take focus (clicking the pet never steals the caret from
 * whatever the user is typing in).
 */
function createPetWindow({ settings }) {
  const scale = Number(settings.get('scale')) || 1
  const cell = Math.round(BASE_CELL * scale)
  const { spanW, spanH } = spanFor(cell)
  // Bisection switch: PET_OPAQUE=1 renders a solid window so window placement
  // can be verified independently of transparency compositing.
  const opaque = process.env.PET_OPAQUE === '1'

  const saved = settings.get('position')
  const pos =
    saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)
      ? clampWindow(saved.x, saved.y, cell)
      : defaultWindowPosition(cell)

  const win = new BrowserWindow({
    x: pos.x,
    y: pos.y,
    width: spanW,
    height: spanH,
    frame: false,
    transparent: !opaque,
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: Boolean(settings.get('alwaysOnTop')),
    show: false,
    backgroundColor: opaque ? '#33cc66' : '#00000000',
    acceptFirstMouse: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  })

  // Measurement mode reads pixels back from file:// videos, which needs the
  // file-access switch. It never applies in normal runs.
  if (process.env.PET_MEASURE) {
    app.commandLine.appendSwitch('allow-file-access-from-files')
  }

  win.setAlwaysOnTop(Boolean(settings.get('alwaysOnTop')), 'screen-saver')
  win.setSkipTaskbar(true)
  // Start click-through: the renderer flips this the moment the pointer is
  // over the pet's body. `forward: true` is what lets mousemove reach the page
  // while clicks still fall through to the desktop.
  win.setIgnoreMouseEvents(true, { forward: true })

  const page = path.join(__dirname, '..', 'renderer', 'index.html')
  if (process.env.PET_MEASURE) win.loadFile(page, { search: 'measure=1' })
  else if (process.env.PET_FLEET_TEST) win.loadFile(page, { search: 'fleet-test=' + encodeURIComponent(process.env.PET_FLEET_TEST) })
  else if (process.env.PET_CLIP) win.loadFile(page, { search: 'clip=' + encodeURIComponent(process.env.PET_CLIP) })
  else win.loadFile(page)

  return { win, cell, spanW, spanH, pos }
}

module.exports = {
  createPetWindow,
  clampWindow,
  offsetFor,
  spanFor,
  BASE_CELL,
  WINDOW_SPAN,
  WINDOW_SLACK,
}
