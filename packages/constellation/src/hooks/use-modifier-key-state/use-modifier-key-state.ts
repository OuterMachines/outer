import { useSyncExternalStore } from "react"

export type ModifierKeyState = {
  readonly alt: boolean
  readonly control: boolean
  readonly meta: boolean
  readonly shift: boolean
}

const releasedModifierKeyState: ModifierKeyState = Object.freeze({
  alt: false,
  control: false,
  meta: false,
  shift: false,
})

let modifierKeyState = releasedModifierKeyState
const subscribers = new Set<() => void>()

const publishModifierKeyState = (next: ModifierKeyState) => {
  if (
    next.alt === modifierKeyState.alt &&
    next.control === modifierKeyState.control &&
    next.meta === modifierKeyState.meta &&
    next.shift === modifierKeyState.shift
  ) {
    return
  }
  modifierKeyState = Object.freeze(next)
  for (const subscriber of subscribers) subscriber()
}

const readKeyboardModifierState = (event: globalThis.KeyboardEvent) => ({
  alt: event.altKey,
  control: event.ctrlKey,
  meta: event.metaKey,
  shift: event.shiftKey,
})

const updateKeyboardModifierState = (event: globalThis.KeyboardEvent) =>
  publishModifierKeyState(readKeyboardModifierState(event))

const releaseModifierKeys = () =>
  publishModifierKeyState(releasedModifierKeyState)

const subscribe = (subscriber: () => void) => {
  subscribers.add(subscriber)
  if (subscribers.size === 1) {
    window.addEventListener("keydown", updateKeyboardModifierState, {
      capture: true,
    })
    window.addEventListener("keyup", updateKeyboardModifierState, {
      capture: true,
    })
    window.addEventListener("blur", releaseModifierKeys)
  }
  return () => {
    subscribers.delete(subscriber)
    if (subscribers.size !== 0) return
    window.removeEventListener("keydown", updateKeyboardModifierState, {
      capture: true,
    })
    window.removeEventListener("keyup", updateKeyboardModifierState, {
      capture: true,
    })
    window.removeEventListener("blur", releaseModifierKeys)
    modifierKeyState = releasedModifierKeyState
  }
}

export function useModifierKeyHeld(modifier: keyof ModifierKeyState): boolean {
  return useSyncExternalStore(
    subscribe,
    () => modifierKeyState[modifier],
    () => releasedModifierKeyState[modifier],
  )
}
