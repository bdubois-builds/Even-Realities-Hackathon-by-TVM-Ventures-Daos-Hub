import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { allMarkets, primaryMarket, type GammaEvent } from '../src/server/polymarket/gamma'
import type { Market } from '../src/shared/types'

export const FIX = join(process.cwd(), 'fixtures')
export const readFix = <T>(rel: string): T => JSON.parse(readFileSync(join(FIX, rel), 'utf8')) as T
export const meta = () => readFix<{ t0: number }>('meta.json')

export function liveMarkets(): Market[] {
  return readFix<GammaEvent[]>('gamma/live-events.json').map((e) => primaryMarket(e)!).filter(Boolean)
}
export function topMarkets(): Market[] {
  return readFix<GammaEvent[]>('gamma/top-events.json').flatMap((e) => allMarkets(e))
}
