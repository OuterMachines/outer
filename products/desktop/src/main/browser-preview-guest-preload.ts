import { ipcRenderer } from "electron"

const START_PICK_CHANNEL = "outer:browser-preview:start-pick"
const CANCEL_PICK_CHANNEL = "outer:browser-preview:cancel-pick"
const PICK_CHANNEL = "outer:browser-preview:element-picked"
const POINTER_DOWN_CHANNEL = "outer:browser-preview:pointer-down"

const OVERLAY_HOST_ATTR = "data-outer-browser-preview-picker"

type PickedPayload = {
  readonly label: string
  readonly selector: string
  readonly excerpt?: string
  readonly rect: {
    readonly left: number
    readonly top: number
    readonly width: number
    readonly height: number
  }
  readonly stageWidth: number
  readonly stageHeight: number
}

function escapeSelectorPart(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/gu, "\\$&")
}

function buildSelector(element: Element): string {
  const tag = element.tagName.toLowerCase()
  if (element.id.trim().length > 0) {
    return `${tag}#${escapeSelectorPart(element.id.trim())}`
  }
  const testId = element.getAttribute("data-testid")?.trim()
  if (testId !== undefined && testId.length > 0) {
    return `${tag}[data-testid="${testId.replaceAll('"', '\\"')}"]`
  }
  const ariaLabel = element.getAttribute("aria-label")?.trim()
  if (ariaLabel !== undefined && ariaLabel.length > 0) {
    return `${tag}[aria-label="${ariaLabel.slice(0, 40).replaceAll('"', '\\"')}"]`
  }
  const classes = Array.from(element.classList)
    .filter((name) => name.length > 0 && name.length <= 32)
    .slice(0, 2)
  if (classes.length > 0) {
    return `${tag}.${classes.map(escapeSelectorPart).join(".")}`
  }
  const text = (element.textContent ?? "").replace(/\s+/gu, " ").trim()
  if (text.length > 0) {
    return `${tag} "${text.slice(0, 28)}"`
  }
  return tag
}

function describeElement(element: Element): PickedPayload | undefined {
  const rect = element.getBoundingClientRect()
  if (rect.width < 4 || rect.height < 4) return undefined
  const tag = element.tagName.toLowerCase()
  const rawText = (element.textContent ?? "").replace(/\s+/gu, " ").trim()
  const excerpt = rawText.length > 0 ? rawText.slice(0, 64) : undefined
  const ariaLabel = element.getAttribute("aria-label")?.trim()
  const selector = buildSelector(element)
  const label =
    ariaLabel !== undefined && ariaLabel.length > 0
      ? `${tag} · ${ariaLabel.slice(0, 32)}`
      : excerpt !== undefined
        ? `${tag} · ${excerpt.slice(0, 32)}`
        : selector
  const stageWidth = Math.max(1, window.innerWidth)
  const stageHeight = Math.max(1, window.innerHeight)
  const left = Math.max(0, rect.left)
  const top = Math.max(0, rect.top)
  const width = Math.min(stageWidth - left, Math.max(0, rect.width))
  const height = Math.min(stageHeight - top, Math.max(0, rect.height))
  if (width < 4 || height < 4) return undefined
  const rectValue = { left, top, width, height }
  if (excerpt === undefined) {
    return {
      label,
      selector,
      rect: rectValue,
      stageWidth,
      stageHeight,
    }
  }
  return {
    label,
    selector,
    excerpt,
    rect: rectValue,
    stageWidth,
    stageHeight,
  }
}

let stopActivePick: (() => void) | undefined

function stopPick() {
  const stop = stopActivePick
  stopActivePick = undefined
  stop?.()
}

function startPick() {
  stopPick()
  const root = document.documentElement
  if (root === null) return

  const previousCursor = root.style.cursor
  root.style.cursor = "crosshair"

  const host = document.createElement("div")
  host.setAttribute(OVERLAY_HOST_ATTR, "true")
  host.style.position = "fixed"
  host.style.inset = "0"
  host.style.pointerEvents = "none"
  host.style.zIndex = "2147483647"
  const shadow = host.attachShadow({ mode: "closed" })

  const box = document.createElement("div")
  box.style.position = "fixed"
  box.style.display = "none"
  box.style.boxSizing = "border-box"
  box.style.borderRadius = "6px"
  box.style.border = "2px solid #3b82f6"
  box.style.background = "rgba(59, 130, 246, 0.14)"
  box.style.pointerEvents = "none"

  const badge = document.createElement("span")
  badge.style.position = "absolute"
  badge.style.left = "0"
  badge.style.padding = "2px 7px"
  badge.style.borderRadius = "6px"
  badge.style.background = "#2563eb"
  badge.style.color = "#ffffff"
  badge.style.fontSize = "10.5px"
  badge.style.fontFamily =
    "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
  badge.style.whiteSpace = "nowrap"
  badge.style.boxShadow = "0 2px 8px rgba(0,0,0,0.22)"
  box.appendChild(badge)
  shadow.appendChild(box)
  root.appendChild(host)

  let hoveredElement: Element | null = null

  const updateBox = (element: Element | null) => {
    hoveredElement = element
    if (element === null) {
      box.style.display = "none"
      return
    }
    const info = describeElement(element)
    if (info === undefined) {
      box.style.display = "none"
      return
    }
    box.style.display = "block"
    box.style.left = `${String(info.rect.left)}px`
    box.style.top = `${String(info.rect.top)}px`
    box.style.width = `${String(info.rect.width)}px`
    box.style.height = `${String(info.rect.height)}px`
    badge.style.top =
      info.rect.top > 28 ? "-24px" : `${String(info.rect.height + 4)}px`
    badge.textContent = info.label
  }

  const pickTargetAt = (x: number, y: number): Element | null => {
    const candidate = document.elementFromPoint(x, y)
    if (candidate === null) return null
    if (
      candidate === host ||
      candidate.closest(`[${OVERLAY_HOST_ATTR}]`) !== null
    ) {
      return null
    }
    if (candidate === document.documentElement || candidate === document.body) {
      return null
    }
    return candidate
  }

  const onMouseMove = (event: MouseEvent) => {
    updateBox(pickTargetAt(event.clientX, event.clientY))
  }

  const onMouseLeave = () => {
    updateBox(null)
  }

  const suppressPointer = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
  }

  const onClick = (event: MouseEvent) => {
    suppressPointer(event)
    const target = pickTargetAt(event.clientX, event.clientY) ?? hoveredElement
    if (target === null) return
    const info = describeElement(target)
    if (info === undefined) return
    stopPick()
    ipcRenderer.sendToHost(PICK_CHANNEL, { cancelled: false, picked: info })
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    stopPick()
    ipcRenderer.sendToHost(PICK_CHANNEL, { cancelled: true })
  }

  window.addEventListener("mousemove", onMouseMove, true)
  window.addEventListener("mouseleave", onMouseLeave, true)
  window.addEventListener("pointerdown", suppressPointer, true)
  window.addEventListener("mousedown", suppressPointer, true)
  window.addEventListener("mouseup", suppressPointer, true)
  window.addEventListener("click", onClick, true)
  window.addEventListener("keydown", onKeyDown, true)

  stopActivePick = () => {
    window.removeEventListener("mousemove", onMouseMove, true)
    window.removeEventListener("mouseleave", onMouseLeave, true)
    window.removeEventListener("pointerdown", suppressPointer, true)
    window.removeEventListener("mousedown", suppressPointer, true)
    window.removeEventListener("mouseup", suppressPointer, true)
    window.removeEventListener("click", onClick, true)
    window.removeEventListener("keydown", onKeyDown, true)
    host.remove()
    root.style.cursor = previousCursor
  }
}

document.addEventListener(
  "pointerdown",
  () => {
    ipcRenderer.sendToHost(POINTER_DOWN_CHANNEL)
  },
  { capture: true, passive: true },
)

ipcRenderer.on(START_PICK_CHANNEL, () => {
  startPick()
})

ipcRenderer.on(CANCEL_PICK_CHANNEL, () => {
  stopPick()
})
