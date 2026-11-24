import { Api, type Health } from './api'
import { Controller } from './glasses/controller'
import { Display } from './glasses/display'
import { connectHost, type GlassesHost } from './glasses/host'
import { PhoneUi } from './phone/phone'

// OddsUp WebView entry. The same page drives the G2 display (through the Even
// Hub bridge) and renders the phone companion (portfolio, ledger, setup).

const TOKEN_KEY = 'oddsup.session'

async function session(api: Api, host: GlassesHost): Promise<void> {
  // No Google sign-in (blocked in the WebView) and no account id: an opaque device session.
  // Whenever one is issued (first launch, or the backend no longer knows the old one), store it.
  api.onToken = (t) => void host.setItem(TOKEN_KEY, t)
  const saved = await host.getItem(TOKEN_KEY)
  if (saved) api.setToken(saved)
  // Validates the stored session; a 401 makes the client fetch a new one and repeat the call.
  await api.settings()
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
  // Paper P/L moves with the market: keep the phone's numbers current while it is being looked at.
  // (Not while the wearer is typing in one of its fields: a refresh redraws them.)
  setInterval(() => !document.hidden && !(document.activeElement instanceof HTMLInputElement) && void phone.refresh(), 20_000)
  console.log('[oddsup] APP_READY')
  ;(window as unknown as { oddsup?: unknown }).oddsup = { ctl, display, api }
}

void main()
