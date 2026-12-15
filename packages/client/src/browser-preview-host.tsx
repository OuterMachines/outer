import { useAction, useResource } from "@outer/constellation/react-dom"
import type {
  ServedPortRef,
  ServedPortView,
} from "@outer/gate/contracts/served-port"
import {
  BrowserPreview,
  type BrowserPreviewCommentTarget,
  type BrowserPreviewDownload,
  type BrowserPreviewTab,
  type DocumentPreviewThread,
} from "@outer/ui-react"
import { Effect, Option, Schema } from "effect"
import { useCallback, useRef, useState } from "react"
import {
  rememberAttachedBlob,
  withImageDimensions,
} from "#internal/attachment-blobs"
import {
  DESKTOP_BROWSER_PREVIEW_CANCEL_PICK_CHANNEL,
  DESKTOP_BROWSER_PREVIEW_PICK_CHANNEL,
  DESKTOP_BROWSER_PREVIEW_POINTER_DOWN_CHANNEL,
  DESKTOP_BROWSER_PREVIEW_START_PICK_CHANNEL,
  DesktopBrowserPreviewPickMessageSchema,
  type DesktopBrowserPreviewBridge,
  type DesktopBrowserPreviewDownloadEvent,
} from "#internal/desktop-browser-preview-ipc"
import { installedDesktopShellBridge } from "#internal/desktop-shell-bridge"
import {
  SpaceServedPortResolveAction,
  SpaceServedPortResource,
} from "#internal/space-thread"
import type { SpaceThreadAttachment } from "#internal/space-thread-contract"

declare global {
  interface HTMLWebViewElement extends HTMLElement {
    src: string
    partition: string
    webpreferences: string
    readonly getWebContentsId: () => number
    readonly getURL: () => string
    readonly getTitle: () => string
    readonly canGoBack: () => boolean
    readonly canGoForward: () => boolean
    readonly goBack: () => void
    readonly goForward: () => void
    readonly reload: () => void
    readonly loadURL: (url: string) => Promise<void>
    readonly send: (channel: string) => void
  }

  interface HTMLElementTagNameMap {
    webview: HTMLWebViewElement
  }
}

type DesktopWebviewElement = HTMLWebViewElement

export type BrowserPreviewTarget =
  | {
      readonly kind: "port"
      readonly title: string
      readonly port: ServedPortRef
      readonly view: ServedPortView
    }
  | {
      readonly kind: "web"
      readonly title: string
      readonly url: string
    }

export type BrowserElementComment = {
  readonly id: string
  readonly label: string
  readonly selector: string
  readonly url: string
  readonly comment: string
}

type BrowserTabState = {
  readonly id: string
  readonly title: string
  readonly initialUrl: string
  readonly url: string
  readonly history: ReadonlyArray<string>
  readonly index: number
  readonly reloadNonce: number
  readonly loading: boolean
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  readonly errorMessage: string | undefined
}

const decodeNavigateEvent = Schema.decodeUnknownOption(
  Schema.Struct({ url: Schema.String }),
)
const decodeInPageNavigateEvent = Schema.decodeUnknownOption(
  Schema.Struct({
    url: Schema.String,
    isMainFrame: Schema.optional(Schema.Boolean),
  }),
)
const decodeTitleEvent = Schema.decodeUnknownOption(
  Schema.Struct({ title: Schema.String }),
)
const decodeFailLoadEvent = Schema.decodeUnknownOption(
  Schema.Struct({
    errorCode: Schema.Number,
    errorDescription: Schema.String,
    isMainFrame: Schema.optional(Schema.Boolean),
  }),
)
const decodeRenderProcessGoneEvent = Schema.decodeUnknownOption(
  Schema.Struct({
    details: Schema.optional(
      Schema.Struct({
        reason: Schema.optional(Schema.String),
      }),
    ),
  }),
)
const decodePickIpcEvent = Schema.decodeUnknownOption(
  Schema.Struct({
    channel: Schema.Literal(DESKTOP_BROWSER_PREVIEW_PICK_CHANNEL),
    args: Schema.Tuple([DesktopBrowserPreviewPickMessageSchema]),
  }),
)
const decodePointerDownIpcEvent = Schema.decodeUnknownOption(
  Schema.Struct({
    channel: Schema.Literal(DESKTOP_BROWSER_PREVIEW_POINTER_DOWN_CHANNEL),
  }),
)

const ERR_ABORTED = -3

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null
  const trimmed = raw.trim()
  if (trimmed.length === 0 || !URL.canParse(trimmed)) return null
  const parsed = new URL(trimmed)
  return parsed.protocol === "http:" || parsed.protocol === "https:"
    ? parsed.toString()
    : null
}

function hasOneUseTicket(url: string | null): boolean {
  if (url === null || !URL.canParse(url)) return false
  return new URL(url).searchParams.has("outer-port-ticket")
}

function normalizeUrl(
  raw: string,
  baseOrigin: string,
  defaultScheme: "http" | "https" = "http",
): string | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return safeHttpUrl(baseOrigin)
  if (/^localhost(?::\d+)?(?:\/.*)?$/iu.test(trimmed)) {
    return safeHttpUrl(`http://${trimmed}`)
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/.*)?$/iu.test(trimmed)) {
    return safeHttpUrl(`http://${trimmed}`)
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(trimmed)) {
    return safeHttpUrl(trimmed)
  }
  if (trimmed.startsWith("/")) {
    return baseOrigin.length > 0 ? safeHttpUrl(`${baseOrigin}${trimmed}`) : null
  }
  if (
    /^(?:[a-z0-9-]+\.)+[a-z0-9-]+(?::\d+)?(?:\/.*)?$/iu.test(trimmed) ||
    /^[a-z0-9-]+:\d+(?:\/.*)?$/iu.test(trimmed)
  ) {
    return safeHttpUrl(`${defaultScheme}://${trimmed}`)
  }
  return baseOrigin.length > 0
    ? safeHttpUrl(`${baseOrigin}/${trimmed.replace(/^\/+/u, "")}`)
    : null
}

function hostLabelFor(url: string | null | undefined): string | undefined {
  if (url === null || url === undefined || !URL.canParse(url)) return undefined
  const parsed = new URL(url)
  return parsed.host || parsed.hostname || undefined
}

function titleForUrl(url: string, fallback: string): string {
  if (!URL.canParse(url)) return fallback
  const parsed = new URL(url)
  const segment = parsed.pathname.split("/").filter(Boolean).at(-1)
  return segment ? `${segment} — ${fallback}` : fallback
}

function placeLabelFor(port: ServedPortRef): string {
  if (port.placeId === "local-computer") return `Mac · :${String(port.port)}`
  return `${port.placeId} · :${String(port.port)}`
}

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`
  if (bytes >= 1_000) return `${String(Math.round(bytes / 1_000))} KB`
  return `${String(bytes)} B`
}

function formatDownloadSize(event: DesktopBrowserPreviewDownloadEvent): string {
  if (event.state === "progressing") {
    return event.sizeBytes > 0
      ? `${formatBytes(event.sizeBytes)} · Downloading…`
      : "Downloading…"
  }
  if (event.state === "interrupted") {
    return event.sizeBytes > 0
      ? `${formatBytes(event.sizeBytes)} · Failed`
      : "Failed"
  }
  return formatBytes(event.sizeBytes)
}

function makeTab(
  id: string,
  url: string,
  fallbackTitle: string,
): BrowserTabState {
  return {
    id,
    title: titleForUrl(url, fallbackTitle),
    initialUrl: url,
    url,
    history: [url],
    index: 0,
    reloadNonce: 0,
    loading: true,
    canGoBack: false,
    canGoForward: false,
    errorMessage: undefined,
  }
}

type DesktopWebviewHandle = {
  readonly element: () => DesktopWebviewElement | null
  readonly isReady: () => boolean
  readonly navigate: (url: string) => void
  readonly goBack: () => void
  readonly goForward: () => void
  readonly reload: () => void
  readonly setPicking: (picking: boolean) => void
}

function DesktopWebviewPane({
  tab,
  active,
  picking,
  bridge,
  onRegister,
  onUpdateTab,
  onPicked,
  onCancelPick,
  onGuestPointerDown,
}: {
  readonly tab: BrowserTabState
  readonly active: boolean
  readonly picking: boolean
  readonly bridge: DesktopBrowserPreviewBridge
  readonly onRegister: (
    tabId: string,
    handle: DesktopWebviewHandle | null,
  ) => void
  readonly onUpdateTab: (
    tabId: string,
    update: (current: BrowserTabState) => BrowserTabState,
  ) => void
  readonly onPicked: (target: BrowserPreviewCommentTarget) => void
  readonly onCancelPick: () => void
  readonly onGuestPointerDown: () => void
}) {
  const webviewRef = useRef<DesktopWebviewElement | null>(null)
  const readyRef = useRef(false)
  const pendingUrlRef = useRef<string | null>(null)
  const pickingRef = useRef(picking && active)

  const syncPickingToGuest = useCallback((shouldPick: boolean) => {
    const view = webviewRef.current
    if (view === null || !readyRef.current) return
    try {
      view.send(
        shouldPick
          ? DESKTOP_BROWSER_PREVIEW_START_PICK_CHANNEL
          : DESKTOP_BROWSER_PREVIEW_CANCEL_PICK_CHANNEL,
      )
    } catch {
      return
    }
  }, [])

  const syncPickingRef = useCallback(
    (element: HTMLSpanElement | null) => {
      if (element === null) return
      const shouldPick = picking && active
      pickingRef.current = shouldPick
      syncPickingToGuest(shouldPick)
    },
    [active, picking, syncPickingToGuest],
  )

  const [mountUrl] = useState(() =>
    tab.reloadNonce > 0 ? tab.url : tab.initialUrl,
  )

  const attachWebview = useCallback(
    (container: HTMLDivElement | null) => {
      if (container === null) return undefined
      const view = document.createElement("webview")
      view.setAttribute("allowpopups", "true")
      view.setAttribute("partition", bridge.partition)
      view.setAttribute("webpreferences", bridge.webPreferences)
      view.setAttribute("src", mountUrl)
      view.style.display = "inline-flex"
      view.style.width = "100%"
      view.style.height = "100%"
      view.style.minWidth = "0"
      view.style.minHeight = "0"
      view.style.border = "0"
      view.style.background = "#ffffff"
      view.style.flex = "1"
      webviewRef.current = view

      const handle: DesktopWebviewHandle = {
        element: () => webviewRef.current,
        isReady: () => readyRef.current,
        navigate: (nextUrl) => {
          const current = webviewRef.current
          if (current === null || !readyRef.current) {
            pendingUrlRef.current = nextUrl
            return
          }
          pendingUrlRef.current = null
          void current.loadURL(nextUrl).catch(() => undefined)
        },
        goBack: () => {
          const current = webviewRef.current
          if (current === null || !readyRef.current) return
          try {
            if (current.canGoBack()) current.goBack()
          } catch {
            return
          }
        },
        goForward: () => {
          const current = webviewRef.current
          if (current === null || !readyRef.current) return
          try {
            if (current.canGoForward()) current.goForward()
          } catch {
            return
          }
        },
        reload: () => {
          const current = webviewRef.current
          if (current === null || !readyRef.current) return
          try {
            current.reload()
          } catch {
            return
          }
        },
        setPicking: (shouldPick) => {
          pickingRef.current = shouldPick
          syncPickingToGuest(shouldPick)
        },
      }
      onRegister(tab.id, handle)

      const readNavState = () => {
        try {
          return {
            url: safeHttpUrl(view.getURL()),
            canGoBack: view.canGoBack(),
            canGoForward: view.canGoForward(),
          }
        } catch {
          return undefined
        }
      }

      const handleDomReady = () => {
        readyRef.current = true
        const pending = pendingUrlRef.current
        if (pending !== null) {
          pendingUrlRef.current = null
          void view.loadURL(pending).catch(() => undefined)
        }
        if (pickingRef.current) {
          syncPickingToGuest(true)
        }
        const nav = readNavState()
        if (nav !== undefined) {
          onUpdateTab(tab.id, (current) => ({
            ...current,
            url: nav.url ?? current.url,
            canGoBack: nav.canGoBack,
            canGoForward: nav.canGoForward,
          }))
        }
      }

      const handleStartLoading = () => {
        onUpdateTab(tab.id, (current) => ({
          ...current,
          loading: true,
          errorMessage: undefined,
        }))
      }

      const handleStopLoading = () => {
        const nav = readNavState()
        onUpdateTab(tab.id, (current) => ({
          ...current,
          loading: false,
          url: nav?.url ?? current.url,
          canGoBack: nav?.canGoBack ?? current.canGoBack,
          canGoForward: nav?.canGoForward ?? current.canGoForward,
        }))
      }

      const handleNavigate = (event: Event) => {
        const decoded = decodeNavigateEvent(event)
        const nextUrl = Option.isSome(decoded)
          ? safeHttpUrl(decoded.value.url)
          : null
        const nav = readNavState()
        onUpdateTab(tab.id, (current) => ({
          ...current,
          url: nextUrl ?? nav?.url ?? current.url,
          canGoBack: nav?.canGoBack ?? current.canGoBack,
          canGoForward: nav?.canGoForward ?? current.canGoForward,
          errorMessage: undefined,
        }))
      }

      const handleNavigateInPage = (event: Event) => {
        const decoded = decodeInPageNavigateEvent(event)
        if (Option.isNone(decoded) || decoded.value.isMainFrame === false)
          return
        const nextUrl = safeHttpUrl(decoded.value.url)
        const nav = readNavState()
        onUpdateTab(tab.id, (current) => ({
          ...current,
          url: nextUrl ?? nav?.url ?? current.url,
          canGoBack: nav?.canGoBack ?? current.canGoBack,
          canGoForward: nav?.canGoForward ?? current.canGoForward,
        }))
      }

      const handleTitleUpdated = (event: Event) => {
        const decoded = decodeTitleEvent(event)
        if (Option.isNone(decoded)) return
        const trimmed = decoded.value.title.trim()
        if (trimmed.length === 0) return
        onUpdateTab(tab.id, (current) => ({
          ...current,
          title: trimmed,
        }))
      }

      const handleFailLoad = (event: Event) => {
        const decoded = decodeFailLoadEvent(event)
        if (Option.isNone(decoded)) return
        if (decoded.value.isMainFrame === false) return
        if (decoded.value.errorCode === ERR_ABORTED) return
        onUpdateTab(tab.id, (current) => ({
          ...current,
          loading: false,
          errorMessage:
            decoded.value.errorDescription || "Page failed to load.",
        }))
      }

      const handleRenderProcessGone = (event: Event) => {
        if (webviewRef.current !== view) return
        const decoded = decodeRenderProcessGoneEvent(event)
        const reason = Option.isSome(decoded)
          ? decoded.value.details?.reason
          : undefined
        if (reason === "clean-exit") return
        readyRef.current = false
        onUpdateTab(tab.id, (current) => ({
          ...current,
          loading: false,
          errorMessage:
            reason === "oom"
              ? "This page ran out of memory."
              : "This page stopped unexpectedly.",
        }))
      }

      const handleIpcMessage = (event: Event) => {
        if (Option.isSome(decodePointerDownIpcEvent(event))) {
          onGuestPointerDown()
          return
        }
        const pick = decodePickIpcEvent(event)
        if (Option.isNone(pick)) return
        const message = pick.value.args[0]
        if (message.cancelled) {
          onCancelPick()
          return
        }
        const picked = message.picked
        const target: BrowserPreviewCommentTarget =
          picked.excerpt === undefined
            ? {
                id: `pick-${String(Date.now())}`,
                label: picked.label,
                selector: picked.selector,
                rect: picked.rect,
                stageWidth: picked.stageWidth,
                stageHeight: picked.stageHeight,
              }
            : {
                id: `pick-${String(Date.now())}`,
                label: picked.label,
                selector: picked.selector,
                excerpt: picked.excerpt,
                rect: picked.rect,
                stageWidth: picked.stageWidth,
                stageHeight: picked.stageHeight,
              }
        onPicked(target)
      }

      view.addEventListener("dom-ready", handleDomReady)
      view.addEventListener("did-start-loading", handleStartLoading)
      view.addEventListener("did-stop-loading", handleStopLoading)
      view.addEventListener("did-navigate", handleNavigate)
      view.addEventListener("did-navigate-in-page", handleNavigateInPage)
      view.addEventListener("page-title-updated", handleTitleUpdated)
      view.addEventListener("did-fail-load", handleFailLoad)
      view.addEventListener("render-process-gone", handleRenderProcessGone)
      view.addEventListener("ipc-message", handleIpcMessage)
      container.appendChild(view)

      return () => {
        readyRef.current = false
        if (webviewRef.current === view) webviewRef.current = null
        onRegister(tab.id, null)
        view.removeEventListener("dom-ready", handleDomReady)
        view.removeEventListener("did-start-loading", handleStartLoading)
        view.removeEventListener("did-stop-loading", handleStopLoading)
        view.removeEventListener("did-navigate", handleNavigate)
        view.removeEventListener("did-navigate-in-page", handleNavigateInPage)
        view.removeEventListener("page-title-updated", handleTitleUpdated)
        view.removeEventListener("did-fail-load", handleFailLoad)
        view.removeEventListener("render-process-gone", handleRenderProcessGone)
        view.removeEventListener("ipc-message", handleIpcMessage)
        view.remove()
      }
    },
    [
      bridge.partition,
      bridge.webPreferences,
      mountUrl,
      onCancelPick,
      onGuestPointerDown,
      onPicked,
      onRegister,
      onUpdateTab,
      syncPickingToGuest,
      tab.id,
    ],
  )

  return (
    <div
      ref={attachWebview}
      style={{
        position: "absolute",
        inset: 0,
        display: "flex",
        contain: "strict",
        transform: "translateZ(0)",
        visibility: active ? "visible" : "hidden",
        pointerEvents: active ? "auto" : "none",
        zIndex: active ? 1 : 0,
      }}
    >
      <span ref={syncPickingRef} hidden />
    </div>
  )
}

export interface BrowserPreviewHostProps {
  readonly target: BrowserPreviewTarget
  readonly thread?: DocumentPreviewThread
  readonly defaultThreadOpen?: boolean
  readonly origin?: HTMLElement
  readonly onOpenExternal?: () => void
  readonly onAttachScreenshot?: (attachment: SpaceThreadAttachment) => void
  readonly onAddElementComment?: (entry: BrowserElementComment) => void
  readonly onClose: () => void
}

export function BrowserPreviewHost({
  target,
  ...rest
}: BrowserPreviewHostProps) {
  if (target.kind === "web") {
    return <WebBrowserPreviewHost target={target} {...rest} />
  }
  return <PortBrowserPreviewHost target={target} {...rest} />
}

function PortBrowserPreviewHost({
  target,
  ...rest
}: Omit<BrowserPreviewHostProps, "target"> & {
  readonly target: Extract<BrowserPreviewTarget, { readonly kind: "port" }>
}) {
  const desktopPreview = installedDesktopShellBridge()?.browserPreview
  const livePortState = useResource(SpaceServedPortResource, target.port)
  const resolvePort = useAction(SpaceServedPortResolveAction)
  const portKey = `${target.port.taskId}:${target.port.placeId}:${String(target.port.port)}`
  const initialSafeUrl = safeHttpUrl(target.view.url)
  const requiresFreshTicket = hasOneUseTicket(initialSafeUrl)

  const [boundPortKey, setBoundPortKey] = useState(portKey)
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(() =>
    requiresFreshTicket ? null : initialSafeUrl,
  )
  const [resolveFailed, setResolveFailed] = useState<string | undefined>()
  const resolveStartedRef = useRef(false)
  const resolveRequestedAfterRef = useRef<number | undefined>(undefined)

  if (boundPortKey !== portKey) {
    setBoundPortKey(portKey)
    setResolvedUrl(requiresFreshTicket ? null : initialSafeUrl)
    setResolveFailed(undefined)
    resolveStartedRef.current = false
    resolveRequestedAfterRef.current = undefined
  }

  const syncTicketResolve = useCallback(
    (element: HTMLSpanElement | null) => {
      if (element === null || !requiresFreshTicket) return
      if (!resolveStartedRef.current) {
        resolveStartedRef.current = true
        resolveRequestedAfterRef.current =
          resolvePort.state.latest._tag === "none"
            ? undefined
            : resolvePort.state.latest.executionId
        resolvePort.execute(target.port)
        return
      }
      if (resolvedUrl !== null || resolveFailed !== undefined) return
      const latest = resolvePort.state.latest
      if (
        latest._tag === "none" ||
        latest.executionId === resolveRequestedAfterRef.current
      ) {
        return
      }
      if (latest._tag === "succeeded") {
        const nextUrl =
          latest.value.state === "open" && latest.value.web
            ? safeHttpUrl(latest.value.url)
            : null
        if (nextUrl !== null) {
          setResolvedUrl(nextUrl)
        } else {
          setResolveFailed(
            latest.value.reason ?? "This port cannot be reached from here.",
          )
        }
      } else if (latest._tag === "expected-failure") {
        setResolveFailed(latest.presentation.label)
      }
    },
    [requiresFreshTicket, resolveFailed, resolvePort, resolvedUrl, target.port],
  )

  const effectiveInitialUrl = resolvedUrl
  const baseOrigin = (() => {
    const candidate = effectiveInitialUrl ?? initialSafeUrl
    if (candidate !== null && URL.canParse(candidate)) {
      return new URL(candidate).origin
    }
    return `http://${target.view.listens}`
  })()

  const livePortView =
    livePortState.status === "ready" || livePortState.status === "refreshing"
      ? livePortState.value
      : undefined

  const statusMessage =
    livePortView !== undefined &&
    livePortView !== null &&
    livePortView.state === "closed"
      ? (livePortView.reason ?? "This port has closed.")
      : target.view.state === "closed"
        ? (target.view.reason ?? "This port has closed.")
        : resolveFailed !== undefined
          ? resolveFailed
          : effectiveInitialUrl === null
            ? requiresFreshTicket
              ? "Opening port…"
              : (target.view.reason ?? "This port cannot be reached from here.")
            : undefined

  return (
    <>
      <span ref={syncTicketResolve} hidden />
      <BrowserPreviewCore
        {...rest}
        targetKey={`port:${portKey}`}
        title={target.title}
        desktopPreview={desktopPreview}
        effectiveInitialUrl={effectiveInitialUrl}
        baseOrigin={baseOrigin}
        fallbackUrl={`http://${target.view.listens}/`}
        defaultScheme="http"
        allowIframeFallback
        requiresFreshTicket={requiresFreshTicket}
        statusMessage={statusMessage}
        placeLabelForUrl={() => placeLabelFor(target.port)}
        allowExternal={
          effectiveInitialUrl !== null || rest.onOpenExternal !== undefined
        }
      />
    </>
  )
}

function WebBrowserPreviewHost({
  target,
  ...rest
}: Omit<BrowserPreviewHostProps, "target"> & {
  readonly target: Extract<BrowserPreviewTarget, { readonly kind: "web" }>
}) {
  const desktopPreview = installedDesktopShellBridge()?.browserPreview
  const initialSafeUrl = safeHttpUrl(target.url)
  const effectiveInitialUrl =
    desktopPreview !== undefined ? initialSafeUrl : null
  const baseOrigin =
    initialSafeUrl !== null && URL.canParse(initialSafeUrl)
      ? new URL(initialSafeUrl).origin
      : ""
  const statusMessage =
    initialSafeUrl === null
      ? "This link cannot be opened."
      : desktopPreview === undefined
        ? "Web page previews open in your external browser here."
        : undefined

  return (
    <BrowserPreviewCore
      {...rest}
      targetKey={`web:${target.url}`}
      title={target.title}
      desktopPreview={desktopPreview}
      effectiveInitialUrl={effectiveInitialUrl}
      baseOrigin={baseOrigin}
      fallbackUrl={initialSafeUrl ?? target.url}
      defaultScheme="https"
      allowIframeFallback={false}
      requiresFreshTicket={false}
      statusMessage={statusMessage}
      placeLabelForUrl={(url) =>
        hostLabelFor(url) ?? hostLabelFor(initialSafeUrl)
      }
      allowExternal={
        initialSafeUrl !== null || rest.onOpenExternal !== undefined
      }
    />
  )
}

function BrowserPreviewCore({
  targetKey,
  title,
  desktopPreview,
  effectiveInitialUrl,
  baseOrigin,
  fallbackUrl,
  defaultScheme,
  allowIframeFallback,
  requiresFreshTicket,
  statusMessage,
  placeLabelForUrl,
  allowExternal,
  thread,
  defaultThreadOpen,
  origin,
  onOpenExternal,
  onAttachScreenshot,
  onAddElementComment,
  onClose,
}: Omit<BrowserPreviewHostProps, "target"> & {
  readonly targetKey: string
  readonly title: string
  readonly desktopPreview: DesktopBrowserPreviewBridge | undefined
  readonly effectiveInitialUrl: string | null
  readonly baseOrigin: string
  readonly fallbackUrl: string
  readonly defaultScheme: "http" | "https"
  readonly allowIframeFallback: boolean
  readonly requiresFreshTicket: boolean
  readonly statusMessage: string | undefined
  readonly placeLabelForUrl: (url: string) => string | undefined
  readonly allowExternal: boolean
}) {
  const [boundTargetKey, setBoundTargetKey] = useState(targetKey)
  const [boundInitialUrl, setBoundInitialUrl] = useState(effectiveInitialUrl)
  const [tabs, setTabs] = useState<ReadonlyArray<BrowserTabState>>(() =>
    effectiveInitialUrl === null
      ? []
      : [makeTab("tab-1", effectiveInitialUrl, title)],
  )

  const [activeTabId, setActiveTabId] = useState("tab-1")
  const [downloads, setDownloads] = useState<
    ReadonlyArray<BrowserPreviewDownload>
  >([])
  const [picking, setPicking] = useState(false)
  const [commentTarget, setCommentTarget] =
    useState<BrowserPreviewCommentTarget>()

  if (boundTargetKey !== targetKey) {
    setBoundTargetKey(targetKey)
    setBoundInitialUrl(effectiveInitialUrl)
    setTabs(
      effectiveInitialUrl === null
        ? []
        : [makeTab("tab-1", effectiveInitialUrl, title)],
    )
    setActiveTabId("tab-1")
    setPicking(false)
    setCommentTarget(undefined)
  } else if (boundInitialUrl !== effectiveInitialUrl) {
    setBoundInitialUrl(effectiveInitialUrl)
    if (effectiveInitialUrl !== null && tabs.length === 0) {
      setTabs([makeTab("tab-1", effectiveInitialUrl, title)])
      setActiveTabId("tab-1")
    }
  }

  const stageRef = useRef<HTMLDivElement | null>(null)
  const webviewsRef = useRef(new Map<string, DesktopWebviewHandle>())
  const nextTabNumberRef = useRef(2)
  const nextCaptureNumberRef = useRef(1)

  const registerWebview = useCallback(
    (tabId: string, handle: DesktopWebviewHandle | null) => {
      if (handle === null) {
        webviewsRef.current.delete(tabId)
      } else {
        webviewsRef.current.set(tabId, handle)
      }
    },
    [],
  )

  const updateTab = useCallback(
    (tabId: string, update: (current: BrowserTabState) => BrowserTabState) => {
      setTabs((current) =>
        current.map((tab) => (tab.id === tabId ? update(tab) : tab)),
      )
    },
    [],
  )

  const openTabWithUrl = useCallback(
    (url: string) => {
      const safe = safeHttpUrl(url)
      if (safe === null) return
      const id = `tab-${String(nextTabNumberRef.current)}`
      nextTabNumberRef.current += 1
      setCommentTarget(undefined)
      setPicking(false)
      setTabs((current) => [...current, makeTab(id, safe, title)])
      setActiveTabId(id)
    },
    [title],
  )

  const attachDesktopEvents = useCallback(
    (element: HTMLSpanElement | null) => {
      if (element === null || desktopPreview === undefined) return undefined
      const stopDownloads = desktopPreview.subscribeDownloads((event) => {
        setDownloads((current) => {
          if (event.state === "cancelled") {
            return current.filter((item) => item.id !== event.id)
          }
          const entry: BrowserPreviewDownload = {
            id: event.id,
            name: event.name,
            sizeLabel: formatDownloadSize(event),
          }
          const existingIndex = current.findIndex(
            (item) => item.id === event.id,
          )
          if (existingIndex === -1) return [entry, ...current]
          return current.map((item) => (item.id === event.id ? entry : item))
        })
      })
      const stopOpenTab = desktopPreview.subscribeOpenTab((event) => {
        openTabWithUrl(event.url)
      })
      return () => {
        stopDownloads()
        stopOpenTab()
      }
    },
    [desktopPreview, openTabWithUrl],
  )

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0]
  const currentUrl = activeTab?.url ?? effectiveInitialUrl ?? fallbackUrl

  const handleNavigate = useCallback(
    (raw: string) => {
      const activeOrigin =
        activeTab !== undefined && URL.canParse(activeTab.url)
          ? new URL(activeTab.url).origin
          : baseOrigin
      const normalized = normalizeUrl(raw, activeOrigin, defaultScheme)
      if (normalized === null || activeTab === undefined) return
      setCommentTarget(undefined)
      setPicking(false)
      if (desktopPreview !== undefined) {
        const handle = webviewsRef.current.get(activeTab.id)
        if (handle === undefined || !handle.isReady()) {
          updateTab(activeTab.id, (tab) => ({
            ...tab,
            url: normalized,
            reloadNonce: tab.reloadNonce + 1,
            loading: true,
            errorMessage: undefined,
          }))
          return
        }
        updateTab(activeTab.id, (tab) => ({
          ...tab,
          url: normalized,
          loading: true,
          errorMessage: undefined,
        }))
        handle.navigate(normalized)
        return
      }
      updateTab(activeTab.id, (tab) => {
        const currentEntry = tab.history[tab.index]
        if (currentEntry === normalized) {
          return {
            ...tab,
            reloadNonce: tab.reloadNonce + 1,
            loading: true,
          }
        }
        const nextHistory = [...tab.history.slice(0, tab.index + 1), normalized]
        const nextIndex = nextHistory.length - 1
        return {
          ...tab,
          title: titleForUrl(normalized, title),
          url: normalized,
          history: nextHistory,
          index: nextIndex,
          loading: true,
          canGoBack: nextIndex > 0,
          canGoForward: false,
          errorMessage: undefined,
        }
      })
    },
    [activeTab, baseOrigin, defaultScheme, desktopPreview, title, updateTab],
  )

  const handleBack = useCallback(() => {
    if (activeTab === undefined) return
    setCommentTarget(undefined)
    setPicking(false)
    if (desktopPreview !== undefined) {
      webviewsRef.current.get(activeTab.id)?.goBack()
      return
    }
    updateTab(activeTab.id, (tab) => {
      if (tab.index <= 0) return tab
      const nextIndex = tab.index - 1
      const nextUrl = tab.history[nextIndex] ?? tab.url
      return {
        ...tab,
        title: titleForUrl(nextUrl, title),
        url: nextUrl,
        index: nextIndex,
        loading: true,
        canGoBack: nextIndex > 0,
        canGoForward: nextIndex < tab.history.length - 1,
      }
    })
  }, [activeTab, desktopPreview, title, updateTab])

  const handleForward = useCallback(() => {
    if (activeTab === undefined) return
    setCommentTarget(undefined)
    setPicking(false)
    if (desktopPreview !== undefined) {
      webviewsRef.current.get(activeTab.id)?.goForward()
      return
    }
    updateTab(activeTab.id, (tab) => {
      if (tab.index >= tab.history.length - 1) return tab
      const nextIndex = tab.index + 1
      const nextUrl = tab.history[nextIndex] ?? tab.url
      return {
        ...tab,
        title: titleForUrl(nextUrl, title),
        url: nextUrl,
        index: nextIndex,
        loading: true,
        canGoBack: nextIndex > 0,
        canGoForward: nextIndex < tab.history.length - 1,
      }
    })
  }, [activeTab, desktopPreview, title, updateTab])

  const handleReload = useCallback(() => {
    if (activeTab === undefined) return
    setCommentTarget(undefined)
    setPicking(false)
    if (desktopPreview !== undefined) {
      const handle = webviewsRef.current.get(activeTab.id)
      if (handle === undefined || !handle.isReady()) {
        updateTab(activeTab.id, (tab) => ({
          ...tab,
          reloadNonce: tab.reloadNonce + 1,
          loading: true,
          errorMessage: undefined,
        }))
        return
      }
      updateTab(activeTab.id, (tab) => ({
        ...tab,
        loading: true,
        errorMessage: undefined,
      }))
      if (activeTab.errorMessage !== undefined) {
        handle.navigate(activeTab.url)
      } else {
        handle.reload()
      }
      return
    }
    updateTab(activeTab.id, (tab) => ({
      ...tab,
      reloadNonce: tab.reloadNonce + 1,
      loading: true,
    }))
  }, [activeTab, desktopPreview, updateTab])

  const handleSelectTab = useCallback((tabId: string) => {
    setCommentTarget(undefined)
    setPicking(false)
    setActiveTabId(tabId)
  }, [])

  const handleCloseTab = useCallback(
    (tabId: string) => {
      setCommentTarget(undefined)
      setPicking(false)
      setTabs((current) => {
        if (current.length <= 1) return current
        const removedIndex = current.findIndex((tab) => tab.id === tabId)
        const remaining = current.filter((tab) => tab.id !== tabId)
        if (tabId === activeTabId) {
          const fallback =
            remaining[Math.min(removedIndex, remaining.length - 1)] ??
            remaining[0]
          if (fallback !== undefined) setActiveTabId(fallback.id)
        }
        return remaining
      })
    },
    [activeTabId],
  )

  const handleNewTab = useCallback(() => {
    if (effectiveInitialUrl === null) return
    openTabWithUrl(effectiveInitialUrl)
  }, [effectiveInitialUrl, openTabWithUrl])

  const handleTogglePick = useCallback(() => {
    setPicking((active) => {
      if (active) {
        setCommentTarget(undefined)
        return false
      }
      setCommentTarget(undefined)
      return true
    })
  }, [])

  const handlePicked = useCallback((picked: BrowserPreviewCommentTarget) => {
    setPicking(false)
    setCommentTarget(picked)
  }, [])

  const handleCancelPick = useCallback(() => {
    setPicking(false)
    setCommentTarget(undefined)
  }, [])

  const handleGuestPointerDown = useCallback(() => {
    stageRef.current?.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }),
    )
  }, [])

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
      setPicking(false)
    },
    [currentUrl, onAddElementComment],
  )

  const handleCaptureScreenshot = useCallback(() => {
    if (
      desktopPreview === undefined ||
      onAttachScreenshot === undefined ||
      activeTab === undefined
    ) {
      return
    }
    const handle = webviewsRef.current.get(activeTab.id)
    const view = handle?.element()
    if (
      handle === undefined ||
      view === null ||
      view === undefined ||
      !handle.isReady()
    ) {
      return
    }
    let webContentsId: number
    try {
      webContentsId = view.getWebContentsId()
    } catch {
      return
    }
    const capturedUrl = currentUrl
    const capturedTitle = activeTab.title
    void desktopPreview
      .capturePage(webContentsId)
      .then((bytes) => {
        if (bytes === null || bytes.byteLength === 0) return
        const captureNumber = nextCaptureNumberRef.current
        nextCaptureNumberRef.current += 1
        const pathname = URL.canParse(capturedUrl)
          ? new URL(capturedUrl).pathname
          : "/"
        const slug =
          pathname === "/"
            ? "page"
            : pathname
                .replace(/^\/+/u, "")
                .replace(/[^a-zA-Z0-9_-]+/gu, "-")
                .slice(0, 32) || "page"
        const blob = new Blob([new Uint8Array(bytes)], { type: "image/png" })
        const src = rememberAttachedBlob(blob)
        Effect.runFork(
          withImageDimensions({
            id: `browser-screenshot-${String(captureNumber)}-${String(Date.now())}`,
            name: `browser-${slug}-${String(captureNumber)}.png`,
            description: `${formatBytes(blob.size)} · ${capturedUrl}`,
            preview: {
              src,
              alt: `Browser screenshot of ${capturedTitle} (${capturedUrl})`,
            },
          }).pipe(Effect.map(onAttachScreenshot)),
        )
      })
      .catch(() => undefined)
  }, [activeTab, currentUrl, desktopPreview, onAttachScreenshot])

  const handleOpenDownload = useCallback(
    (item: BrowserPreviewDownload) => {
      if (desktopPreview === undefined) return
      void desktopPreview.revealDownload(item.id).catch(() => undefined)
    },
    [desktopPreview],
  )

  const handleRemoveDownload = useCallback(
    (id: string) => {
      setDownloads((current) => current.filter((item) => item.id !== id))
      if (desktopPreview !== undefined) {
        void desktopPreview.forgetDownload(id).catch(() => undefined)
      }
    },
    [desktopPreview],
  )

  const handleClearDownloads = useCallback(() => {
    setDownloads((current) => {
      if (desktopPreview !== undefined) {
        for (const item of current) {
          void desktopPreview.forgetDownload(item.id).catch(() => undefined)
        }
      }
      return []
    })
  }, [desktopPreview])

  const handleOpenExternal = useCallback(() => {
    if (
      !requiresFreshTicket &&
      activeTab !== undefined &&
      activeTab.url !== effectiveInitialUrl
    ) {
      const safe = safeHttpUrl(activeTab.url)
      if (safe !== null && typeof window !== "undefined") {
        window.open(safe, "_blank", "noopener,noreferrer")
        return
      }
    }
    if (onOpenExternal !== undefined) {
      onOpenExternal()
      return
    }
    const safe = safeHttpUrl(currentUrl)
    if (safe !== null && typeof window !== "undefined") {
      window.open(safe, "_blank", "noopener,noreferrer")
    }
  }, [
    activeTab,
    currentUrl,
    effectiveInitialUrl,
    onOpenExternal,
    requiresFreshTicket,
  ])

  const browserTabs: ReadonlyArray<BrowserPreviewTab> = tabs.map((tab) => ({
    id: tab.id,
    title: tab.title,
    url: tab.url,
    loading: tab.loading,
  }))

  const activeError = activeTab?.errorMessage

  const surface = (
    <div
      ref={stageRef}
      style={{
        position: "relative",
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        background: "#ffffff",
      }}
    >
      {desktopPreview !== undefined
        ? tabs.map((tab) => (
            <DesktopWebviewPane
              key={`${tab.id}:${String(tab.reloadNonce)}`}
              tab={tab}
              active={tab.id === activeTab?.id}
              picking={picking}
              bridge={desktopPreview}
              onRegister={registerWebview}
              onUpdateTab={updateTab}
              onPicked={handlePicked}
              onCancelPick={handleCancelPick}
              onGuestPointerDown={handleGuestPointerDown}
            />
          ))
        : allowIframeFallback
          ? tabs.map((tab) => {
              const active = tab.id === activeTab?.id
              return (
                <div
                  key={tab.id}
                  style={{
                    position: "absolute",
                    inset: 0,
                    display: "flex",
                    visibility: active ? "visible" : "hidden",
                    pointerEvents: active ? "auto" : "none",
                    zIndex: active ? 1 : 0,
                  }}
                >
                  <iframe
                    key={`${tab.id}:${String(tab.reloadNonce)}`}
                    src={tab.url}
                    title={tab.title}
                    referrerPolicy="no-referrer"
                    onLoad={() =>
                      updateTab(tab.id, (current) => ({
                        ...current,
                        loading: false,
                      }))
                    }
                    style={{
                      width: "100%",
                      height: "100%",
                      border: 0,
                      background: "#ffffff",
                      display: "block",
                    }}
                  />
                </div>
              )
            })
          : null}

      {activeError !== undefined ? (
        <div
          role="alert"
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 2,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 12,
            padding: 24,
            textAlign: "center",
            background: "light-dark(#fafaf9, #141518)",
            color: "light-dark(#18181b, #f4f4f5)",
          }}
        >
          <p style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
            This page could not be loaded
          </p>
          <p
            style={{
              margin: 0,
              fontSize: 13,
              opacity: 0.72,
              maxWidth: 460,
              wordBreak: "break-word",
            }}
          >
            {activeError}
          </p>
          <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
            <button
              type="button"
              onClick={handleReload}
              style={{
                border:
                  "1px solid light-dark(rgba(24,24,27,0.16), rgba(255,255,255,0.16))",
                borderRadius: 999,
                padding: "6px 14px",
                fontSize: 13,
                fontWeight: 500,
                background: "transparent",
                color: "inherit",
                cursor: "pointer",
              }}
            >
              Reload
            </button>
            <button
              type="button"
              onClick={handleOpenExternal}
              style={{
                border: 0,
                borderRadius: 999,
                padding: "6px 14px",
                fontSize: 13,
                fontWeight: 500,
                background: "#2563eb",
                color: "#ffffff",
                cursor: "pointer",
              }}
            >
              Open in external browser
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )

  return (
    <>
      <span ref={attachDesktopEvents} hidden />
      <BrowserPreview
        title={activeTab?.title ?? title}
        url={currentUrl}
        placeLabel={placeLabelForUrl(currentUrl)}
        canGoBack={activeTab?.canGoBack === true}
        canGoForward={activeTab?.canGoForward === true}
        loading={activeTab?.loading === true}
        tabs={browserTabs}
        activeTabId={activeTab?.id}
        downloads={desktopPreview !== undefined ? downloads : undefined}
        picking={desktopPreview !== undefined ? picking : false}
        commentTarget={desktopPreview !== undefined ? commentTarget : undefined}
        statusMessage={statusMessage}
        surface={surface}
        thread={thread}
        defaultThreadOpen={defaultThreadOpen}
        origin={origin}
        onNavigate={effectiveInitialUrl !== null ? handleNavigate : undefined}
        onBack={handleBack}
        onForward={handleForward}
        onReload={effectiveInitialUrl !== null ? handleReload : undefined}
        onSelectTab={handleSelectTab}
        onCloseTab={handleCloseTab}
        onNewTab={effectiveInitialUrl !== null ? handleNewTab : undefined}
        onOpenDownload={
          desktopPreview !== undefined ? handleOpenDownload : undefined
        }
        onRemoveDownload={
          desktopPreview !== undefined ? handleRemoveDownload : undefined
        }
        onClearDownloads={
          desktopPreview !== undefined ? handleClearDownloads : undefined
        }
        onTogglePick={
          desktopPreview !== undefined && onAddElementComment !== undefined
            ? handleTogglePick
            : undefined
        }
        onSubmitElementComment={
          desktopPreview !== undefined ? handleSubmitElementComment : undefined
        }
        onCancelElementComment={
          desktopPreview !== undefined
            ? () => setCommentTarget(undefined)
            : undefined
        }
        onCaptureScreenshot={
          desktopPreview !== undefined && onAttachScreenshot !== undefined
            ? handleCaptureScreenshot
            : undefined
        }
        onOpenExternal={allowExternal ? handleOpenExternal : undefined}
        onClose={onClose}
      />
    </>
  )
}
