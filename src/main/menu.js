'use strict'

const { Menu, app } = require('electron')

const SCALE_CHOICES = [
  { label: '小', value: 0.75 },
  { label: '中', value: 1 },
  { label: '大', value: 1.35 },
]

/**
 * One menu serves both the tray icon and the pet's right-click, so the two
 * surfaces can never drift apart.
 */
function buildMenu(ctx) {
  const { settings, isVisible, send, actions, shortcut } = ctx
  const currentScale = Number(settings.get('scale')) || 1

  const template = [
    {
      label: isVisible ? '隐藏桌宠' : '显示桌宠' + (shortcut ? '（' + shortcut + '）' : ''),
      click: () => actions.toggleVisible(),
    },
    { label: '回到屏幕中央', click: () => actions.center() },
    {
      // Manual escape hatch. Everything about the click-through flag is OS state
      // we cannot read back, so there must always be a button that forces a
      // clean window instead of leaving the pet permanently un-draggable.
      label: '修复拖动' + (ctx.repairKey ? '（' + ctx.repairKey + '）' : ''),
      click: () => actions.repair(),
    },
    { type: 'separator' },
    {
      label: '大小',
      submenu: SCALE_CHOICES.map((choice) => ({
        label: choice.label,
        type: 'radio',
        checked: Math.abs(currentScale - choice.value) < 0.01,
        click: () => actions.setScale(choice.value),
      })),
    },
    {
      label: '总是置顶',
      type: 'checkbox',
      checked: Boolean(settings.get('alwaysOnTop')),
      click: (item) => actions.setAlwaysOnTop(item.checked),
    },
    {
      label: '自由走动',
      type: 'checkbox',
      checked: Boolean(settings.get('wander')),
      click: (item) => actions.setWander(item.checked),
    },
    {
      label: '开机自启',
      type: 'checkbox',
      checked: Boolean(settings.get('autoStart')),
      enabled: app.isPackaged,
      click: (item) => actions.setAutoStart(item.checked),
    },
    { type: 'separator' },
    { label: '一起跳舞', click: () => send('dance') },
    { type: 'separator' },
    {
      label: '看见屏幕',
      type: 'checkbox',
      // `screen` is intentionally absent from DEFAULTS: undefined means
      // "never asked", so anything but an explicit true must read as off.
      checked: Boolean(settings.get('screen')),
      click: (item) => actions.setScreen(item.checked),
    },
    { label: '看一眼现在的屏幕', click: () => actions.look() },
    { type: 'separator' },
    { label: '让它动一下', click: () => send('wake') },
    { label: '睡一会儿', click: () => send('sleep') },
    { type: 'separator' },
    { label: '开发者工具', click: () => actions.devtools() },
    { label: '退出', click: () => actions.quit() },
  ]

  return Menu.buildFromTemplate(template)
}

module.exports = { buildMenu }
