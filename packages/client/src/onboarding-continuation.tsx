import { Effect } from "effect"
import {
  useCallback,
  useLayoutEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react"
import { createPortal } from "react-dom"

export interface OnboardingContinuationLayout {
  readonly step: number
  readonly name?: string
  readonly avatar?: string
  readonly accent?: string
  readonly leaving?: boolean
}

export const makeOnboardingContinuation = Effect.sync(() => {
  const target = document.createElement("div")
  target.style.display = "contents"
  let layout: OnboardingContinuationLayout | undefined
  const listeners = new Set<() => void>()
  return {
    target,
    getSnapshot: () => layout,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    update: (next: OnboardingContinuationLayout | undefined) =>
      Effect.sync(() => {
        layout = next
        for (const listener of listeners) listener()
      }),
  }
})

export type OnboardingContinuation = Effect.Success<
  typeof makeOnboardingContinuation
>

const emptySnapshot = () => undefined
const emptySubscription = () => () => {}

export const useOnboardingContinuation = (
  continuation?: OnboardingContinuation,
) =>
  useSyncExternalStore(
    continuation?.subscribe ?? emptySubscription,
    continuation?.getSnapshot ?? emptySnapshot,
    emptySnapshot,
  )

export function OnboardingContinuationSlot({
  continuation,
}: {
  readonly continuation: OnboardingContinuation
}) {
  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      if (element === null) return undefined
      element.append(continuation.target)
      return () => continuation.target.remove()
    },
    [continuation],
  )
  return <div style={{ display: "contents" }} ref={attach} />
}

export function OnboardingContinuationContent({
  continuation,
  children,
  step,
  name,
  avatar,
  accent,
  leaving,
}: OnboardingContinuationLayout & {
  readonly continuation: OnboardingContinuation
  readonly children: ReactNode
}) {
  useLayoutEffect(() => {
    Effect.runSync(continuation.update({ step, name, avatar, accent, leaving }))
    return () => Effect.runSync(continuation.update(undefined))
  }, [continuation, step, name, avatar, accent, leaving])
  return createPortal(children, continuation.target)
}
