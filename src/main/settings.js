'use strict'

const fs = require('node:fs')
const path = require('node:path')

const DEFAULTS = Object.freeze({
  version: 1,
  scale: 1,
  position: null, // { x, y } in DIP screen coordinates
  alwaysOnTop: true,
  autoStart: false,
  wander: true,
  sleepAfterSec: 180,
})

/**
 * Durable settings with atomic replacement.
 * A pet is a resident process: a half-written config must never be able to
 * prevent the next launch, so every write goes to a temp file and is renamed.
 */
function createSettings(dir) {
  const file = path.join(dir, 'settings.json')
  let data = { ...DEFAULTS }

  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed && typeof parsed === 'object') data = { ...DEFAULTS, ...parsed }
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('[settings] unreadable, using defaults:', err.message)
  }

  let pending = null
  let warned = false

  function flush() {
    if (pending) {
      clearTimeout(pending)
      pending = null
    }
    const tmp = file + '.tmp'
    try {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
      fs.renameSync(tmp, file)
    } catch (err) {
      if (!warned) {
        warned = true
        console.warn('[settings] save failed:', err.message)
      }
    }
  }

  function scheduleSave() {
    if (pending) clearTimeout(pending)
    pending = setTimeout(flush, 250)
  }

  return {
    file,
    get all() {
      return data
    },
    get(key) {
      return data[key]
    },
    set(key, value) {
      if (data[key] === value) return
      data[key] = value
      scheduleSave()
    },
    patch(obj) {
      Object.assign(data, obj)
      scheduleSave()
    },
    flush,
  }
}

module.exports = { createSettings, DEFAULTS }
