const firstAccountParameter = "first-account"

const readAndClearFirstAccountMarker = () => {
  const url = new URL(globalThis.location.href)
  const marked = url.searchParams.get(firstAccountParameter) === "this-computer"
  if (!url.searchParams.has(firstAccountParameter)) return marked
  url.searchParams.delete(firstAccountParameter)
  globalThis.history.replaceState(globalThis.history.state, "", url.href)
  return marked
}

export const openedForThisComputersFirstAccount =
  readAndClearFirstAccountMarker()
