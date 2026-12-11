import {
  attachDocumentPreviewMotion,
  type DocumentPreviewMotion,
} from "#components/document-preview/document-preview-motion"
import type { DocumentPreviewThread } from "#components/document-preview/document-preview"
import { styles as previewStyles } from "#components/document-preview/document-preview.stylex"
import { styles as modalSurface } from "#internal/presentation/modal.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import { Dialog } from "@astryxdesign/core/Dialog"
import * as stylex from "@stylexjs/stylex"
import { useCallback, useId, useRef, useState } from "react"
import { IconButton } from "#components/icon-button/icon-button"
import { styles as s } from "#components/artifact-viewer/artifact-viewer.stylex"
import {
  ARTIFACT_FRAME_SANDBOX,
  type ArtifactDocumentLoad,
  type ArtifactDocumentPrepare,
  loadArtifactDocument,
} from "#components/artifact-viewer/artifact-document"

const saveDocument = (name: string, document: string) => {
  const url = URL.createObjectURL(new Blob([document], { type: "text/html" }))
  const link = window.document.createElement("a")
  link.href = url
  link.download = name
  link.rel = "noopener"
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export function ArtifactViewer({
  name,
  src,
  prepare,
  downloadName,
  meta,
  status,
  thread,
  defaultThreadOpen,
  onClose,
  origin,
}: {
  readonly name: string
  readonly src?: string
  readonly prepare: ArtifactDocumentPrepare
  readonly downloadName?: string
  readonly meta?: string
  readonly status?: string
  readonly thread?: DocumentPreviewThread
  readonly defaultThreadOpen?: boolean
  readonly onClose: () => void
  readonly origin?: HTMLElement
}) {
  const title = useId()
  const motion = useRef<DocumentPreviewMotion>(undefined)
  const [loaded, setLoaded] = useState<ArtifactDocumentLoad>({
    kind: "loading",
  })
  const [threadOpen, setThreadOpen] = useState(() => {
    if (defaultThreadOpen !== undefined) return defaultThreadOpen
    if (typeof window === "undefined") return true
    return window.innerWidth >= 720
  })
  const scrollThreadToBottom = useCallback((element: HTMLDivElement | null) => {
    if (element === null) return
    requestAnimationFrame(() => {
      element.scrollTop = element.scrollHeight
    })
  }, [])
  const attachMotion = useCallback(
    (dialog: HTMLDialogElement | null) => {
      if (dialog === null) return undefined
      const started = attachDocumentPreviewMotion(dialog, origin)
      motion.current = started
      return () => {
        started.release()
        if (motion.current === started) motion.current = undefined
      }
    },
    [origin],
  )
  const load = useCallback(
    (element: HTMLDivElement | null) => {
      if (element === null || src === undefined) return undefined
      return loadArtifactDocument(element, src, setLoaded)
    },
    [src],
  )
  const close = () => {
    if (motion.current) motion.current.close(onClose)
    else onClose()
  }
  const ready = loaded.kind === "ready" ? loaded : undefined
  const showThreadPane = thread !== undefined && threadOpen
  return (
    <Dialog
      isOpen
      ref={attachMotion}
      onOpenChange={(open: boolean) => {
        if (!open) close()
      }}
      purpose="info"
      padding={0}
      width={
        thread !== undefined
          ? "min(1400px, calc(100vw - 36px))"
          : "min(1240px, calc(100vw - 36px))"
      }
      maxHeight="calc(100dvh - 36px)"
      aria-labelledby={title}
      xstyle={[modalSurface.surface, p0.floatingCard, previewStyles.dialog]}
    >
      <div
        {...stylex.props(previewStyles.root, modalSurface.landing)}
        data-outer-artifact-viewer=""
      >
        <div {...stylex.props(previewStyles.documentPane)}>
          <header {...stylex.props(previewStyles.header)}>
            <div {...stylex.props(previewStyles.heading)}>
              <h2 id={title} {...stylex.props(previewStyles.title)}>
                {name}
              </h2>
              <span {...stylex.props(previewStyles.meta)}>
                {meta ? `HTML · ${meta}` : "HTML"}
              </span>
            </div>
            <div {...stylex.props(previewStyles.actions)}>
              <IconButton
                icon="download"
                label="Download page"
                native
                size="compact"
                disabled={ready === undefined || downloadName === undefined}
                onPress={() => {
                  if (ready !== undefined && downloadName !== undefined)
                    saveDocument(downloadName, ready.document)
                }}
              />
              {thread !== undefined ? (
                <IconButton
                  icon="sidebar-right"
                  label={threadOpen ? "Collapse thread" : "Show thread"}
                  pressed={threadOpen}
                  native
                  size="compact"
                  onPress={() => setThreadOpen((open) => !open)}
                />
              ) : null}
              {!showThreadPane ? (
                <IconButton
                  icon="close"
                  label="Close page"
                  native
                  size="compact"
                  onPress={close}
                />
              ) : null}
            </div>
          </header>
          <div
            {...stylex.props(
              previewStyles.stageFrame,
              showThreadPane && previewStyles.stageFrameWithThread,
            )}
          >
            <div ref={load} {...stylex.props(s.body)}>
              {ready !== undefined ? (
                <iframe
                  sandbox={ARTIFACT_FRAME_SANDBOX}
                  srcDoc={prepare(ready.document, ready.theme, ready.colors)}
                  title={name}
                  referrerPolicy="no-referrer"
                  {...stylex.props(s.frame)}
                />
              ) : (
                <p {...stylex.props(s.status)} role="status">
                  {loaded.kind === "failed"
                    ? "This page could not be loaded. Try again."
                    : (status ?? "Loading page…")}
                </p>
              )}
            </div>
          </div>
        </div>
        {thread !== undefined ? (
          <div
            {...stylex.props(
              previewStyles.threadTrack,
              !showThreadPane && previewStyles.threadTrackCollapsed,
            )}
            aria-hidden={!showThreadPane || undefined}
            inert={!showThreadPane || undefined}
          >
            <div {...stylex.props(previewStyles.threadShell)}>
              <aside
                aria-label={`${thread.title} thread`}
                {...stylex.props(p0.floatingCard, previewStyles.threadPane)}
              >
                <header {...stylex.props(previewStyles.threadHeader)}>
                  <span {...stylex.props(previewStyles.threadTitle)}>
                    {thread.title}
                  </span>
                  <div {...stylex.props(previewStyles.actions)}>
                    {thread.actions}
                    <IconButton
                      icon="close"
                      label="Close page"
                      native
                      size="compact"
                      onPress={close}
                    />
                  </div>
                </header>
                <div
                  ref={scrollThreadToBottom}
                  {...stylex.props(previewStyles.threadBody)}
                >
                  {thread.content}
                </div>
                {thread.composer !== undefined ? (
                  <div {...stylex.props(previewStyles.threadComposer)}>
                    {thread.composer}
                  </div>
                ) : null}
              </aside>
            </div>
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}
