import { flushSync } from "react-dom"

type ZoomGesture = {
  readonly factor: number
  readonly clientX: number
  readonly clientY: number
}

export type ZoomRange = {
  readonly min: number
  readonly max: number
}

export const ZOOM_BUTTON_FACTOR = 1.25

const WHEEL_ZOOM_RATE = 0.01
const WHEEL_STEP_LIMIT = 30
const WHEEL_LINE_PIXELS = 16
const WHEEL_PAGE_PIXELS = 400

const wheelPixels = (event: WheelEvent) =>
  event.deltaMode === WheelEvent.DOM_DELTA_LINE
    ? event.deltaY * WHEEL_LINE_PIXELS
    : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
      ? event.deltaY * WHEEL_PAGE_PIXELS
      : event.deltaY

const readGesture = (
  event: Event,
):
  | {
      readonly scale: number
      readonly clientX: number
      readonly clientY: number
    }
  | undefined =>
  "scale" in event &&
  typeof event.scale === "number" &&
  "clientX" in event &&
  typeof event.clientX === "number" &&
  "clientY" in event &&
  typeof event.clientY === "number"
    ? { scale: event.scale, clientX: event.clientX, clientY: event.clientY }
    : undefined

export const clampZoom = (value: number, range: ZoomRange) =>
  Math.min(range.max, Math.max(range.min, value))

export function attachPinchZoom(
  element: HTMLElement,
  onZoom: (gesture: ZoomGesture) => void,
): () => void {
  const onWheel = (event: WheelEvent) => {
    if (!event.ctrlKey) return
    event.preventDefault()
    const pixels = Math.max(
      -WHEEL_STEP_LIMIT,
      Math.min(WHEEL_STEP_LIMIT, wheelPixels(event)),
    )
    onZoom({
      factor: Math.exp(-pixels * WHEEL_ZOOM_RATE),
      clientX: event.clientX,
      clientY: event.clientY,
    })
  }
  let gestureScale = 1
  const onGestureStart = (event: Event) => {
    event.preventDefault()
    gestureScale = 1
  }
  const onGestureChange = (event: Event) => {
    const gesture = readGesture(event)
    if (!gesture || gesture.scale <= 0) return
    event.preventDefault()
    const factor = gesture.scale / gestureScale
    gestureScale = gesture.scale
    onZoom({ factor, clientX: gesture.clientX, clientY: gesture.clientY })
  }
  const onGestureEnd = (event: Event) => {
    event.preventDefault()
    gestureScale = 1
  }
  element.addEventListener("wheel", onWheel, { passive: false })
  element.addEventListener("gesturestart", onGestureStart)
  element.addEventListener("gesturechange", onGestureChange)
  element.addEventListener("gestureend", onGestureEnd)
  return () => {
    element.removeEventListener("wheel", onWheel)
    element.removeEventListener("gesturestart", onGestureStart)
    element.removeEventListener("gesturechange", onGestureChange)
    element.removeEventListener("gestureend", onGestureEnd)
  }
}

export function centerOf(element: HTMLElement) {
  const rect = element.getBoundingClientRect()
  return {
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
  }
}

export function zoomKeepingPoint(
  scroller: HTMLElement,
  anchor: HTMLElement,
  clientX: number,
  clientY: number,
  apply: () => void,
): void {
  const before = anchor.getBoundingClientRect()
  const fractionX =
    before.width > 0 ? (clientX - before.left) / before.width : 0.5
  const fractionY =
    before.height > 0 ? (clientY - before.top) / before.height : 0.5
  flushSync(apply)
  const after = anchor.getBoundingClientRect()
  scroller.scrollLeft += after.left + fractionX * after.width - clientX
  scroller.scrollTop += after.top + fractionY * after.height - clientY
}
