'use strict'

const fs = require('node:fs')
const path = require('node:path')

let file = null
let ready = false

function init(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true })
    file = path.join(dir, 'pet.log')
    // Append, never truncate: a second instance that bails out on the
    // single-instance lock must not wipe the running instance's log.
    fs.appendFileSync(file, '\n=== session ' + new Date().toISOString() + ' ===\n')
    ready = true
  } catch (err) {
    ready = false
  }
}

function log(...parts) {
  if (!ready) return
  const line = new Date().toISOString() + '  ' + parts.map(stringify).join(' ') + '\n'
  try {
    fs.appendFileSync(file, line)
  } catch (err) {
    ready = false
  }
}

function stringify(value) {
  if (typeof value === 'string') return value
  if (value instanceof Error) return value.stack || value.message
  try {
    return JSON.stringify(value)
  } catch (err) {
    return String(value)
  }
}

module.exports = { init, log }
