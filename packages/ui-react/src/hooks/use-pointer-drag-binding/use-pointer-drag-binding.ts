import {
  useCallback,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type PointerEventHandler,
  type RefCallback,
} from "react"

type PointerDragSample = {
  readonly pointerId: number
  readonly clientX: number
  readonly clientY: number
}

type PointerDragBindingOptions = {
  readonly onStart: (sample: PointerDragSample) => void
  readonly onMove: (sample: PointerDragSample) => void
  readonly onEnd: (sample: PointerDragSample) => void
}

type PointerDragBinding<Element extends HTMLElement> = {
  readonly ref: RefCallback<Element>
  readonly onPointerDown: PointerEventHandler<Element>
  readonly onPointerMove: PointerEventHandler<Element>
  readonly onPointerUp: PointerEventHandler<Element>
  readonly onPointerCancel: PointerEventHandler<Element>
  readonly onLostPointerCapture: PointerEventHandler<Element>
}

type ActivePointerDrag = {
  readonly pointerId: number
  currentSample: PointerDragSample
}

const samplePointer = ({
  pointerId,
  clientX,
  clientY,
}: ReactPointerEvent<HTMLElement>): PointerDragSample => ({
  pointerId,
  clientX,
  clientY,
})

export function usePointerDragBinding<Element extends HTMLElement>({
  onStart,
  onMove,
  onEnd,
}: PointerDragBindingOptions): PointerDragBinding<Element> {
  const activeDrag = useRef<ActivePointerDrag | undefined>(undefined)
  const callbacks = useRef({ onStart, onMove, onEnd })
  callbacks.current = { onStart, onMove, onEnd }

  const finishActiveDrag = useCallback((pointerId?: number) => {
    const active = activeDrag.current
    if (
      active === undefined ||
      (pointerId !== undefined && active.pointerId !== pointerId)
    )
      return false
    activeDrag.current = undefined
    callbacks.current.onEnd(active.currentSample)
    return true
  }, [])

  const ref = useCallback<RefCallback<Element>>(
    (element) => {
      if (element === null) finishActiveDrag()
    },
    [finishActiveDrag],
  )

  const onPointerDown = useCallback<PointerEventHandler<Element>>((event) => {
    if (event.button !== 0 || activeDrag.current !== undefined) return
    event.preventDefault()
    const sample = samplePointer(event)
    activeDrag.current = {
      pointerId: event.pointerId,
      currentSample: sample,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    callbacks.current.onStart(sample)
  }, [])

  const onPointerMove = useCallback<PointerEventHandler<Element>>((event) => {
    const active = activeDrag.current
    if (active?.pointerId !== event.pointerId) return
    const sample = samplePointer(event)
    active.currentSample = sample
    callbacks.current.onMove(sample)
  }, [])

  const finishPointer = useCallback<PointerEventHandler<Element>>(
    (event) => {
      const active = activeDrag.current
      if (active?.pointerId !== event.pointerId) return
      active.currentSample = samplePointer(event)
      if (!finishActiveDrag(event.pointerId)) return
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    },
    [finishActiveDrag],
  )

  const onLostPointerCapture = useCallback<PointerEventHandler<Element>>(
    (event) => {
      const active = activeDrag.current
      if (active?.pointerId !== event.pointerId) return
      active.currentSample = samplePointer(event)
      finishActiveDrag(event.pointerId)
    },
    [finishActiveDrag],
  )

  return {
    ref,
    onPointerDown,
    onPointerMove,
    onPointerUp: finishPointer,
    onPointerCancel: finishPointer,
    onLostPointerCapture,
  }
}
