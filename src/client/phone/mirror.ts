import type { Page } from '../glasses/display'

// Draws the exact page sent to the glasses onto a 576×288 canvas so the phone
// shows what the wearer sees. Images are the same Gray4 frames; text uses a
// close approximation of the firmware font.

const GREEN = [60, 250, 68]

export function drawMirror(canvas: HTMLCanvasElement, page: Page, selected = 0): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const W = 576
  const H = 288
  if (canvas.width !== W * 2) {
    canvas.width = W * 2
    canvas.height = H * 2
  }
  ctx.setTransform(2, 0, 0, 2, 0, 0)
  ctx.fillStyle = '#020403'
  ctx.fillRect(0, 0, W, H)
  for (const img of page.images) {
    const lv = img.frame.toLevels()
    const data = ctx.createImageData(img.frame.w, img.frame.h)
    for (let i = 0; i < lv.length; i++) {
      const v = lv[i]! / 15
      data.data[i * 4] = GREEN[0]! * v
      data.data[i * 4 + 1] = GREEN[1]! * v
      data.data[i * 4 + 2] = GREEN[2]! * v
      data.data[i * 4 + 3] = 255
    }
    const tmp = document.createElement('canvas')
    tmp.width = img.frame.w
    tmp.height = img.frame.h
    tmp.getContext('2d')!.putImageData(data, 0, 0)
    ctx.globalCompositeOperation = 'lighter'
    ctx.drawImage(tmp, img.x, img.y)
    ctx.globalCompositeOperation = 'source-over'
  }
  ctx.textBaseline = 'top'
  ctx.font = '500 19px "Inter", "Helvetica Neue", Arial, sans-serif'
  for (const t of page.texts) {
    if (t.border) {
      ctx.strokeStyle = `rgba(${GREEN.join(',')},${(t.borderColor ?? 8) / 15})`
      ctx.lineWidth = t.border
      roundRect(ctx, t.x + 0.5, t.y + 0.5, t.w - 1, t.h - 1, t.radius ?? 0)
      ctx.stroke()
    }
    const content = t.content.trim() ? t.content : ''
    if (!content) continue
    const alpha = [0.25, 0.45, 0.65, 0.85, 1][t.color ?? 4]
    ctx.fillStyle = `rgba(${GREEN.join(',')},${alpha})`
    const pad = (t.padding ?? 0) + (t.border ?? 0)
    content.split('\n').forEach((line, i) => ctx.fillText(line, t.x + pad, t.y + pad + 4 + i * 27, t.w - 2 * pad))
  }
  if (page.list) {
    const l = page.list
    page.list.items.forEach((item, i) => {
      const y = l.y + 4 + i * 40
      if (y + 40 > l.y + l.h) return
      if (i === selected) {
        ctx.strokeStyle = `rgba(${GREEN.join(',')},0.8)`
        ctx.lineWidth = 1
        roundRect(ctx, l.x + 6, y, l.w - 12, 36, 6)
        ctx.stroke()
      }
      ctx.fillStyle = `rgba(${GREEN.join(',')},${i === selected ? 1 : 0.8})`
      ctx.fillText(item, l.x + 18, y + 8)
    })
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}
