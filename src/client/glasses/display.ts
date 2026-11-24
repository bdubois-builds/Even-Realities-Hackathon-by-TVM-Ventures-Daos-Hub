import type { Gray4 } from '../../shared/render/canvas'
import { encodePng } from '../../shared/render/png'
import type { GlassesHost, ImageSpec, ListSpec, MenuItem, PageSpec, TextSpec } from './host'

// Display owns every draw on the glasses:
//   • all bridge calls are serialized and time-boxed (BLE hops can hang);
//   • a layout change → one rebuild; same layout → flicker-free text upgrades
//     and only the image frames whose content actually changed;
//   • image sends are latest-wins (a stale frame is never sent);
//   • FOREGROUND_EXIT pauses all draws; FOREGROUND_ENTER redraws once.

export interface ImageFrame extends ImageSpec {
  frame: Gray4
  /** Content key: same key → no resend. */
  key: string
}

export interface Page {
  /** Layout id: pages with the same layout and container set update incrementally. */
  layout: string
  texts: TextSpec[]
  images: ImageFrame[]
  list?: ListSpec
  menu: MenuItem[]
}

export type MirrorFn = (p: Page) => void

const TIMEOUT_MS = 5000
const IMAGE_TIMEOUT_MS = 8000

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        console.warn(`[oddsup] bridge timeout: ${label}`)
        resolve(undefined)
      }, ms)
    }),
  ])
}

function structureKey(p: Page): string {
  return [
    p.layout,
    p.texts.map((t) => `${t.id}:${t.name}:${t.x},${t.y},${t.w},${t.h}:${t.border ?? 0}:${t.capture ? 1 : 0}`).join('|'),
    p.images.map((i) => `${i.id}:${i.name}:${i.x},${i.y},${i.w},${i.h}`).join('|'),
    p.list ? `${p.list.id}:${p.list.items.join('¦')}` : '',
    p.menu.map((m) => m.id).join(','),
  ].join('#')
}

export class Display {
  private created = false
  private paused = false
  private structure: string | null = null
  private sentTexts = new Map<number, { content: string; color: number | undefined }>()
  private sentImages = new Map<number, string>()
  private lastImageId = -1
  private desired: Page | null = null
  private running = false
  private dirty = false
  private chain: Promise<unknown> = Promise.resolve()
  /** Count of host calls (tests / diagnostics). */
  readonly stats = { creates: 0, rebuilds: 0, texts: 0, images: 0, skippedWhilePaused: 0 }

  constructor(
    private host: GlassesHost,
    private mirror?: MirrorFn,
  ) {}

  get isPaused(): boolean {
    return this.paused
  }

  current(): Page | null {
    return this.desired
  }

  /** Request a page. Returns when the glasses are in sync (or paused). */
  show(p: Page): Promise<void> {
    this.desired = p
    this.mirror?.(p)
    if (this.paused) {
      this.stats.skippedWhilePaused++
      return Promise.resolve()
    }
    this.dirty = true
    return this.pump()
  }

  /** FOREGROUND_EXIT: stop drawing immediately. */
  pause(): void {
    this.paused = true
  }

  /** FOREGROUND_ENTER: redraw the latest desired page once (forced rebuild). */
  resume(p?: Page): Promise<void> {
    this.paused = false
    if (p) this.desired = p
    this.structure = null
    this.sentImages.clear()
    this.sentTexts.clear()
    if (!this.desired) return Promise.resolve()
    this.mirror?.(this.desired)
    this.dirty = true
    return this.pump()
  }

  /** Serialize an arbitrary bridge call behind pending draws (audio, exit…). */
  call<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    const run = this.chain.then(() => withTimeout(fn(), TIMEOUT_MS, label))
    this.chain = run.catch(() => undefined)
    return run
  }

  private pump(): Promise<void> {
    if (this.running) return this.chain.then(() => undefined)
    this.running = true
    const run = this.chain.then(async () => {
      try {
        while (this.dirty && !this.paused && this.desired) {
          this.dirty = false
          await this.sync(this.desired)
        }
      } finally {
        this.running = false
      }
    })
    this.chain = run.catch((err) => console.warn('[oddsup] display error', err))
    return run.catch(() => undefined)
  }

  private spec(p: Page): PageSpec {
    return { texts: p.texts, images: p.images.map(({ frame: _f, key: _k, ...rest }) => rest), list: p.list, menu: p.menu }
  }

  private async sync(p: Page): Promise<void> {
    const sk = structureKey(p)
    if (!this.created || sk !== this.structure) {
      const ok = !this.created
        ? await withTimeout(this.host.create(this.spec(p)), TIMEOUT_MS, 'create')
        : await withTimeout(this.host.rebuild(this.spec(p)), TIMEOUT_MS, 'rebuild')
      if (!this.created) this.stats.creates++
      else this.stats.rebuilds++
      if (ok === false) {
        // The glasses still show the previous page. Record nothing as sent, so the next show()
        // tries again instead of drawing new images under old texts.
        console.warn('[oddsup] page create/rebuild rejected')
        this.structure = null
        return
      }
      this.created = true
      this.structure = sk
      this.sentTexts = new Map(p.texts.map((t) => [t.id, { content: t.content, color: t.color }]))
      this.sentImages.clear()
    } else {
      for (const t of p.texts) {
        const prev = this.sentTexts.get(t.id)
        if (prev && prev.content === t.content && prev.color === t.color) continue
        await withTimeout(this.host.setText(t.id, t.name, t.content, t.color), TIMEOUT_MS, `text ${t.name}`)
        this.stats.texts++
        this.sentTexts.set(t.id, { content: t.content, color: t.color })
        if (this.paused) return
      }
    }
    // Images last (slowest). Re-read the desired page between frames: latest wins. Start after the
    // image sent last time, so a hero that changes every tick cannot starve the curve next to it.
    const start = Math.max(0, p.images.findIndex((i) => i.id === this.lastImageId) + 1)
    const order = [...p.images.slice(start), ...p.images.slice(0, start)]
    for (const img of order) {
      if (this.paused || this.desired !== p) {
        if (this.desired && structureKey(this.desired) === sk && this.desired !== p) this.dirty = true
        return
      }
      if (this.sentImages.get(img.id) === img.key) continue
      const png = encodePng(img.frame.toGray8(), img.frame.w, img.frame.h, 1)
      const ok = await withTimeout(this.host.setImage(img.id, img.name, png), IMAGE_TIMEOUT_MS, `image ${img.name}`)
      this.stats.images++
      this.lastImageId = img.id
      // A frame the glasses refused is not "sent": it is retried on the next draw.
      if (ok !== false) this.sentImages.set(img.id, img.key)
    }
  }
}
