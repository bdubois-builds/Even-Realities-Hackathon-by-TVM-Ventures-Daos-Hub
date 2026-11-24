import { OsEventTypeList, type EvenHubEvent } from '@evenrealities/even_hub_sdk'

// One gesture vocabulary for the temple touchpads and the R1 ring:
//   swipe ▼ next · swipe ▲ previous (▲ on the first card opens the Menu)
//   tap act/confirm · double tap back (system exit on the launch screen)
//   long press = push-to-talk (release sends) · firmware menu → same Menu items

export type Gesture =
  | { kind: 'down' }
  | { kind: 'up' }
  | { kind: 'tap' }
  | { kind: 'double' }
  | { kind: 'hold' }
  | { kind: 'release' }
  | { kind: 'select'; index: number }
  | { kind: 'menu'; id: number }
  | { kind: 'foreground'; on: boolean }
  | { kind: 'exit' }

/**
 * CLICK_EVENT is 0 and protobuf omits zero values, so a tap arrives with no
 * eventType. Resolve the default INSIDE each envelope, never across envelopes,
 * otherwise every audio frame would look like a tap.
 */
function typeOf(envelope: { eventType?: OsEventTypeList } | undefined): OsEventTypeList | null {
  if (!envelope) return null
  return envelope.eventType ?? OsEventTypeList.CLICK_EVENT
}

export function toGesture(e: EvenHubEvent): Gesture | null {
  if (e.menuItemClickEvent?.itemID) return { kind: 'menu', id: e.menuItemClickEvent.itemID }
  const list = typeOf(e.listEvent)
  if (list != null) {
    if (list === OsEventTypeList.CLICK_EVENT) return { kind: 'select', index: e.listEvent?.currentSelectItemIndex ?? 0 }
    if (list === OsEventTypeList.DOUBLE_CLICK_EVENT) return { kind: 'double' }
    if (list === OsEventTypeList.LONG_PRESS_EVENT) return { kind: 'hold' }
    if (list === OsEventTypeList.LONG_PRESS_RELEASE_EVENT) return { kind: 'release' }
    return null
  }
  const sys = typeOf(e.sysEvent)
  const text = typeOf(e.textEvent)
  const t = sys ?? text
  if (t == null) return null
  switch (t) {
    case OsEventTypeList.SCROLL_BOTTOM_EVENT:
      return { kind: 'down' }
    case OsEventTypeList.SCROLL_TOP_EVENT:
      return { kind: 'up' }
    case OsEventTypeList.DOUBLE_CLICK_EVENT:
      return { kind: 'double' }
    case OsEventTypeList.CLICK_EVENT:
      return { kind: 'tap' }
    case OsEventTypeList.LONG_PRESS_EVENT:
      return { kind: 'hold' }
    case OsEventTypeList.LONG_PRESS_RELEASE_EVENT:
      return { kind: 'release' }
    case OsEventTypeList.FOREGROUND_ENTER_EVENT:
      return { kind: 'foreground', on: true }
    case OsEventTypeList.FOREGROUND_EXIT_EVENT:
      return { kind: 'foreground', on: false }
    case OsEventTypeList.ABNORMAL_EXIT_EVENT:
    case OsEventTypeList.SYSTEM_EXIT_EVENT:
      return { kind: 'exit' }
    default:
      return null
  }
}
