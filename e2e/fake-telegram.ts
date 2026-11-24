import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

// A tiny stand-in for https://api.telegram.org used by tests and the E2E demo:
// the real OddsUp bot client talks to it over HTTP (getMe, getUpdates long
// polling, sendMessage, sendPhoto multipart, answerCallbackQuery), so the whole
// Telegram path is exercised without a real bot token.

export interface SentMessage {
  method: string
  chatId: string
  text: string
  replyMarkup: unknown
  photoBytes?: Uint8Array
}

export interface FakeTelegram {
  base: string
  token: string
  sent: SentMessage[]
  pushUpdate(u: Record<string, unknown>): void
  privateMessage(fromId: number, text: string, username?: string): void
  groupMessage(chatId: number, title: string, fromId: number, text: string, username?: string): void
  /** A tap on an inline button; pass `group` when the button sits under a message in a group. */
  callback(fromId: number, data: string, opts?: { username?: string; group?: { id: number; title: string } }): void
  waitFor(pred: (m: SentMessage) => boolean, timeoutMs?: number): Promise<SentMessage>
  stop(): Promise<void>
}

async function body(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  return Buffer.concat(chunks)
}

export async function startFakeTelegram(opts: { token?: string; username?: string; saveDir?: string } = {}): Promise<FakeTelegram> {
  const token = opts.token ?? '123456:TEST_fake_token_for_oddsup_e2e'
  const updates: Array<Record<string, unknown>> = []
  let nextId = 1
  let waiters: Array<() => void> = []
  const sent: SentMessage[] = []
  let photoN = 0
  if (opts.saveDir) mkdirSync(opts.saveDir, { recursive: true })

  const server = createServer(async (req, res) => {
    const m = (req.url ?? '').match(/^\/bot([^/]+)\/(\w+)/)
    const reply = (result: unknown, ok = true, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(ok ? { ok: true, result } : { ok: false, description: result }))
    }
    if (!m || m[1] !== token) return reply('Unauthorized', false, 401)
    const method = m[2]!
    const raw = await body(req)
    const ct = req.headers['content-type'] ?? ''
    let params: Record<string, unknown> = {}
    let photo: Uint8Array | undefined
    if (ct.includes('multipart/form-data')) {
      const form = await new Request('http://fake/upload', { method: 'POST', headers: { 'content-type': ct }, body: new Uint8Array(raw) }).formData()
      for (const [k, v] of form.entries()) {
        // multipart/form-data normalises line breaks to CRLF; Telegram renders them as plain newlines.
        if (typeof v === 'string') params[k] = k === 'reply_markup' ? JSON.parse(v) : v.replace(/\r\n/g, '\n')
        else photo = new Uint8Array(await v.arrayBuffer())
      }
    } else if (raw.length) params = JSON.parse(raw.toString('utf8'))

    switch (method) {
      case 'getMe':
        return reply({ id: 4242, is_bot: true, first_name: 'OddsUp', username: opts.username ?? 'OddsUpBot' })
      case 'setMyCommands':
        return reply(true)
      case 'getUpdates': {
        const offset = Number(params.offset ?? 0)
        // As on Telegram: an update is confirmed (and gone for good) once getUpdates is called with a
        // higher offset. A bot that restarts and polls from 0 only sees what was never confirmed.
        for (let i = updates.length - 1; i >= 0; i--) if (Number(updates[i]!.update_id) < offset) updates.splice(i, 1)
        const pending = () => updates.filter((u) => Number(u.update_id) >= offset)
        if (!pending().length) {
          await new Promise<void>((r) => {
            const t = setTimeout(r, Math.min(2, Number(params.timeout ?? 0)) * 1000)
            waiters.push(() => {
              clearTimeout(t)
              r()
            })
          })
        }
        return reply(pending())
      }
      case 'sendMessage':
      case 'sendPhoto':
      case 'answerCallbackQuery': {
        const msg: SentMessage = {
          method,
          chatId: String(params.chat_id ?? ''),
          text: String(params.text ?? params.caption ?? ''),
          replyMarkup: params.reply_markup ?? null,
          ...(photo ? { photoBytes: photo } : {}),
        }
        sent.push(msg)
        if (photo && opts.saveDir) writeFileSync(join(opts.saveDir, `${String(++photoN).padStart(2, '0')}-photo.png`), photo)
        return reply(method === 'answerCallbackQuery' ? true : { message_id: sent.length, chat: { id: Number(params.chat_id ?? 0) }, date: 0 })
      }
      default:
        return reply(`method ${method} not faked`, false, 404)
    }
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port

  const pushUpdate = (u: Record<string, unknown>) => {
    updates.push({ update_id: nextId++, ...u })
    const w = waiters
    waiters = []
    for (const f of w) f()
  }
  const user = (id: number, username?: string) => ({ id, is_bot: false, first_name: username ?? 'Fan', ...(username ? { username } : {}) })

  return {
    base: `http://127.0.0.1:${port}`,
    token,
    sent,
    pushUpdate,
    privateMessage(fromId, text, username) {
      pushUpdate({ message: { message_id: nextId, date: 0, text, from: user(fromId, username), chat: { id: fromId, type: 'private', first_name: username ?? 'Fan' } } })
    },
    groupMessage(chatId, title, fromId, text, username) {
      pushUpdate({ message: { message_id: nextId, date: 0, text, from: user(fromId, username), chat: { id: chatId, type: 'group', title } } })
    },
    callback(fromId, data, opts) {
      const chat = opts?.group ? { id: opts.group.id, type: 'group', title: opts.group.title } : { id: fromId, type: 'private' }
      pushUpdate({ callback_query: { id: `cb${nextId}`, from: user(fromId, opts?.username), data, message: { message_id: nextId, date: 0, chat } } })
    },
    async waitFor(pred, timeoutMs = 8000) {
      const deadline = Date.now() + timeoutMs
      let seen = 0
      while (Date.now() < deadline) {
        for (; seen < sent.length; seen++) if (pred(sent[seen]!)) return sent[seen]!
        await new Promise((r) => setTimeout(r, 25))
      }
      throw new Error(`fake telegram: no matching message in ${timeoutMs} ms (sent: ${sent.map((s) => `${s.method}:${s.text.slice(0, 40)}`).join(' | ')})`)
    },
    async stop() {
      for (const f of waiters) f()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}
