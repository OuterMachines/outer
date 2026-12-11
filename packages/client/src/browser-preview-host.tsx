import { useCallback, useRef, useState, type MouseEvent } from "react"
import type {
  ServedPortRef,
  ServedPortView,
} from "@outer/gate/contracts/served-port"
import {
  BrowserPreview,
  type BrowserPreviewCommentTarget,
  type BrowserPreviewControlState,
  type BrowserPreviewDownload,
  type BrowserPreviewTab,
  type DocumentPreviewThread,
} from "@outer/ui-react"
import type { SpaceThreadAttachment } from "#internal/space-thread-contract"

export type BrowserPreviewTarget = {
  readonly title: string
  readonly port: ServedPortRef
  readonly view: ServedPortView
}

export type BrowserElementComment = {
  readonly id: string
  readonly label: string
  readonly selector: string
  readonly url: string
  readonly comment: string
}

type FixtureRoute = "/" | "/tokens" | "/components" | "/responsive"

type ParsedFixtureRoute = {
  readonly route: FixtureRoute | null
  readonly pathname: string
}

type BrowserTabState = {
  readonly id: string
  readonly title: string
  readonly history: ReadonlyArray<string>
  readonly index: number
  readonly loading: boolean
}

type AgentCursorState = {
  readonly x: number
  readonly y: number
  readonly clicking: boolean
  readonly label: string
}

type HoveredElement = {
  readonly label: string
  readonly selector: string
  readonly excerpt: string | undefined
  readonly rect: {
    readonly left: number
    readonly top: number
    readonly width: number
    readonly height: number
  }
  readonly stageWidth: number
  readonly stageHeight: number
}

const ROUTE_TITLES = {
  "/": "Overview — Outer Shell",
  "/tokens": "Spacing Tokens — Outer Shell",
  "/components": "Components — Outer Shell",
  "/responsive": "Responsive — Outer Shell",
} as const satisfies Record<FixtureRoute, string>

const INITIAL_FIXTURE_DOWNLOADS: ReadonlyArray<BrowserPreviewDownload> = [
  { id: "dl-package-json", name: "package.json", sizeLabel: "313 B" },
  { id: "dl-creative-brief", name: "Creative brief.pdf", sizeLabel: "1.3 KB" },
]

function normalizeUrl(raw: string, baseOrigin: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return baseOrigin
  if (/^https?:\/\//iu.test(trimmed)) return trimmed
  if (trimmed.startsWith("/")) return `${baseOrigin}${trimmed}`
  if (/^[a-z0-9.-]+(?::\d+)?(?:\/.*)?$/iu.test(trimmed)) {
    return `http://${trimmed}`
  }
  return `${baseOrigin}/${trimmed.replace(/^\/+/u, "")}`
}

function routeOf(url: string): ParsedFixtureRoute {
  try {
    const parsed = new URL(url)
    const pathname = parsed.pathname.replace(/\/+$/u, "") || "/"
    if (
      pathname === "/" ||
      pathname === "/tokens" ||
      pathname === "/components" ||
      pathname === "/responsive"
    ) {
      return { route: pathname, pathname }
    }
    return { route: null, pathname }
  } catch {
    return { route: "/", pathname: "/" }
  }
}

function titleForUrl(url: string, fallback: string): string {
  const { route, pathname } = routeOf(url)
  if (route !== null) return ROUTE_TITLES[route]
  const segment = pathname.split("/").filter(Boolean).at(-1)
  return segment ? `${segment} — ${fallback}` : fallback
}

function placeLabelFor(port: ServedPortRef): string {
  if (port.placeId === "local-computer") return `Mac · :${String(port.port)}`
  return `${port.placeId} · :${String(port.port)}`
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
}

function buildFixtureScreenshotDataUrl(input: {
  readonly title: string
  readonly url: string
  readonly heading: string
  readonly detail: string
  readonly rowGap: number
  readonly panelGutter: number
}): string {
  const displayUrl = input.url.replace(/^https?:\/\//u, "").replace(/\/$/u, "")
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="600" viewBox="0 0 960 600">
  <rect width="960" height="600" rx="18" fill="#141518"/>
  <rect x="0" y="0" width="960" height="54" fill="#1a1c21"/>
  <line x1="0" y1="54" x2="960" y2="54" stroke="rgba(255,255,255,0.08)"/>
  <circle cx="28" cy="27" r="6" fill="#22c55e"/>
  <text x="46" y="32" fill="#e4e4e7" font-family="ui-sans-serif, system-ui, sans-serif" font-size="14" font-weight="600">${escapeXml(displayUrl)}</text>
  <text x="48" y="114" fill="#818cf8" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" font-weight="700" letter-spacing="1">${escapeXml(input.title.toUpperCase())}</text>
  <text x="48" y="154" fill="#fafafa" font-family="ui-sans-serif, system-ui, sans-serif" font-size="30" font-weight="700">${escapeXml(input.heading)}</text>
  <text x="48" y="188" fill="#a1a1aa" font-family="ui-sans-serif, system-ui, sans-serif" font-size="16">${escapeXml(input.detail)}</text>
  <rect x="48" y="228" width="410" height="260" rx="16" fill="rgba(255,255,255,0.04)" stroke="rgba(255,255,255,0.1)"/>
  <text x="72" y="264" fill="#f4f4f5" font-family="ui-sans-serif, system-ui, sans-serif" font-size="15" font-weight="600">Sidebar row gap · ${String(input.rowGap)}px</text>
  <rect x="72" y="286" width="362" height="40" rx="10" fill="rgba(255,255,255,0.1)"/>
  <text x="90" y="311" fill="#ffffff" font-family="ui-sans-serif, system-ui, sans-serif" font-size="14" font-weight="600">Main</text>
  <rect x="72" y="${String(332 + input.rowGap)}" width="362" height="36" rx="10" fill="rgba(255,255,255,0.04)"/>
  <text x="90" y="${String(355 + input.rowGap)}" fill="#d4d4d8" font-family="ui-sans-serif, system-ui, sans-serif" font-size="14">Design</text>
  <rect x="72" y="${String(374 + input.rowGap * 2)}" width="362" height="36" rx="10" fill="rgba(255,255,255,0.04)"/>
  <text x="90" y="${String(397 + input.rowGap * 2)}" fill="#d4d4d8" font-family="ui-sans-serif, system-ui, sans-serif" font-size="14">Research</text>
  <rect x="484" y="228" width="428" height="260" rx="16" fill="rgba(255,255,255,0.04)" stroke="rgba(255,255,255,0.1)"/>
  <text x="508" y="264" fill="#f4f4f5" font-family="ui-sans-serif, system-ui, sans-serif" font-size="15" font-weight="600">Panel gutter · ${String(input.panelGutter)}px</text>
  <text x="508" y="302" fill="#a1a1aa" font-family="ui-monospace, SFMono-Regular, monospace" font-size="13">--sidebar-row-gap: ${String(input.rowGap)}px</text>
  <text x="508" y="330" fill="#a1a1aa" font-family="ui-monospace, SFMono-Regular, monospace" font-size="13">--panel-gutter: ${String(input.panelGutter)}px</text>
  <rect x="508" y="362" width="142" height="34" rx="17" fill="#2563eb"/>
  <text x="541" y="384" fill="#ffffff" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" font-weight="600">Verified</text>
</svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

function describePickedElement(
  element: HTMLElement,
  stage: HTMLElement,
): HoveredElement | undefined {
  const stageRect = stage.getBoundingClientRect()
  const rect = element.getBoundingClientRect()
  if (rect.width < 8 || rect.height < 8) return undefined
  const tag = element.tagName.toLowerCase()
  const rawText = (element.textContent ?? "").replace(/\s+/gu, " ").trim()
  const excerpt = rawText.length > 0 ? rawText.slice(0, 48) : undefined
  const customLabel = element.getAttribute("data-browser-pick-label")
  const selector =
    customLabel ??
    (element.id
      ? `${tag}#${element.id}`
      : excerpt !== undefined
        ? `${tag} "${excerpt.slice(0, 28)}"`
        : tag)
  const label =
    customLabel !== null
      ? `${tag} · ${customLabel}`
      : excerpt !== undefined
        ? `${tag} · ${excerpt.slice(0, 32)}`
        : tag
  return {
    label,
    selector,
    excerpt,
    rect: {
      left: Math.max(0, rect.left - stageRect.left),
      top: Math.max(0, rect.top - stageRect.top),
      width: Math.min(stageRect.width, rect.width),
      height: Math.min(stageRect.height, rect.height),
    },
    stageWidth: stageRect.width,
    stageHeight: stageRect.height,
  }
}

type AgentStep = {
  readonly delayMs: number
  readonly status: string
  readonly cursor: AgentCursorState
  readonly apply: () => void
}

export function BrowserPreviewHost({
  target,
  thread,
  defaultThreadOpen,
  origin,
  onOpenExternal,
  onAttachScreenshot,
  onAddElementComment,
  onClose,
}: {
  readonly target: BrowserPreviewTarget
  readonly thread?: DocumentPreviewThread
  readonly defaultThreadOpen?: boolean
  readonly origin?: HTMLElement
  readonly onOpenExternal?: () => void
  readonly onAttachScreenshot?: (attachment: SpaceThreadAttachment) => void
  readonly onAddElementComment?: (entry: BrowserElementComment) => void
  readonly onClose: () => void
}) {
  const baseOrigin = (() => {
    const candidate = target.view.url ?? `http://${target.view.listens}`
    try {
      return new URL(candidate).origin
    } catch {
      return `http://localhost:${String(target.port.port)}`
    }
  })()

  const initialUrl = target.view.url ?? `http://${target.view.listens}/`
  const [tabs, setTabs] = useState<ReadonlyArray<BrowserTabState>>(() => [
    {
      id: "tab-1",
      title: titleForUrl(initialUrl, target.title),
      history: [initialUrl],
      index: 0,
      loading: false,
    },
  ])
  const [activeTabId, setActiveTabId] = useState("tab-1")
  const [control, setControl] = useState<BrowserPreviewControlState>({
    mode: "idle",
  })
  const [downloads, setDownloads] = useState<
    ReadonlyArray<BrowserPreviewDownload>
  >(() => INITIAL_FIXTURE_DOWNLOADS)
  const [picking, setPicking] = useState(false)
  const [hovered, setHovered] = useState<HoveredElement>()
  const [commentTarget, setCommentTarget] =
    useState<BrowserPreviewCommentTarget>()
  const [agentCursor, setAgentCursor] = useState<AgentCursorState>()
  const [rowGap, setRowGap] = useState<6 | 10>(6)
  const [panelGutter, setPanelGutter] = useState<12 | 16>(12)
  const [componentFilter, setComponentFilter] = useState("")
  const [selectedDevice, setSelectedDevice] = useState<
    "desktop" | "tablet" | "mobile"
  >("desktop")
  const [checkedItems, setCheckedItems] = useState<ReadonlySet<string>>(
    () => new Set(["gutter", "rows"]),
  )
  const [reloadCount, setReloadCount] = useState(0)

  const stageRef = useRef<HTMLDivElement | null>(null)
  const timersRef = useRef(new Set<ReturnType<typeof setTimeout>>())
  const pausedStepRef = useRef<number | undefined>(undefined)
  const nextTabNumberRef = useRef(2)
  const nextCaptureNumberRef = useRef(1)

  const clearTimers = useCallback(() => {
    for (const timer of timersRef.current) clearTimeout(timer)
    timersRef.current.clear()
  }, [])

  const schedule = useCallback((delayMs: number, fn: () => void) => {
    const timer = setTimeout(() => {
      timersRef.current.delete(timer)
      fn()
    }, delayMs)
    timersRef.current.add(timer)
  }, [])

  const cleanupRef = useCallback(
    (element: HTMLSpanElement | null) => {
      if (element !== null) return undefined
      clearTimers()
      return undefined
    },
    [clearTimers],
  )

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0]
  const currentUrl = activeTab
    ? (activeTab.history[activeTab.index] ?? initialUrl)
    : initialUrl

  const navigateActiveTab = useCallback(
    (nextRawUrl: string) => {
      const normalized = normalizeUrl(nextRawUrl, baseOrigin)
      setCommentTarget(undefined)
      setHovered(undefined)
      setTabs((current) =>
        current.map((tab) => {
          if (tab.id !== activeTabId) return tab
          const currentEntry = tab.history[tab.index]
          if (currentEntry === normalized) return tab
          const nextHistory = [
            ...tab.history.slice(0, tab.index + 1),
            normalized,
          ]
          return {
            ...tab,
            title: titleForUrl(normalized, target.title),
            history: nextHistory,
            index: nextHistory.length - 1,
            loading: false,
          }
        }),
      )
    },
    [activeTabId, baseOrigin, target.title],
  )

  const handleBack = useCallback(() => {
    setCommentTarget(undefined)
    setTabs((current) =>
      current.map((tab) => {
        if (tab.id !== activeTabId || tab.index <= 0) return tab
        const nextIndex = tab.index - 1
        const nextUrl = tab.history[nextIndex] ?? initialUrl
        return {
          ...tab,
          title: titleForUrl(nextUrl, target.title),
          index: nextIndex,
        }
      }),
    )
  }, [activeTabId, initialUrl, target.title])

  const handleForward = useCallback(() => {
    setCommentTarget(undefined)
    setTabs((current) =>
      current.map((tab) => {
        if (tab.id !== activeTabId || tab.index >= tab.history.length - 1) {
          return tab
        }
        const nextIndex = tab.index + 1
        const nextUrl = tab.history[nextIndex] ?? initialUrl
        return {
          ...tab,
          title: titleForUrl(nextUrl, target.title),
          index: nextIndex,
        }
      }),
    )
  }, [activeTabId, initialUrl, target.title])

  const handleReload = useCallback(() => {
    setTabs((current) =>
      current.map((tab) =>
        tab.id === activeTabId ? { ...tab, loading: true } : tab,
      ),
    )
    setReloadCount((count) => count + 1)
    schedule(260, () => {
      setTabs((current) =>
        current.map((tab) =>
          tab.id === activeTabId ? { ...tab, loading: false } : tab,
        ),
      )
    })
  }, [activeTabId, schedule])

  const handleNewTab = useCallback(
    (path: FixtureRoute = "/tokens") => {
      const id = `tab-${String(nextTabNumberRef.current)}`
      nextTabNumberRef.current += 1
      const url = `${baseOrigin}${path === "/" ? "/" : path}`
      setCommentTarget(undefined)
      setTabs((current) => [
        ...current,
        {
          id,
          title: titleForUrl(url, target.title),
          history: [url],
          index: 0,
          loading: false,
        },
      ])
      setActiveTabId(id)
    },
    [baseOrigin, target.title],
  )

  const handleCloseTab = useCallback(
    (tabId: string) => {
      setTabs((current) => {
        if (current.length <= 1) return current
        const removedIndex = current.findIndex((tab) => tab.id === tabId)
        const remaining = current.filter((tab) => tab.id !== tabId)
        if (tabId === activeTabId) {
          const fallback =
            remaining[Math.min(removedIndex, remaining.length - 1)] ??
            remaining[0]
          if (fallback) setActiveTabId(fallback.id)
        }
        return remaining
      })
    },
    [activeTabId],
  )

  const runAgentFromStep = useCallback(
    (startIndex: number) => {
      clearTimers()
      setPicking(false)
      setHovered(undefined)
      setCommentTarget(undefined)
      pausedStepRef.current = startIndex
      const steps: ReadonlyArray<AgentStep> = [
        {
          delayMs: 350,
          status: "Agent is opening Spacing Tokens",
          cursor: { x: 26, y: 12, clicking: true, label: "Agent" },
          apply: () => navigateActiveTab(`${baseOrigin}/tokens`),
        },
        {
          delayMs: 1450,
          status: "Agent is comparing 6px row spacing",
          cursor: { x: 42, y: 42, clicking: true, label: "Agent" },
          apply: () => setRowGap((current) => (current === 6 ? 10 : 6)),
        },
        {
          delayMs: 2650,
          status: "Agent is verifying component density",
          cursor: { x: 40, y: 12, clicking: true, label: "Agent" },
          apply: () => navigateActiveTab(`${baseOrigin}/components`),
        },
        {
          delayMs: 3900,
          status: "Agent is checking mobile layout",
          cursor: { x: 54, y: 12, clicking: true, label: "Agent" },
          apply: () => {
            navigateActiveTab(`${baseOrigin}/responsive`)
            setSelectedDevice("mobile")
          },
        },
      ]

      const first = steps[startIndex]
      if (first === undefined) {
        setControl({ mode: "idle" })
        setAgentCursor(undefined)
        pausedStepRef.current = undefined
        return
      }

      setControl({ mode: "agent", status: first.status })
      setAgentCursor({ ...first.cursor, clicking: false })

      const offset = first.delayMs - 250
      steps.slice(startIndex).forEach((step, idx) => {
        const absoluteStep = startIndex + idx
        const at = Math.max(250, step.delayMs - offset)
        schedule(at, () => {
          pausedStepRef.current = absoluteStep + 1
          setControl({ mode: "agent", status: step.status })
          setAgentCursor(step.cursor)
          step.apply()
          schedule(280, () => {
            setAgentCursor((current) =>
              current === undefined
                ? undefined
                : { ...current, clicking: false },
            )
          })
        })
      })

      const endAt = Math.max(
        900,
        (steps[steps.length - 1]?.delayMs ?? 3900) - offset + 1150,
      )
      schedule(endAt, () => {
        pausedStepRef.current = undefined
        setAgentCursor(undefined)
        setControl({ mode: "idle" })
      })
    },
    [baseOrigin, clearTimers, navigateActiveTab, schedule],
  )

  const handleTakeControl = useCallback(() => {
    clearTimers()
    setAgentCursor(undefined)
    setControl({
      mode: "user-taken-over",
      status: "You're in control",
    })
  }, [clearTimers])

  const handleResumeAgent = useCallback(() => {
    runAgentFromStep(pausedStepRef.current ?? 0)
  }, [runAgentFromStep])

  const handleTogglePick = useCallback(() => {
    setPicking((active) => {
      if (active) {
        setHovered(undefined)
        setCommentTarget(undefined)
        return false
      }
      return true
    })
  }, [])

  const { route, pathname } = routeOf(currentUrl)

  const handleCaptureScreenshot = useCallback(() => {
    if (onAttachScreenshot === undefined) return
    const captureNumber = nextCaptureNumberRef.current
    nextCaptureNumberRef.current += 1
    const slug = pathname === "/" ? "overview" : pathname.replace(/^\/+/u, "")
    const heading =
      route === "/"
        ? "Desktop shell spacing pass"
        : route === "/tokens"
          ? "Spacing Tokens"
          : route === "/components"
            ? "Components"
            : route === "/responsive"
              ? "Responsive Breakpoints"
              : pathname
    const src = buildFixtureScreenshotDataUrl({
      title: target.title,
      url: currentUrl,
      heading,
      detail: `Captured ${currentUrl} · ${String(rowGap)}px rows · ${String(panelGutter)}px gutter`,
      rowGap,
      panelGutter,
    })
    onAttachScreenshot({
      id: `browser-screenshot-${String(captureNumber)}-${String(Date.now())}`,
      name: `browser-${slug}-${String(captureNumber)}.png`,
      description: `Screenshot of ${currentUrl}`,
      preview: {
        src,
        alt: `Browser screenshot of ${heading} (${currentUrl})`,
      },
    })
  }, [
    currentUrl,
    onAttachScreenshot,
    panelGutter,
    pathname,
    route,
    rowGap,
    target.title,
  ])

  const handleOpenDownload = useCallback((item: BrowserPreviewDownload) => {
    const content =
      item.name === "package.json"
        ? JSON.stringify(
            { name: "outer-shell-preview", version: "0.1.0", private: true },
            null,
            2,
          )
        : `Downloaded from shared browser: ${item.name} (${item.sizeLabel})\n`
    const blob = new Blob([content], { type: "application/octet-stream" })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = item.name
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }, [])

  const handleStageMouseMove = (event: MouseEvent<HTMLDivElement>) => {
    if (!picking || commentTarget !== undefined) return
    const stage = stageRef.current
    const element = event.target
    if (stage === null || !(element instanceof HTMLElement)) return
    if (element === stage) {
      setHovered(undefined)
      return
    }
    setHovered(describePickedElement(element, stage))
  }

  const handleStageClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    if (!picking) return
    event.preventDefault()
    event.stopPropagation()
    const stage = stageRef.current
    const element = event.target
    if (stage === null || !(element instanceof HTMLElement)) return
    const picked = describePickedElement(element, stage)
    if (picked === undefined) return
    setHovered(undefined)
    setCommentTarget({
      id: `pick-${String(Date.now())}`,
      label: picked.label,
      selector: picked.selector,
      excerpt: picked.excerpt,
      rect: picked.rect,
      stageWidth: picked.stageWidth,
      stageHeight: picked.stageHeight,
    })
  }

  const handleSubmitElementComment = useCallback(
    (picked: BrowserPreviewCommentTarget, comment: string) => {
      onAddElementComment?.({
        id: picked.id,
        label: picked.label,
        selector: picked.selector,
        url: currentUrl,
        comment,
      })
      setCommentTarget(undefined)
      setHovered(undefined)
      setPicking(false)
    },
    [currentUrl, onAddElementComment],
  )

  const browserTabs: ReadonlyArray<BrowserPreviewTab> = tabs.map((tab) => ({
    id: tab.id,
    title: tab.title,
    url: tab.history[tab.index] ?? initialUrl,
    loading: tab.loading,
    agentActive: control.mode === "agent" && tab.id === activeTabId,
  }))

  const toggleChecklist = (id: string) => {
    setCheckedItems((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const componentCards = [
    {
      id: "sidebar-row",
      name: "NavigationRow",
      token: `${String(rowGap)}px gap`,
      detail: "Aligned to 12px transcript grid",
      status: "Updated",
    },
    {
      id: "panel-gutter",
      name: "WorkspacePanel",
      token: `${String(panelGutter)}px gutter`,
      detail: "Preserved outer panel margin",
      status: "Locked",
    },
    {
      id: "port-card",
      name: "LinkCard",
      token: "Modal + External",
      detail: "Opens shared live browser on click",
      status: "Ready",
    },
    {
      id: "glass-pill",
      name: "ControlToolbar",
      token: "Glass material",
      detail: "Floating status & Take control handoff",
      status: "Ready",
    },
  ].filter(
    (item) =>
      componentFilter.trim().length === 0 ||
      item.name.toLowerCase().includes(componentFilter.trim().toLowerCase()) ||
      item.detail.toLowerCase().includes(componentFilter.trim().toLowerCase()),
  )

  const surface = (
    <div
      ref={stageRef}
      onPointerDown={() => {
        if (control.mode === "agent") handleTakeControl()
      }}
      onMouseMove={handleStageMouseMove}
      onMouseLeave={() => {
        if (picking && commentTarget === undefined) setHovered(undefined)
      }}
      onClickCapture={handleStageClickCapture}
      style={{
        position: "relative",
        flex: 1,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        overflow: "auto",
        background: "light-dark(#fafaf9, #141518)",
        color: "light-dark(#18181b, #f4f4f5)",
        fontFamily:
          'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        opacity: activeTab?.loading === true ? 0.68 : 1,
        cursor: picking ? "crosshair" : "auto",
        transition: "opacity 160ms ease",
      }}
    >
      <span ref={cleanupRef} hidden />

      {/* Simulated localhost app header */}
      <div
        data-browser-pick-label="App top bar"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          padding: "10px 16px",
          borderBottom:
            "1px solid light-dark(rgba(24,24,27,0.08), rgba(255,255,255,0.08))",
          flexWrap: "nowrap",
          overflowX: "auto",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            data-browser-pick-label="Brand button"
            onClick={() => navigateActiveTab(`${baseOrigin}/`)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              border: 0,
              background: "transparent",
              color: "inherit",
              fontWeight: 650,
              fontSize: 13.5,
              cursor: "pointer",
              padding: 0,
            }}
          >
            <span
              style={{
                width: 20,
                height: 20,
                borderRadius: 6,
                background: "linear-gradient(135deg, #2563eb 0%, #6366f1 100%)",
                display: "inline-grid",
                placeItems: "center",
                color: "#fff",
                fontSize: 11,
                fontWeight: 700,
              }}
            >
              O
            </span>
            {target.title}
          </button>

          <nav
            aria-label="Preview navigation"
            style={{ display: "flex", alignItems: "center", gap: 4 }}
          >
            {(
              [
                ["/", "Overview"],
                ["/tokens", "Spacing Tokens"],
                ["/components", "Components"],
                ["/responsive", "Responsive"],
              ] as const
            ).map(([path, label]) => {
              const active = route === path
              return (
                <button
                  key={path}
                  type="button"
                  data-browser-pick-label={`Nav · ${label}`}
                  onClick={() => navigateActiveTab(`${baseOrigin}${path}`)}
                  style={{
                    border: 0,
                    borderRadius: 999,
                    padding: "5px 10px",
                    fontSize: 12.5,
                    fontWeight: active ? 600 : 500,
                    cursor: "pointer",
                    background: active
                      ? "light-dark(rgba(24,24,27,0.08), rgba(255,255,255,0.11))"
                      : "transparent",
                    color: active
                      ? "inherit"
                      : "light-dark(rgba(24,24,27,0.62), rgba(244,244,245,0.62))",
                  }}
                >
                  {label}
                </button>
              )
            })}
          </nav>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            onClick={() => handleNewTab("/tokens")}
            style={{
              border:
                "1px solid light-dark(rgba(24,24,27,0.12), rgba(255,255,255,0.14))",
              borderRadius: 999,
              padding: "4px 9px",
              fontSize: 11.5,
              fontWeight: 500,
              whiteSpace: "nowrap",
              background: "transparent",
              color: "inherit",
              cursor: "pointer",
            }}
          >
            + 2nd tab
          </button>
          <button
            type="button"
            onClick={() => runAgentFromStep(0)}
            disabled={control.mode === "agent"}
            style={{
              border: 0,
              borderRadius: 999,
              padding: "4px 10px",
              fontSize: 11.5,
              fontWeight: 600,
              whiteSpace: "nowrap",
              background:
                control.mode === "agent"
                  ? "light-dark(rgba(37,99,235,0.14), rgba(99,102,241,0.22))"
                  : "#2563eb",
              color:
                control.mode === "agent"
                  ? "light-dark(#1d4ed8, #a5b4fc)"
                  : "#ffffff",
              cursor: control.mode === "agent" ? "default" : "pointer",
            }}
          >
            {control.mode === "agent" ? "Agent driving…" : "Demo agent"}
          </button>
        </div>
      </div>

      {/* Simulated page body */}
      <div
        style={{
          flex: 1,
          padding: "24px 24px 68px",
          maxWidth: 880,
          width: "100%",
          marginInline: "auto",
          boxSizing: "border-box",
          display: "flex",
          flexDirection: "column",
          gap: 20,
        }}
      >
        {route === "/" ? (
          <>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  letterSpacing: "0.04em",
                  textTransform: "uppercase",
                  color: "light-dark(#2563eb, #818cf8)",
                }}
              >
                Live dev preview · reload #{String(reloadCount + 1)}
              </div>
              <h3
                data-browser-pick-label="Page heading"
                style={{ margin: 0, fontSize: 22, fontWeight: 650 }}
              >
                Desktop shell spacing pass
              </h3>
              <p
                style={{
                  margin: 0,
                  fontSize: 13.5,
                  lineHeight: 1.55,
                  color:
                    "light-dark(rgba(24,24,27,0.68), rgba(244,244,245,0.68))",
                }}
              >
                Interactive localhost preview running inside the shared browser
                modal. Click around, toggle spacing tokens, or press{" "}
                <strong>Demo agent</strong> to preview live co-browsing and
                instant Take control handoff.
              </p>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 12,
              }}
            >
              <div
                data-browser-pick-label="Sidebar row gap card"
                style={{
                  padding: 16,
                  borderRadius: 12,
                  background: "light-dark(#ffffff, rgba(255,255,255,0.04))",
                  border:
                    "1px solid light-dark(rgba(24,24,27,0.08), rgba(255,255,255,0.08))",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                    Sidebar row gap
                  </span>
                  <button
                    type="button"
                    data-browser-pick-label="Row gap toggle"
                    onClick={() =>
                      setRowGap((current) => (current === 6 ? 10 : 6))
                    }
                    style={{
                      border:
                        "1px solid light-dark(rgba(24,24,27,0.14), rgba(255,255,255,0.16))",
                      borderRadius: 999,
                      padding: "2px 9px",
                      fontSize: 11.5,
                      fontWeight: 600,
                      background: "transparent",
                      color: "inherit",
                      cursor: "pointer",
                    }}
                  >
                    {String(rowGap)}px
                  </button>
                </div>
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: rowGap,
                    padding: panelGutter,
                    borderRadius: 10,
                    background:
                      "light-dark(rgba(24,24,27,0.04), rgba(255,255,255,0.04))",
                    transition: "gap 160ms ease, padding 160ms ease",
                  }}
                >
                  {["Main", "Design", "Research", "Planning"].map(
                    (spaceName, idx) => (
                      <div
                        key={spaceName}
                        style={{
                          padding: "6px 10px",
                          borderRadius: 8,
                          fontSize: 12.5,
                          fontWeight: idx === 0 ? 600 : 450,
                          background:
                            idx === 0
                              ? "light-dark(#ffffff, rgba(255,255,255,0.1))"
                              : "transparent",
                          boxShadow:
                            idx === 0 ? "0 1px 2px rgba(0,0,0,0.06)" : "none",
                        }}
                      >
                        {spaceName}
                      </div>
                    ),
                  )}
                </div>
              </div>

              <div
                data-browser-pick-label="Verification checklist card"
                style={{
                  padding: 16,
                  borderRadius: 12,
                  background: "light-dark(#ffffff, rgba(255,255,255,0.04))",
                  border:
                    "1px solid light-dark(rgba(24,24,27,0.08), rgba(255,255,255,0.08))",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                    Verification checklist
                  </span>
                  <span
                    style={{
                      fontSize: 11.5,
                      color:
                        "light-dark(rgba(24,24,27,0.55), rgba(244,244,245,0.55))",
                    }}
                  >
                    {String(checkedItems.size)}/3 done
                  </span>
                </div>
                {(
                  [
                    ["gutter", "Keep 12px outer panel gutter"],
                    ["rows", "Tighten sidebar row gap from 10px to 6px"],
                    ["mobile", "Verify headline contrast at 390px"],
                  ] as const
                ).map(([id, label]) => {
                  const checked = checkedItems.has(id)
                  return (
                    <label
                      key={id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        fontSize: 13,
                        cursor: "pointer",
                        opacity: checked ? 0.72 : 1,
                        textDecoration: checked ? "line-through" : "none",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleChecklist(id)}
                      />
                      {label}
                    </label>
                  )
                })}
              </div>
            </div>
          </>
        ) : route === "/tokens" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <h3 style={{ margin: 0, fontSize: 20, fontWeight: 650 }}>
              Spacing Tokens
            </h3>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 12,
              }}
            >
              <div
                data-browser-pick-label="Sidebar row gap token"
                style={{
                  padding: 16,
                  borderRadius: 12,
                  background: "light-dark(#ffffff, rgba(255,255,255,0.04))",
                  border:
                    "1px solid light-dark(rgba(24,24,27,0.08), rgba(255,255,255,0.08))",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                  --sidebar-row-gap
                </span>
                <div style={{ display: "flex", gap: 8 }}>
                  {([6, 10] as const).map((value) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setRowGap(value)}
                      style={{
                        flex: 1,
                        padding: "7px 10px",
                        borderRadius: 8,
                        border:
                          rowGap === value
                            ? "1.5px solid #2563eb"
                            : "1px solid light-dark(rgba(24,24,27,0.12), rgba(255,255,255,0.12))",
                        background:
                          rowGap === value
                            ? "light-dark(rgba(37,99,235,0.08), rgba(99,102,241,0.18))"
                            : "transparent",
                        color: "inherit",
                        fontWeight: 600,
                        fontSize: 12.5,
                        cursor: "pointer",
                      }}
                    >
                      {String(value)}px {value === 6 ? "(new)" : "(prev)"}
                    </button>
                  ))}
                </div>
              </div>

              <div
                data-browser-pick-label="Panel gutter token"
                style={{
                  padding: 16,
                  borderRadius: 12,
                  background: "light-dark(#ffffff, rgba(255,255,255,0.04))",
                  border:
                    "1px solid light-dark(rgba(24,24,27,0.08), rgba(255,255,255,0.08))",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                  --panel-gutter
                </span>
                <div style={{ display: "flex", gap: 8 }}>
                  {([12, 16] as const).map((value) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setPanelGutter(value)}
                      style={{
                        flex: 1,
                        padding: "7px 10px",
                        borderRadius: 8,
                        border:
                          panelGutter === value
                            ? "1.5px solid #2563eb"
                            : "1px solid light-dark(rgba(24,24,27,0.12), rgba(255,255,255,0.12))",
                        background:
                          panelGutter === value
                            ? "light-dark(rgba(37,99,235,0.08), rgba(99,102,241,0.18))"
                            : "transparent",
                        color: "inherit",
                        fontWeight: 600,
                        fontSize: 12.5,
                        cursor: "pointer",
                      }}
                    >
                      {String(value)}px
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        ) : route === "/components" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
                flexWrap: "wrap",
              }}
            >
              <h3 style={{ margin: 0, fontSize: 20, fontWeight: 650 }}>
                Components
              </h3>
              <input
                type="search"
                placeholder="Filter components…"
                value={componentFilter}
                onChange={(event) =>
                  setComponentFilter(event.currentTarget.value)
                }
                style={{
                  height: 30,
                  paddingInline: 12,
                  borderRadius: 999,
                  border:
                    "1px solid light-dark(rgba(24,24,27,0.14), rgba(255,255,255,0.16))",
                  background: "light-dark(#ffffff, rgba(255,255,255,0.06))",
                  color: "inherit",
                  fontSize: 12.5,
                  outline: "none",
                }}
              />
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 10,
              }}
            >
              {componentCards.map((card) => (
                <div
                  key={card.id}
                  data-browser-pick-label={card.name}
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    background: "light-dark(#ffffff, rgba(255,255,255,0.04))",
                    border:
                      "1px solid light-dark(rgba(24,24,27,0.08), rgba(255,255,255,0.08))",
                    display: "flex",
                    flexDirection: "column",
                    gap: 4,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <strong style={{ fontSize: 13.5 }}>{card.name}</strong>
                    <span
                      style={{
                        fontSize: 11,
                        padding: "2px 7px",
                        borderRadius: 999,
                        background:
                          "light-dark(rgba(37,99,235,0.09), rgba(99,102,241,0.18))",
                        color: "light-dark(#1d4ed8, #a5b4fc)",
                        fontWeight: 600,
                      }}
                    >
                      {card.status}
                    </span>
                  </div>
                  <span
                    style={{
                      fontSize: 12,
                      color:
                        "light-dark(rgba(24,24,27,0.58), rgba(244,244,245,0.58))",
                    }}
                  >
                    {card.detail}
                  </span>
                  <span
                    style={{
                      marginTop: 6,
                      fontSize: 11.5,
                      fontFamily: "ui-monospace, SFMono-Regular, monospace",
                      opacity: 0.72,
                    }}
                  >
                    {card.token}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : route === "/responsive" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <h3 style={{ margin: 0, fontSize: 20, fontWeight: 650 }}>
                Responsive Breakpoints
              </h3>
              <div style={{ display: "flex", gap: 6 }}>
                {(["desktop", "tablet", "mobile"] as const).map((device) => (
                  <button
                    key={device}
                    type="button"
                    onClick={() => setSelectedDevice(device)}
                    style={{
                      border:
                        selectedDevice === device
                          ? "1.5px solid #2563eb"
                          : "1px solid light-dark(rgba(24,24,27,0.12), rgba(255,255,255,0.14))",
                      borderRadius: 999,
                      padding: "4px 10px",
                      fontSize: 12,
                      fontWeight: 600,
                      textTransform: "capitalize",
                      background:
                        selectedDevice === device
                          ? "light-dark(rgba(37,99,235,0.08), rgba(99,102,241,0.18))"
                          : "transparent",
                      color: "inherit",
                      cursor: "pointer",
                    }}
                  >
                    {device}
                  </button>
                ))}
              </div>
            </div>

            <div
              data-browser-pick-label="Breakpoint preview card"
              style={{
                marginInline: "auto",
                width:
                  selectedDevice === "mobile"
                    ? 340
                    : selectedDevice === "tablet"
                      ? 540
                      : "100%",
                maxWidth: "100%",
                padding: 18,
                borderRadius: 14,
                background: "light-dark(#ffffff, rgba(255,255,255,0.04))",
                border:
                  "1px solid light-dark(rgba(24,24,27,0.1), rgba(255,255,255,0.1))",
                transition: "width 200ms cubic-bezier(0.2, 0, 0, 1)",
              }}
            >
              <div
                style={{
                  fontSize: 12,
                  color:
                    "light-dark(rgba(24,24,27,0.55), rgba(244,244,245,0.55))",
                  marginBottom: 8,
                }}
              >
                {selectedDevice === "mobile"
                  ? "390 × 844 · Compact single column"
                  : selectedDevice === "tablet"
                    ? "768 × 1024 · Collapsible rail"
                    : "1440 × 900 · Full desktop grid"}
              </div>
              <div style={{ fontSize: 16, fontWeight: 650, marginBottom: 6 }}>
                Headline contrast verified
              </div>
              <p
                style={{
                  margin: 0,
                  fontSize: 13,
                  lineHeight: 1.5,
                  color:
                    "light-dark(rgba(24,24,27,0.68), rgba(244,244,245,0.68))",
                }}
              >
                {`Sidebar row gap is locked to ${String(rowGap)}px and panel gutter stays at ${String(panelGutter)}px across breakpoints.`}
              </p>
            </div>
          </div>
        ) : (
          <div
            style={{
              padding: "36px 20px",
              textAlign: "center",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 10,
            }}
          >
            <strong style={{ fontSize: 16 }}>
              Navigated to <code>{pathname}</code>
            </strong>
            <span
              style={{
                fontSize: 13,
                color:
                  "light-dark(rgba(24,24,27,0.62), rgba(244,244,245,0.62))",
              }}
            >
              Showing {currentUrl} inside the shared fixture browser.
            </span>
            <button
              type="button"
              onClick={() => navigateActiveTab(`${baseOrigin}/`)}
              style={{
                border:
                  "1px solid light-dark(rgba(24,24,27,0.14), rgba(255,255,255,0.16))",
                borderRadius: 999,
                padding: "5px 12px",
                fontSize: 12.5,
                fontWeight: 500,
                background: "transparent",
                color: "inherit",
                cursor: "pointer",
              }}
            >
              Back to Overview
            </button>
          </div>
        )}
      </div>

      {/* Live hover highlight box while picking an element */}
      {picking && hovered !== undefined && commentTarget === undefined ? (
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            left: hovered.rect.left,
            top: hovered.rect.top,
            width: hovered.rect.width,
            height: hovered.rect.height,
            borderRadius: 8,
            border: "2px solid #3b82f6",
            background: "rgba(59, 130, 246, 0.14)",
            pointerEvents: "none",
            boxSizing: "border-box",
            zIndex: 4,
            transition:
              "left 70ms ease, top 70ms ease, width 70ms ease, height 70ms ease",
          }}
        >
          <span
            style={{
              position: "absolute",
              left: 0,
              top: hovered.rect.top > 28 ? -24 : hovered.rect.height + 4,
              padding: "2px 7px",
              borderRadius: 6,
              background: "#2563eb",
              color: "#ffffff",
              fontSize: 10.5,
              fontFamily: "ui-monospace, SFMono-Regular, monospace",
              whiteSpace: "nowrap",
              boxShadow: "0 2px 8px rgba(0,0,0,0.22)",
            }}
          >
            {hovered.label}
          </span>
        </div>
      ) : null}

      {/* Simulated animated agent pointer while co-browsing */}
      {agentCursor !== undefined ? (
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            left: `${String(agentCursor.x)}%`,
            top: `${String(agentCursor.y)}%`,
            pointerEvents: "none",
            zIndex: 5,
            transition:
              "left 520ms cubic-bezier(0.22, 1, 0.36, 1), top 520ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
        >
          <div
            style={{
              position: "relative",
              transform: agentCursor.clicking ? "scale(0.88)" : "scale(1)",
              transition: "transform 140ms ease",
            }}
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
              <path
                d="M3.5 2.5L16 10.2L10.4 11.4L7.8 16.5L3.5 2.5Z"
                fill="#2563eb"
                stroke="#ffffff"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
            </svg>
            <span
              style={{
                position: "absolute",
                left: 16,
                top: 12,
                padding: "2px 7px",
                borderRadius: 999,
                background: "#2563eb",
                color: "#ffffff",
                fontSize: 10.5,
                fontWeight: 600,
                whiteSpace: "nowrap",
                boxShadow: "0 2px 8px rgba(0,0,0,0.22)",
              }}
            >
              {agentCursor.label}
            </span>
          </div>
        </div>
      ) : null}
    </div>
  )

  return (
    <BrowserPreview
      title={target.title}
      url={currentUrl}
      placeLabel={placeLabelFor(target.port)}
      canGoBack={(activeTab?.index ?? 0) > 0}
      canGoForward={
        activeTab !== undefined &&
        activeTab.index < activeTab.history.length - 1
      }
      loading={activeTab?.loading === true}
      tabs={browserTabs}
      activeTabId={activeTabId}
      control={control}
      downloads={downloads}
      picking={picking}
      commentTarget={commentTarget}
      surface={surface}
      thread={thread}
      defaultThreadOpen={defaultThreadOpen}
      origin={origin}
      onNavigate={navigateActiveTab}
      onBack={handleBack}
      onForward={handleForward}
      onReload={handleReload}
      onSelectTab={setActiveTabId}
      onCloseTab={handleCloseTab}
      onNewTab={() => handleNewTab("/tokens")}
      onTakeControl={handleTakeControl}
      onResumeAgent={handleResumeAgent}
      onOpenDownload={handleOpenDownload}
      onRemoveDownload={(id) =>
        setDownloads((current) => current.filter((item) => item.id !== id))
      }
      onClearDownloads={() => setDownloads([])}
      onTogglePick={handleTogglePick}
      onSubmitElementComment={handleSubmitElementComment}
      onCancelElementComment={() => setCommentTarget(undefined)}
      onCaptureScreenshot={
        onAttachScreenshot !== undefined ? handleCaptureScreenshot : undefined
      }
      onOpenExternal={onOpenExternal}
      onClose={onClose}
    />
  )
}
