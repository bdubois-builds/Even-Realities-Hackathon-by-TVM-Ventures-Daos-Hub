// Minimal Telegram Bot API client (https://core.telegram.org/bots/api).
// The bot token lives in the request path, so it is NEVER included in errors
// or logs: failures only report the method name and Telegram's description.

export interface TgUser {
  id: number
  is_bot?: boolean
  first_name?: string
  username?: string
}
export interface TgChat {
  id: number
  type: 'private' | 'group' | 'supergroup' | 'channel'
  title?: string
  username?: string
  first_name?: string
}
export interface TgMessage {
  message_id: number
  chat: TgChat
  from?: TgUser
  text?: string
  date: number
}
export interface TgCallbackQuery {
  id: string
  from: TgUser
  message?: TgMessage
  data?: string
}
export interface TgUpdate {
  update_id: number
  message?: TgMessage
  callback_query?: TgCallbackQuery
}
export interface InlineButton {
  text: string
  url?: string
  callback_data?: string
}
export type ReplyMarkup = { inline_keyboard: InlineButton[][] }

export class TelegramError extends Error {
  constructor(
    readonly method: string,
    description: string,
  ) {
    super(`telegram ${method}: ${description}`)
  }
}

export class TelegramApi {
  constructor(
    private token: string,
    private base = 'https://api.telegram.org',
  ) {}

  private url(method: string): string {
    return `${this.base}/bot${this.token}/${method}`
  }

  private async parse<T>(method: string, res: Response): Promise<T> {
    let j: { ok?: boolean; result?: T; description?: string }
    try {
      j = (await res.json()) as typeof j
    } catch {
      throw new TelegramError(method, `HTTP ${res.status}`)
    }
    if (!j.ok) throw new TelegramError(method, j.description ?? `HTTP ${res.status}`)
    return j.result as T
  }

  async call<T>(method: string, params: Record<string, unknown> = {}, timeoutMs = 10_000): Promise<T> {
    let res: Response
    try {
      res = await fetch(this.url(method), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      throw new TelegramError(method, (err as Error).name || 'network error')
    }
    return this.parse<T>(method, res)
  }

  getMe(): Promise<TgUser> {
    return this.call('getMe')
  }

  getUpdates(offset: number, timeoutSec = 25): Promise<TgUpdate[]> {
    return this.call('getUpdates', { offset, timeout: timeoutSec, allowed_updates: ['message', 'callback_query'] }, (timeoutSec + 10) * 1000)
  }

  sendMessage(chatId: string | number, text: string, replyMarkup?: ReplyMarkup): Promise<TgMessage> {
    return this.call('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...(replyMarkup ? { reply_markup: replyMarkup } : {}) })
  }

  async sendPhoto(chatId: string | number, png: Uint8Array, caption: string, replyMarkup?: ReplyMarkup): Promise<TgMessage> {
    const form = new FormData()
    form.append('chat_id', String(chatId))
    form.append('caption', caption.slice(0, 1024))
    if (replyMarkup) form.append('reply_markup', JSON.stringify(replyMarkup))
    form.append('photo', new Blob([png as BlobPart], { type: 'image/png' }), 'oddsup.png')
    let res: Response
    try {
      res = await fetch(this.url('sendPhoto'), { method: 'POST', body: form, signal: AbortSignal.timeout(20_000) })
    } catch (err) {
      throw new TelegramError('sendPhoto', (err as Error).name || 'network error')
    }
    return this.parse<TgMessage>('sendPhoto', res)
  }

  answerCallbackQuery(id: string, text: string): Promise<boolean> {
    return this.call('answerCallbackQuery', { callback_query_id: id, text })
  }

  setMyCommands(commands: Array<{ command: string; description: string }>): Promise<boolean> {
    return this.call('setMyCommands', { commands })
  }
}
