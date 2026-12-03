'use strict'

/**
 * Launcher that makes `electron .` reliable from any shell.
 *
 * Three environment quirks are handled here:
 *
 *  1. ELECTRON_RUN_AS_NODE makes electron.exe behave like plain node, so the
 *     app exits immediately with "app is undefined". Strip it.
 *  2. stdio is inherited (not piped) so this also works in shells where
 *     creating a pipe for a child's output is denied.
 *  3. Chromium's sandbox can fail to initialise (exit code 0x80000003 =
 *     STATUS_BREAKPOINT, or a mojo "access denied" on first run) in restricted
 *     shells. When that happens within the first seconds we retry once with
 *     --no-sandbox instead of making the user figure it out.
 *
 * Extra arguments are forwarded to the app, e.g. `node scripts/start.js --dev`.
 */
const { spawn } = require('node:child_process')
const path = require('node:path')

const electronBinary = require('electron')

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const appRoot = path.join(__dirname, '..')
const passthrough = process.argv.slice(2)
const alreadyNoSandbox = passthrough.includes('--no-sandbox')

const CRASH_WINDOW_MS = 6000
let attempt = 0

function launch(extraArgs) {
  attempt += 1
  const args = [appRoot, ...passthrough, ...extraArgs]
  const startedAt = Date.now()

  const child = spawn(electronBinary, args, { stdio: 'inherit', env })

  child.on('error', (err) => {
    console.error('[start] 启动失败：' + err.message)
    process.exit(1)
  })

  child.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal)
      return
    }

    const lived = Date.now() - startedAt
    const earlyCrash = code !== 0 && lived < CRASH_WINDOW_MS

    if (earlyCrash && attempt === 1 && !alreadyNoSandbox) {
      console.warn('[start] Electron 启动即退出（code=' + code + '），按 Chromium 沙箱初始化失败处理，用 --no-sandbox 重试一次……')
      launch(['--no-sandbox'])
      return
    }

    if (code !== 0) {
      console.error('[start] Electron 退出码 ' + code + (attempt > 1 ? '（重试后仍然失败）' : ''))
    } else if (lived < CRASH_WINDOW_MS && attempt > 1) {
      // A clean, quick exit is what Electron does when another copy already
      // holds the single-instance lock; that copy should have shown itself.
      console.warn('[start] 本次启动很快以 0 退出：通常说明已有一只桌宠在运行，它已被叫出来（不会再开第二只）。')
    }
    process.exit(code == null ? 0 : code)
  })
}

launch([])
