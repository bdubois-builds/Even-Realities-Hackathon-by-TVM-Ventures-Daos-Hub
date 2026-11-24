import {
  AudioInputSource,
  CreateStartUpPageContainer,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ListContainerProperty,
  ListItemContainerProperty,
  MenuContainerProperty,
  MenuItemProperty,
  OsEventTypeList,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  waitForEvenAppBridge,
  type EvenAppBridge,
  type EvenHubEvent,
} from '@evenrealities/even_hub_sdk'

// GlassesHost hides the Even Hub SDK behind a tiny interface so the app logic
// can also run in a plain browser (keyboard input, phone mirror only) and in
// unit tests (fake host).

export interface TextSpec {
  id: number
  name: string
  x: number
  y: number
  w: number
  h: number
  z: number
  content: string
  /** Brightness 0..4 (firmware default 4). */
  color?: number
  border?: number
  borderColor?: number
  radius?: number
  padding?: number
  capture?: boolean
}

export interface ImageSpec {
  id: number
  name: string
  x: number
  y: number
  w: number
  h: number
  z: number
}

export interface ListSpec {
  id: number
  name: string
  x: number
  y: number
  w: number
  h: number
  z: number
  items: string[]
}

export interface MenuItem {
  id: number
  name: string
}

export interface PageSpec {
  texts: TextSpec[]
  images: ImageSpec[]
  list?: ListSpec
  menu: MenuItem[]
}

export interface GlassesHost {
  readonly kind: 'even' | 'browser'
  create(p: PageSpec): Promise<boolean>
  rebuild(p: PageSpec): Promise<boolean>
  setText(id: number, name: string, content: string, color?: number): Promise<boolean>
  setImage(id: number, name: string, png: Uint8Array): Promise<boolean>
  audio(on: boolean): Promise<boolean>
  exit(confirm: boolean): Promise<boolean>
  onEvent(fn: (e: EvenHubEvent) => void): () => void
  getItem(key: string): Promise<string | null>
  setItem(key: string, value: string): Promise<void>
  userUid(): Promise<string | null>
}

function toSdk(p: PageSpec) {
  const textObject = p.texts.map(
    (t) =>
      new TextContainerProperty({
        xPosition: t.x,
        yPosition: t.y,
        width: t.w,
        height: t.h,
        containerID: t.id,
        containerName: t.name,
        zOrderIndex: t.z,
        content: t.content || ' ',
        isEventCapture: t.capture ? 1 : 0,
        borderWidth: t.border ?? 0,
        borderColor: t.borderColor ?? 0,
        borderRadius: t.radius ?? 0,
        paddingLength: t.padding ?? 0,
        ...(t.color != null ? { textColor: t.color } : {}),
      }),
  )
  const imageObject = p.images.map(
    (i) => new ImageContainerProperty({ xPosition: i.x, yPosition: i.y, width: i.w, height: i.h, containerID: i.id, containerName: i.name, zOrderIndex: i.z }),
  )
  const listObject = p.list
    ? [
        new ListContainerProperty({
          xPosition: p.list.x,
          yPosition: p.list.y,
          width: p.list.w,
          height: p.list.h,
          containerID: p.list.id,
          containerName: p.list.name,
          zOrderIndex: p.list.z,
          isEventCapture: 1,
          borderWidth: 0,
          paddingLength: 4,
          itemContainer: new ListItemContainerProperty({ itemCount: p.list.items.length, itemWidth: 0, isItemSelectBorderEn: 1, itemName: p.list.items }),
        }),
      ]
    : undefined
  const menuObject = new MenuContainerProperty({ menuItems: p.menu.map((m) => new MenuItemProperty({ itemID: m.id, itemName: m.name })) })
  return {
    containerTotalNum: textObject.length + imageObject.length + (listObject?.length ?? 0),
    textObject,
    imageObject,
    ...(listObject ? { listObject } : {}),
    menuObject,
  }
}

export class EvenHost implements GlassesHost {
  readonly kind = 'even' as const
  constructor(private b: EvenAppBridge) {}

  async create(p: PageSpec): Promise<boolean> {
    const r = await this.b.createStartUpPageContainer(new CreateStartUpPageContainer(toSdk(p)))
    return r === StartUpPageCreateResult.success
  }
  rebuild(p: PageSpec): Promise<boolean> {
    return this.b.rebuildPageContainer(new RebuildPageContainer(toSdk(p)))
  }
  setText(id: number, name: string, content: string, color?: number): Promise<boolean> {
    return this.b.textContainerUpgrade(new TextContainerUpgrade({ containerID: id, containerName: name, content: content || ' ', ...(color != null ? { textColor: color } : {}) }))
  }
  async setImage(id: number, name: string, png: Uint8Array): Promise<boolean> {
    const r = await this.b.updateImageRawData(new ImageRawDataUpdate({ containerID: id, containerName: name, imageData: png }))
    return String(r) === 'success'
  }
  audio(on: boolean): Promise<boolean> {
    return this.b.audioControl(on, AudioInputSource.Glasses)
  }
  exit(confirm: boolean): Promise<boolean> {
    return this.b.shutDownPageContainer(confirm ? 1 : 0)
  }
  onEvent(fn: (e: EvenHubEvent) => void): () => void {
    return this.b.onEvenHubEvent(fn)
  }
  // The Even App keeps storage across launches; the WebView's localStorage is a fallback so a
  // session survives a reload even where bridge storage is unavailable.
  async getItem(key: string): Promise<string | null> {
    const v = await this.b.getLocalStorage(key).catch(() => null)
    if (v) return v
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  }
  async setItem(key: string, value: string): Promise<void> {
    try {
      localStorage.setItem(key, value)
    } catch {
      /* unavailable */
    }
    await this.b.setLocalStorage(key, value).catch(() => false)
  }
  async userUid(): Promise<string | null> {
    try {
      const u = await this.b.getUserInfo()
      return u?.uid ? String(u.uid) : null
    } catch {
      return null
    }
  }
}

/**
 * Browser fallback: keyboard drives the same event vocabulary.
 *   ↓ / j  swipe down     ↑ / k  swipe up      Enter  tap
 *   Esc / Backspace  double tap     hold Space  long press (push-to-talk)
 * On list pages (Menu, Topics) ↑/↓ move the selection and Enter selects it, as the firmware list does.
 * Hiding the tab counts as FOREGROUND_EXIT (the glasses app going away), showing it as FOREGROUND_ENTER.
 */
export class BrowserHost implements GlassesHost {
  readonly kind = 'browser' as const
  private listeners = new Set<(e: EvenHubEvent) => void>()
  private listMode = false
  private listKey = ''
  private listCount = 0
  /** Selected row of the list on screen (the firmware keeps this on real glasses). */
  listIndex = 0
  /** The phone mirror redraws its highlight when the selection moves. */
  onListMove: ((index: number) => void) | null = null

  constructor() {
    let spaceDown = false
    window.addEventListener('keydown', (ev) => {
      const t = ev.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      const k = ev.key
      if (k === ' ') {
        ev.preventDefault()
        if (!spaceDown) {
          spaceDown = true
          this.emitSys(OsEventTypeList.LONG_PRESS_EVENT)
        }
        return
      }
      if (k === 'ArrowDown' || k === 'j') this.emitScroll(OsEventTypeList.SCROLL_BOTTOM_EVENT)
      else if (k === 'ArrowUp' || k === 'k') this.emitScroll(OsEventTypeList.SCROLL_TOP_EVENT)
      else if (k === 'Enter') this.emitSys(OsEventTypeList.CLICK_EVENT)
      else if (k === 'Escape' || k === 'Backspace') this.emitSys(OsEventTypeList.DOUBLE_CLICK_EVENT)
      else return
      ev.preventDefault()
    })
    // A hidden tab is the browser's version of "the app left the glasses": draws pause, alerts move to Telegram.
    document.addEventListener('visibilitychange', () => this.emitSys(document.hidden ? OsEventTypeList.FOREGROUND_EXIT_EVENT : OsEventTypeList.FOREGROUND_ENTER_EVENT))
    window.addEventListener('keyup', (ev) => {
      if (ev.key === ' ' && spaceDown) {
        spaceDown = false
        this.emitSys(OsEventTypeList.LONG_PRESS_RELEASE_EVENT)
      }
    })
  }

  /** Used by the phone mirror's on-screen buttons. */
  emit(e: EvenHubEvent): void {
    for (const fn of this.listeners) fn(e)
  }
  emitSys(t: OsEventTypeList): void {
    // On a list page a tap selects the highlighted row.
    if (t === OsEventTypeList.CLICK_EVENT && this.listMode) return this.emitListSelect(this.listIndex, '')
    this.emit({ sysEvent: t === OsEventTypeList.CLICK_EVENT ? { eventSource: 1 } : { eventType: t, eventSource: 1 } } as EvenHubEvent)
  }
  emitScroll(t: OsEventTypeList): void {
    if (this.listMode) {
      const next = Math.max(0, Math.min(this.listCount - 1, this.listIndex + (t === OsEventTypeList.SCROLL_BOTTOM_EVENT ? 1 : -1)))
      if (next !== this.listIndex) {
        this.listIndex = next
        this.onListMove?.(next)
      }
      return
    }
    this.emit({ textEvent: { eventType: t } } as EvenHubEvent)
  }
  emitListSelect(index: number, name: string): void {
    this.emit({ listEvent: { currentSelectItemIndex: index || undefined, currentSelectItemName: name } } as EvenHubEvent)
  }
  emitMenu(id: number): void {
    this.emit({ menuItemClickEvent: { itemID: id } } as EvenHubEvent)
  }
  isListMode(): boolean {
    return this.listMode
  }

  async create(p: PageSpec): Promise<boolean> {
    return this.rebuild(p)
  }
  async rebuild(p: PageSpec): Promise<boolean> {
    this.listMode = Boolean(p.list)
    // Same list redrawn (a topic toggled): keep the selection. A different list starts at the top.
    const key = p.list ? `${p.list.name}|${p.list.items.length}` : ''
    if (key !== this.listKey) this.listIndex = 0
    this.listKey = key
    this.listCount = p.list?.items.length ?? 0
    return true
  }
  async setText(): Promise<boolean> {
    return true
  }
  async setImage(): Promise<boolean> {
    return true
  }
  async audio(): Promise<boolean> {
    return true
  }
  async exit(): Promise<boolean> {
    console.log('[oddsup] exit requested (system exit dialog on glasses)')
    return true
  }
  onEvent(fn: (e: EvenHubEvent) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  async getItem(key: string): Promise<string | null> {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  }
  async setItem(key: string, value: string): Promise<void> {
    try {
      localStorage.setItem(key, value)
    } catch {
      /* storage unavailable (private mode): session-only */
    }
  }
  async userUid(): Promise<string | null> {
    return null
  }
}

async function nativeShell(w: { flutter_inappwebview?: unknown }, waitMs: number): Promise<boolean> {
  for (let t = 0; t < waitMs && !w.flutter_inappwebview; t += 50) await new Promise((r) => setTimeout(r, 50))
  return Boolean(w.flutter_inappwebview)
}

/** Use the Even bridge when running inside the Even App / simulator, else the browser host. */
export async function connectHost(timeoutMs = 3000): Promise<GlassesHost> {
  const w = window as unknown as { flutter_inappwebview?: unknown }
  const force = new URLSearchParams(location.search).get('host')
  if (force === 'browser') return new BrowserHost()
  // The Even App and evenhub-simulator inject `flutter_inappwebview`; a plain browser never has it,
  // even though the SDK hands out a bridge object there too.
  if (force !== 'even' && !(await nativeShell(w, 600))) return new BrowserHost()
  const bridge = await Promise.race([
    waitForEvenAppBridge().then((b) => b as EvenAppBridge | null),
    new Promise<null>((r) => setTimeout(() => r(null), w.flutter_inappwebview ? timeoutMs * 3 : timeoutMs)),
  ])
  return bridge ? new EvenHost(bridge) : new BrowserHost()
}
