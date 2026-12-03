'use strict'

const { contextBridge, ipcRenderer } = require('electron')

function subscribe(channel) {
  return (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on(channel, handler)
    return () => ipcRenderer.removeListener(channel, handler)
  }
}

contextBridge.exposeInMainWorld('petApi', {
  env: () => ipcRenderer.invoke('pet:env'),
  setInteractive: (inside) => ipcRenderer.send('pet:interactive', Boolean(inside)),
  moveWindow: (pos) => ipcRenderer.send('pet:move', pos),
  showMenu: () => ipcRenderer.send('pet:menu'),
  showFleetMenu: (agents) => ipcRenderer.send('pet:fleet-menu', agents),
  log: (message) => ipcRenderer.send('pet:log', String(message)),
  // Cheap health beat: how many DOM pointer events the window actually sees.
  // Used to tell an OS-level click-through wedge ("no events at all") from a
  // stuck gesture ("events arrive, state is wrong").
  reportInput: (state) => ipcRenderer.send('pet:input-report', state),
  saveMeasure: (payload) => ipcRenderer.invoke('pet:save-measure', payload),
  onCursor: subscribe('pet:cursor'),
  onWorkArea: subscribe('pet:workarea'),
  onAction: subscribe('pet:action'),
  onConfig: subscribe('pet:config'),
  onZcode: subscribe('pet:zcode'),
  onZcodeStatus: subscribe('pet:zcode-status'),
  zcodeLatest: () => ipcRenderer.invoke('pet:zcode-latest'),
  // Screen vision results: feature numbers only, never pixels.
  onScreen: subscribe('pet:screen'),
})
