import { flushSync } from "react-dom"

type ResizeCallback = (entries: ReadonlyArray<ResizeObserverEntry>) => void

interface Subscription {
  readonly callback: ResizeCallback
  readonly sync: boolean
  active: boolean
}

interface Target {
  readonly subscriptions: Set<Subscription>
  waiting: Set<Subscription> | null
  last: ResizeObserverEntry | null
}

let observer: ResizeObserver | null = null
const targets = new Map<Element, Target>()

function invokeBatches(
  batches: ReadonlyMap<Subscription, Array<ResizeObserverEntry>>,
) {
  for (const [subscription, batch] of batches) {
    if (!subscription.active) continue
    try {
      subscription.callback(batch)
    } catch (error) {
      queueMicrotask(() => {
        throw error
      })
    }
  }
}

function deliver(entries: ReadonlyArray<ResizeObserverEntry>) {
  const syncBatches = new Map<Subscription, Array<ResizeObserverEntry>>()
  const asyncBatches = new Map<Subscription, Array<ResizeObserverEntry>>()
  for (const entry of entries) {
    const target = targets.get(entry.target)
    if (target === undefined) continue
    let recipients = target.subscriptions
    if (target.waiting !== null) {
      const previous = target.last?.contentRect
      if (
        previous !== undefined &&
        previous.width === entry.contentRect.width &&
        previous.height === entry.contentRect.height
      )
        recipients = target.waiting
      target.waiting = null
    }
    target.last = entry
    for (const subscription of recipients) {
      const group = subscription.sync ? syncBatches : asyncBatches
      const batch = group.get(subscription)
      if (batch !== undefined) batch.push(entry)
      else group.set(subscription, [entry])
    }
  }
  if (syncBatches.size > 0) flushSync(() => invokeBatches(syncBatches))
  if (asyncBatches.size > 0) invokeBatches(asyncBatches)
}

export function observeResize(
  elements: Element | ReadonlyArray<Element>,
  callback: ResizeCallback,
  options?: { readonly sync?: boolean },
): () => void {
  if (globalThis.ResizeObserver === undefined) return () => {}
  const shared = (observer ??= new ResizeObserver(deliver))
  const subscription: Subscription = {
    callback,
    sync: options?.sync ?? false,
    active: true,
  }
  const observed: ReadonlyArray<Element> =
    elements instanceof Element ? [elements] : elements
  for (const element of observed) {
    const target = targets.get(element)
    if (target === undefined) {
      targets.set(element, {
        subscriptions: new Set([subscription]),
        waiting: null,
        last: null,
      })
      shared.observe(element)
      continue
    }
    target.subscriptions.add(subscription)
    if (target.last === null) continue
    target.waiting ??= new Set()
    target.waiting.add(subscription)
    shared.unobserve(element)
    shared.observe(element)
  }
  return () => {
    if (!subscription.active) return
    subscription.active = false
    const unobserved = observed.filter((element) => {
      const target = targets.get(element)
      if (target === undefined || !target.subscriptions.delete(subscription))
        return false
      target.waiting?.delete(subscription)
      return target.subscriptions.size === 0 && targets.delete(element)
    })
    if (targets.size > 0) {
      for (const element of unobserved) shared.unobserve(element)
    } else {
      observer?.disconnect()
      observer = null
    }
  }
}
