import { useCallback, useState, type RefCallback } from "react"
import { styles as modal } from "#internal/presentation/modal.stylex"

type ScrollEdges = {
  readonly above: boolean
  readonly below: boolean
}

export function useScrollEdges<Element extends HTMLElement>(): readonly [
  RefCallback<Element>,
  ScrollEdges,
] {
  const [edges, setEdges] = useState<ScrollEdges>({
    above: false,
    below: false,
  })
  const ref = useCallback((element: Element | null) => {
    if (element === null) return undefined
    const measure = () => {
      const above = element.scrollTop > 1
      const below =
        element.scrollTop + element.clientHeight < element.scrollHeight - 1
      setEdges((current) =>
        current.above === above && current.below === below
          ? current
          : { above, below },
      )
    }
    measure()
    element.addEventListener("scroll", measure, { passive: true })
    const resize = new ResizeObserver(measure)
    resize.observe(element)
    const mutation = new MutationObserver(measure)
    mutation.observe(element, { childList: true, subtree: true })
    return () => {
      element.removeEventListener("scroll", measure)
      resize.disconnect()
      mutation.disconnect()
    }
  }, [])
  return [ref, edges]
}

export const scrollEdgeFade = (edges: ScrollEdges) =>
  edges.above && edges.below
    ? modal.fadeBoth
    : edges.above
      ? modal.fadeAbove
      : edges.below
        ? modal.fadeBelow
        : null
