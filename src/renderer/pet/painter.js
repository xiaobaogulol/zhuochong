/**
 * Procedural sprite painter — LEGACY, not loaded by index.html.
 *
 * Kept as a no-asset fallback: if the WebM clip pack is unavailable, pointing
 * index.html back at this file (plus <canvas id="pet">) restores the drawing.
 * The live renderer is assets/clips + pet/clips.js.
 *
 * Drawn entirely in code in a 100x100 unit space (origin top-left, y down) and
 * scaled by the caller, so it stays crisp at any DPI with no image assets.
 */
(function () {
  'use strict'

  const C = {
    hairDark: '#262B57',
    hairMid: '#3D4680',
    hairLight: '#5A66A8',
    hairShine: '#7E8CCB',
    skin: '#FFE8DE',
    skinShade: '#EFC1B4',
    eyeWhite: '#FBFBFF',
    irisTop: '#A6C8F8',
    irisMid: '#5C86DE',
    irisBot: '#2C56AC',
    pupil: '#141C38',
    lash: '#2E2A44',
    dress: '#312E44',
    dressDark: '#232032',
    frill: '#FAF8FD',
    frillShade: '#DCD5EA',
    blue: '#6FA8E8',
    blueDeep: '#4C7FD0',
    shoe: '#201D28',
    blush: 'rgba(255,148,164,0.42)',
    mouth: '#C2666F',
  }

  const GROUND_Y = 95

  function ellipse(ctx, x, y, rx, ry, rot) {
    ctx.beginPath()
    ctx.ellipse(x, y, rx, ry, rot || 0, 0, Math.PI * 2)
  }

  function fillEllipse(ctx, x, y, rx, ry, style, rot) {
    ctx.fillStyle = style
    ellipse(ctx, x, y, rx, ry, rot)
    ctx.fill()
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.lineTo(x + w - r, y)
    ctx.quadraticCurveTo(x + w, y, x + w, y + r)
    ctx.lineTo(x + w, y + h - r)
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
    ctx.lineTo(x + r, y + h)
    ctx.quadraticCurveTo(x, y + h, x, y + h - r)
    ctx.lineTo(x, y + r)
    ctx.quadraticCurveTo(x, y, x + r, y)
    ctx.closePath()
  }

  /* ------------------------------- parts --------------------------------- */

  function drawShadow(ctx, p) {
    const lift = Math.min(1, Math.max(0, -(p.bob || 0) / 9))
    ctx.globalAlpha = 0.15 * (1 - lift * 0.75)
    fillEllipse(ctx, 50, GROUND_Y + 1.6, 13 * (1 - lift * 0.4), 2.6 * (1 - lift * 0.35), '#2E2A44')
    ctx.globalAlpha = 1
  }

  function drawBackHair(ctx, p) {
    const sway = (p.sway || 0) * 2.0

    // crown volume behind the head
    ctx.fillStyle = C.hairDark
    ellipse(ctx, 50, 28, 24.5, 24.5)
    ctx.fill()

    // two long curtains framing the body, flaring slightly outward at the ends
    for (const side of [-1, 1]) {
      const s = (v) => 50 + side * v
      ctx.beginPath()
      ctx.moveTo(s(15.5), 20)
      ctx.bezierCurveTo(s(24), 32, s(24.5), 55, s(22.5) + sway, 72)
      ctx.quadraticCurveTo(s(23) + sway, 79, s(17.5) + sway, 79.5)
      ctx.quadraticCurveTo(s(18.5) + sway, 76, s(18.5) + sway * 0.6, 70)
      ctx.bezierCurveTo(s(17.6), 54, s(17), 36, s(13.5), 24)
      ctx.closePath()
      ctx.fillStyle = C.hairDark
      ctx.fill()

      // inner sheen so the curtain reads as hair, not as a slab
      ctx.save()
      ctx.globalAlpha = 0.4
      ctx.strokeStyle = C.hairLight
      ctx.lineWidth = 1.3
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(s(13.5), 30)
      ctx.quadraticCurveTo(s(16), 50, s(15.5) + sway, 68)
      ctx.stroke()
      ctx.restore()
    }

    // crown sheen
    ctx.save()
    ctx.globalAlpha = 0.45
    ctx.fillStyle = C.hairMid
    ellipse(ctx, 50, 19, 20, 9, 0)
    ctx.fill()
    ctx.restore()
  }

  function drawLegs(ctx, p) {
    const l = p.footL || 0
    const r = p.footR || 0
    ctx.fillStyle = '#F5F3FB'
    roundRect(ctx, 41.6, 76 + l * 0.35, 6.6, 12.5, 3)
    ctx.fill()
    roundRect(ctx, 51.8, 76 + r * 0.35, 6.6, 12.5, 3)
    ctx.fill()
    fillEllipse(ctx, 44.9, 90.6 + l * 0.5, 4.4, 2.8, C.shoe)
    fillEllipse(ctx, 55.1, 90.6 + r * 0.5, 4.4, 2.8, C.shoe)
  }

  function drawSkirt(ctx, p) {
    const sway = (p.sway || 0) * 1.1
    ctx.fillStyle = C.dress
    ctx.beginPath()
    ctx.moveTo(43, 56)
    ctx.lineTo(57, 56)
    ctx.quadraticCurveTo(64 + sway, 66, 68 + sway, 77)
    ctx.quadraticCurveTo(50, 80.5, 32 + sway, 77)
    ctx.quadraticCurveTo(36 + sway, 66, 43, 56)
    ctx.closePath()
    ctx.fill()

    // white hem frill
    ctx.fillStyle = C.frill
    ctx.beginPath()
    ctx.moveTo(32.6 + sway, 76.2)
    ctx.quadraticCurveTo(50, 79.4, 67.4 + sway, 76.2)
    ctx.quadraticCurveTo(50, 82.2, 32.6 + sway, 76.2)
    ctx.closePath()
    ctx.fill()

    // side shadow keeps the skirt from merging with the hair
    ctx.save()
    ctx.globalAlpha = 0.5
    ctx.fillStyle = C.dressDark
    ctx.beginPath()
    ctx.moveTo(57, 56)
    ctx.quadraticCurveTo(64 + sway, 66, 68 + sway, 77)
    ctx.quadraticCurveTo(58, 78.6, 52, 78)
    ctx.quadraticCurveTo(55, 66, 54, 58)
    ctx.closePath()
    ctx.fill()
    ctx.restore()
  }

  function drawBodice(ctx) {
    ctx.fillStyle = C.dress
    ctx.beginPath()
    ctx.moveTo(41.8, 44.2)
    ctx.quadraticCurveTo(50, 41.8, 58.2, 44.2)
    ctx.lineTo(59.4, 58)
    ctx.quadraticCurveTo(50, 61, 40.6, 58)
    ctx.closePath()
    ctx.fill()
  }

  function drawApron(ctx) {
    // shoulder straps
    ctx.fillStyle = C.frill
    for (const side of [-1, 1]) {
      ctx.save()
      ctx.translate(50 + side * 4.6, 47.6)
      ctx.rotate(side * -0.09)
      roundRect(ctx, -1.3, -4.4, 2.6, 8.4, 1.3)
      ctx.fill()
      ctx.restore()
    }

    ctx.fillStyle = C.frill
    ctx.beginPath()
    ctx.moveTo(44.6, 51.4)
    ctx.quadraticCurveTo(50, 49.6, 55.4, 51.4)
    ctx.quadraticCurveTo(57.8, 64, 55.8, 74.8)
    ctx.quadraticCurveTo(50, 77, 44.2, 74.8)
    ctx.quadraticCurveTo(42.2, 64, 44.6, 51.4)
    ctx.closePath()
    ctx.fill()

    // waistband
    ctx.fillStyle = C.frillShade
    ctx.beginPath()
    ctx.moveTo(44.4, 53.4)
    ctx.quadraticCurveTo(50, 51.8, 55.6, 53.4)
    ctx.lineTo(55.4, 55.6)
    ctx.quadraticCurveTo(50, 54, 44.6, 55.6)
    ctx.closePath()
    ctx.fill()
  }

  function drawArms(ctx, p) {
    const swing = (p.armSwing || 0) * 0.5
    for (const side of [-1, 1]) {
      ctx.save()
      ctx.translate(50 + side * 15.2, 48.5)
      ctx.rotate(side * (0.26 + swing * side * 0.55))
      // sleeve
      ctx.fillStyle = C.dress
      roundRect(ctx, -2.6, -1.2, 5.2, 7.4, 2.6)
      ctx.fill()
      // white cuff
      ctx.fillStyle = C.frill
      roundRect(ctx, -2.75, 5.4, 5.5, 2.2, 1.1)
      ctx.fill()
      // hand
      fillEllipse(ctx, 0, 9.6, 2.5, 2.7, C.skin)
      ctx.restore()
    }
  }

  function drawNeck(ctx) {
    ctx.fillStyle = C.skinShade
    ctx.fillRect(46.8, 41.5, 6.4, 6.5)
  }

  function drawCollar(ctx) {
    ctx.fillStyle = C.frill
    ctx.beginPath()
    ctx.moveTo(41.6, 47.4)
    ctx.quadraticCurveTo(50, 52.2, 58.4, 47.4)
    ctx.quadraticCurveTo(50, 54.2, 41.6, 47.4)
    ctx.closePath()
    ctx.fill()

    // blue ribbon
    ctx.fillStyle = C.blue
    ctx.beginPath()
    ctx.moveTo(50, 49.6)
    ctx.quadraticCurveTo(45.8, 46.8, 45.6, 49.8)
    ctx.quadraticCurveTo(45.8, 52.8, 50, 50.8)
    ctx.quadraticCurveTo(54.2, 52.8, 54.4, 49.8)
    ctx.quadraticCurveTo(54.2, 46.8, 50, 49.6)
    ctx.closePath()
    ctx.fill()
    fillEllipse(ctx, 50, 49.9, 1.3, 1.3, C.blueDeep)
  }

  function drawFaceBase(ctx) {
    const g = ctx.createLinearGradient(0, 15, 0, 46)
    g.addColorStop(0, '#FFF2EA')
    g.addColorStop(1, C.skin)
    fillEllipse(ctx, 50, 30, 16.2, 15.4, g)
  }

  function drawBangs(ctx, p) {
    const tilt = (p.earTwist || 0) * 0.5
    ctx.save()
    ctx.translate(50, 26)
    ctx.rotate(tilt * 0.035)
    ctx.translate(-50, -26)

    ctx.fillStyle = C.hairMid
    ctx.beginPath()
    ctx.moveTo(33.8, 24)
    ctx.bezierCurveTo(34.4, 13.6, 43.5, 10.4, 50, 12.4)
    ctx.bezierCurveTo(56.5, 10.4, 65.6, 13.6, 66.2, 24)
    ctx.bezierCurveTo(64, 28.4, 60.6, 30.4, 57.2, 26.6)
    ctx.bezierCurveTo(54.8, 31.4, 51.6, 32, 50, 27.6)
    ctx.bezierCurveTo(48.4, 32, 45.2, 31.4, 42.8, 26.6)
    ctx.bezierCurveTo(39.4, 30.4, 36, 28.4, 33.8, 24)
    ctx.closePath()
    ctx.fill()

    // fringe shine
    ctx.save()
    ctx.globalAlpha = 0.4
    ctx.strokeStyle = C.hairShine
    ctx.lineWidth = 1.05
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(40.5, 17.6)
    ctx.quadraticCurveTo(45.5, 14.2, 50.5, 16.4)
    ctx.stroke()
    ctx.restore()

    // short side strands in front of the cheeks
    for (const side of [-1, 1]) {
      ctx.fillStyle = C.hairMid
      ctx.beginPath()
      ctx.moveTo(50 + side * 14.2, 20)
      ctx.bezierCurveTo(50 + side * 19.4, 26, 50 + side * 19.8, 34, 50 + side * 18.4, 40)
      ctx.quadraticCurveTo(50 + side * 16.2, 41.4, 50 + side * 15.4, 38.4)
      ctx.bezierCurveTo(50 + side * 15.6, 32, 50 + side * 13.6, 25, 50 + side * 12.4, 21)
      ctx.closePath()
      ctx.fill()
    }

    ctx.restore()
  }

  function drawHeaddress(ctx) {
    ctx.fillStyle = C.frill
    ctx.beginPath()
    ctx.moveTo(35.6, 15.6)
    ctx.quadraticCurveTo(50, 9.8, 64.4, 15.6)
    ctx.quadraticCurveTo(65, 18.2, 64, 19.2)
    ctx.quadraticCurveTo(50, 13.6, 36, 19.2)
    ctx.quadraticCurveTo(35, 18.2, 35.6, 15.6)
    ctx.closePath()
    ctx.fill()

    for (let i = 0; i <= 8; i++) {
      const t = i / 8
      const x = 36 + t * 28
      const y = 15.4 - Math.sin(t * Math.PI) * 2.2
      fillEllipse(ctx, x, y, 1.95, 1.95, C.frill)
      ctx.strokeStyle = C.frillShade
      ctx.lineWidth = 0.45
      ellipse(ctx, x, y, 1.95, 1.95)
      ctx.stroke()
    }
  }

  function drawAhoge(ctx, p) {
    const sway = Math.sin((p.t || 0) * 2.4) * 0.6
    ctx.strokeStyle = C.hairMid
    ctx.lineWidth = 1.9
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(48.5, 11)
    ctx.bezierCurveTo(51.5 + sway, 4.6, 58.5 + sway, 3.6, 56.5 + sway, 7.8)
    ctx.stroke()
  }

  function drawEye(ctx, cx, cy, p, side) {
    const blink = Math.max(p.blink || 0, p.forceBlink || 0)
    const open = 1 - blink * 0.95
    const ry = 5.5 * open
    const lx = (p.lookX || 0) * 1.35
    const ly = (p.lookY || 0) * 0.95

    fillEllipse(ctx, cx, cy, 4.9, Math.max(0.5, ry), C.eyeWhite)

    if (ry > 1.3) {
      const g = ctx.createLinearGradient(0, cy - ry, 0, cy + ry)
      g.addColorStop(0, C.irisTop)
      g.addColorStop(0.55, C.irisMid)
      g.addColorStop(1, C.irisBot)
      fillEllipse(ctx, cx + lx * 0.5, cy + ly * 0.45, 4.1, ry * 0.94, g)
      fillEllipse(ctx, cx + lx * 0.55, cy + ly * 0.5, 1.8, ry * 0.46, C.pupil)
      ctx.fillStyle = '#FFFFFF'
      ellipse(ctx, cx - 1.5 + lx * 0.3, cy - 2.2 + ly * 0.25, 1.6, 1.6)
      ctx.fill()
      ctx.fillStyle = 'rgba(255,255,255,0.7)'
      ellipse(ctx, cx + 1.6 + lx * 0.25, cy + 2.0, 0.72, 0.72)
      ctx.fill()
    }

    ctx.strokeStyle = C.lash
    ctx.lineWidth = 1.5
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.ellipse(cx, cy + 0.4, 4.95, Math.max(0.6, ry), 0, Math.PI * 1.04, Math.PI * 1.96)
    ctx.stroke()

    ctx.beginPath()
    ctx.moveTo(cx + side * 4.8, cy - 2.4)
    ctx.quadraticCurveTo(cx + side * 6.1, cy - 3.5, cx + side * 6.3, cy - 4.5)
    ctx.stroke()
  }

  function drawFace(ctx, p) {
    drawEye(ctx, 41.9, 32.2, p, -1)
    drawEye(ctx, 58.1, 32.2, p, 1)

    ctx.strokeStyle = 'rgba(60,52,84,0.5)'
    ctx.lineWidth = 0.85
    ctx.lineCap = 'round'
    for (const side of [-1, 1]) {
      ctx.beginPath()
      ctx.moveTo(50 + side * 9.2, 25.6)
      ctx.quadraticCurveTo(50 + side * 6.2, 23.9, 50 + side * 3.6, 25.4)
      ctx.stroke()
    }

    ctx.fillStyle = C.blush
    fillEllipse(ctx, 35.4, 38.6, 3.3, 2.0, C.blush)
    fillEllipse(ctx, 64.6, 38.6, 3.3, 2.0, C.blush)

    const open = p.mouthOpen || 0
    if (open > 0.2) {
      fillEllipse(ctx, 50, 39.6, 1.6, 0.75 + open * 1.8, C.mouth)
    } else {
      ctx.strokeStyle = C.mouth
      ctx.lineWidth = 0.9
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.arc(50, 38, 1.6, Math.PI * 0.22, Math.PI * 0.78)
      ctx.stroke()
    }
  }

  /* ---------------------------- overlays --------------------------------- */

  function drawZzz(ctx, p) {
    const a = p.zAlpha || 0
    if (a < 0.02) return
    const t = p.t || 0
    ctx.font = '600 7px "Microsoft YaHei", "Segoe UI", system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (let i = 0; i < 3; i++) {
      const phase = (t * 0.5 + i * 0.33) % 1
      ctx.globalAlpha = a * (1 - phase) * 0.85
      ctx.fillStyle = '#5C6C96'
      ctx.fillText('z', 70 + i * 2.6, 22 - i * 4.6 - phase * 6)
    }
    ctx.globalAlpha = 1
  }

  function heartPath(ctx, x, y, s) {
    ctx.beginPath()
    ctx.moveTo(x, y + s * 0.35)
    ctx.bezierCurveTo(x, y, x - s, y - s * 0.1, x - s * 0.5, y - s * 0.5)
    ctx.bezierCurveTo(x - s * 0.2, y - s * 0.75, x, y - s * 0.5, x, y - s * 0.35)
    ctx.bezierCurveTo(x, y - s * 0.5, x + s * 0.2, y - s * 0.75, x + s * 0.5, y - s * 0.5)
    ctx.bezierCurveTo(x + s, y - s * 0.1, x, y, x, y + s * 0.35)
    ctx.closePath()
  }

  function drawHearts(ctx, p) {
    const a = p.heartAlpha || 0
    if (a < 0.02) return
    const t = p.t || 0
    for (let i = 0; i < 2; i++) {
      const phase = (t * 1.1 + i * 0.5) % 1
      ctx.globalAlpha = a * (1 - phase)
      ctx.fillStyle = 'rgba(255,112,140,0.9)'
      heartPath(ctx, 72 + i * 6.5, 30 - phase * 13, 3.8)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }

  function drawBubble(ctx, p) {
    const a = p.bubbleAlpha || 0
    if (a < 0.03 || !p.bubbleText) return
    const text = p.bubbleText
    const t = p.t || 0

    ctx.save()
    ctx.globalAlpha = a
    ctx.font = '600 6.4px "Microsoft YaHei", "Segoe UI", system-ui, sans-serif'
    const w = Math.max(17, ctx.measureText(text).width + 7)
    const h = 11.5
    const bx = 50 - w / 2 + Math.sin(t * 1.2) * 0.5
    const by = 1.5 - (1 - a) * 3

    ctx.fillStyle = 'rgba(252,252,255,0.96)'
    ctx.strokeStyle = 'rgba(150,158,186,0.9)'
    ctx.lineWidth = 0.85
    roundRect(ctx, bx, by, w, h, 4.2)
    ctx.fill()
    ctx.stroke()

    ctx.beginPath()
    ctx.moveTo(46, by + h - 0.6)
    ctx.lineTo(43.6, by + h + 3)
    ctx.lineTo(49.4, by + h - 0.6)
    ctx.closePath()
    ctx.fillStyle = 'rgba(252,252,255,0.96)'
    ctx.fill()

    ctx.fillStyle = '#4A4A63'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, bx + w / 2, by + h / 2 + 0.3)

    ctx.restore()
  }

  /* ------------------------------- draw ---------------------------------- */

  function draw(ctx, S, p) {
    const u = S / 100
    ctx.save()
    ctx.scale(u, u)

    drawShadow(ctx, p)

    ctx.save()
    ctx.translate(50, GROUND_Y)
    ctx.scale(p.sx || 1, p.sy || 1)
    ctx.translate(-50, -GROUND_Y)
    ctx.translate(0, p.bob || 0)

    drawBackHair(ctx, p)
    drawLegs(ctx, p)
    drawSkirt(ctx, p)
    drawApron(ctx)
    drawBodice(ctx)
    drawNeck(ctx)
    drawArms(ctx, p)
    drawCollar(ctx)
    drawFaceBase(ctx)
    drawBangs(ctx, p)
    drawHeaddress(ctx)
    drawFace(ctx, p)
    drawAhoge(ctx, p)

    ctx.restore()

    drawHearts(ctx, p)
    drawZzz(ctx, p)
    drawBubble(ctx, p)

    ctx.restore()
  }

  window.PetPainter = { draw }
})()
