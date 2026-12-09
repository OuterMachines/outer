import {
  attachDocumentPreviewMotion,
  type DocumentPreviewMotion,
} from "#components/document-preview/document-preview-motion"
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
  status,
  onClose,
  origin,
}: {
  readonly name: string
  readonly src?: string
  readonly prepare: ArtifactDocumentPrepare
  readonly downloadName?: string
  readonly status?: string
  readonly onClose: () => void
  readonly origin?: HTMLElement
}) {
  const title = useId()
  const motion = useRef<DocumentPreviewMotion>(undefined)
  const [loaded, setLoaded] = useState<ArtifactDocumentLoad>({
    kind: "loading",
  })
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
  return (
    <Dialog
      isOpen
      ref={attachMotion}
      onOpenChange={(open: boolean) => {
        if (!open) close()
      }}
      purpose="info"
      padding={0}
      width="min(1280px, calc(100vw - 48px))"
      maxHeight="calc(100dvh - 64px)"
      aria-labelledby={title}
      xstyle={[modalSurface.surface, p0.floatingCard, s.dialog]}
    >
      <div {...stylex.props(s.root)} data-outer-artifact-viewer="">
        <header {...stylex.props(s.header)}>
          <h2 id={title} {...stylex.props(s.title)}>
            {name}
          </h2>
          <div {...stylex.props(s.actions)}>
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
            <IconButton
              icon="close"
              label="Close page"
              native
              size="compact"
              onPress={close}
            />
          </div>
        </header>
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
    </Dialog>
  )
}
