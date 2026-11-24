import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici'

// Corporate / sandboxed networks: honour HTTPS_PROXY for Node's global fetch.
// (WebSocket clients get their own agent in polymarket/ws.ts.)
export function installProxyFromEnv(): void {
  if (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY) {
    setGlobalDispatcher(new EnvHttpProxyAgent())
  }
}
