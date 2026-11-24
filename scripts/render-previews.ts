// Renders every image scene (and a full 576×288 composite with firmware-font
// text approximated) into docs/previews so the visual design can be reviewed
// without hardware. Usage: npm run preview:png
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Gray4 } from '../src/shared/render/canvas'
import { encodePng, levelsToGreenRgba } from '../src/shared/render/png'
import { ICON_KEYS, drawIcon } from '../src/shared/render/icons'
import { barsScene, blockedScene, curveScene, heroScene, micScene, pnlScene, quoteScene, receiptScene, stakeScene } from '../src/shared/render/scenes'
import { drawText } from '../src/shared/render/font'

const out = join(process.cwd(), 'docs', 'previews')
mkdirSync(out, { recursive: true })
const save = (name: string, g: Gray4) => writeFileSync(join(out, `${name}.png`), encodePng(levelsToGreenRgba(g.toLevels()), g.w, g.h, 4))

const series = [0.62, 0.63, 0.61, 0.6, 0.64, 0.66, 0.65, 0.67, 0.7, 0.69, 0.72, 0.74, 0.71, 0.73, 0.735]
save('hero', heroScene({ p: 0.735, label: 'Bengals', icon: 'football', delta: 0.04 }))
save('hero-100', heroScene({ p: 0.9995, label: 'Timberwolves', icon: 'basketball', delta: -0.02 }))
save('curve', curveScene({ points: series, pulse: 1 }))
save('stake', stakeScene(10, 'Bengals'))
save('quote', quoteScene(0.74, 13.51))
save('receipt', receiptScene(1))
save('blocked', blockedScene('cooldown', 0.4))
save('pnl', pnlScene(4.2, 'Paper P&L'))
save('bars', barsScene([3, -1.2, 5, 0.5]))
save('mic', micScene(0.7))
const icons = new Gray4(ICON_KEYS.length * 48, 48)
ICON_KEYS.forEach((k, i) => drawIcon(icons, k, i * 48 + 4, 4, 40))
save('icons', icons)
const abc = new Gray4(576, 120)
drawText(abc, 'ABCDEFGHIJKLM', 6, 6, { size: 20, weight: 1.8, tracking: 3 })
drawText(abc, 'NOPQRSTUVWXYZ', 6, 36, { size: 20, weight: 1.8, tracking: 3 })
drawText(abc, '0123456789 %$¢.,:-+/!?▲▼→<>', 6, 66, { size: 20, weight: 1.8, tracking: 3 })
drawText(abc, 'BUCKS 47% PAYS $13.51', 6, 96, { size: 14, weight: 1.4, tracking: 3.4 })
save('font', abc)
console.log('previews written to', out)
