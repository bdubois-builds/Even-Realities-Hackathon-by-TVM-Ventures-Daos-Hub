import { Api, ApiError, type Health } from './api'
import { Controller } from './glasses/controller'
import { Display } from './glasses/display'
import { connectHost, type GlassesHost } from './glasses/host'
import { PhoneUi } from './phone/phone'

// OddsUp WebView entry. The same page drives the G2 display (through the Even
// Hub bridge) and renders the phone companion (portfolio, ledger, setup).

const TOKEN_KEY = 'oddsup.session'

async function session(api: Api, host: GlassesHost): Promise<void> {
  const saved = await host.getItem(TOKEN_KEY)
  if (saved) {
    api.setToken(saved)
    try {
      await api.settings()
      return
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) throw err
    }
  }
  // No Google sign-in (blocked in the WebView): an opaque device session,
  // optionally linked to the Even account uid provided by the host app.
  const { token } = await api.session(await host.userUid())
  api.setToken(token)
  await host.setItem(TOKEN_KEY, token)
}

async function main(): Promise<void> {
  const el = document.getElementById('app')!
  const api = new Api()
  const host = await connectHost()
  let health: Health | null = null
  try {
    health = await api.health()
  } catch {
    /* offline: the glasses show an Offline card with tap-to-retry */
  }
  const phone = new PhoneUi(el, api, host, health)
  const display = new Display(host, (p) => phone.mirror(p))
  const ctl = new Controller(host, display, api, {
    onScreen: (s) => phone.onScreen(s),
    onBet: () => {
      phone.toast('Paper bet placed')
      void phone.refresh()
    },
    onLedger: () => void phone.refresh(),
    onVoice: (r) => phone.toast(`Heard: ${r.echo}`),
  })
  phone.attach(ctl)
  try {
    await session(api, host)
  } catch (err) {
    console.warn('[oddsup] session failed', err)
  }
  console.log(`[oddsup] host=${host.kind} demo=${health?.demo ?? 'offline'} stt=${health?.stt ?? '-'} brain=${health?.brain ?? '-'}`)
  await ctl.start()
  await phone.refresh()
  await phone.refreshTelegram()
  console.log('[oddsup] APP_READY')
  ;(window as unknown as { oddsup?: unknown }).oddsup = { ctl, display, api }
}

void main()
