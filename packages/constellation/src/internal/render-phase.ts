let synchronousRenderDepth = 0

/**
 * Marks the start of a renderer-owned synchronous render flush. Renderer
 * bindings wrap every flush they drive so framework seams can reject work
 * that must never start from inside render.
 */
export const enterSynchronousRender = (): void => {
  synchronousRenderDepth += 1
}

/**
 * Marks the end of a renderer-owned synchronous render flush. Callers pair
 * this with {@link enterSynchronousRender} in a try/finally.
 */
export const exitSynchronousRender = (): void => {
  if (synchronousRenderDepth === 0) {
    throw new Error(
      "Synchronous render tracking cannot exit more flushes than it entered.",
    )
  }
  synchronousRenderDepth -= 1
}

/**
 * Whether a renderer-owned synchronous render flush is currently in
 * progress. Resource seams use this to refuse render-started requests.
 */
export const isSynchronousRenderActive = (): boolean =>
  synchronousRenderDepth > 0
