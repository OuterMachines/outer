import * as stylex from "@stylexjs/stylex"
import { useCallback, useState } from "react"
import { styles as s } from "#components/artifact-viewer/artifact-card.stylex"
import {
  ARTIFACT_FRAME_SANDBOX,
  type ArtifactDocumentLoad,
  type ArtifactDocumentPrepare,
  loadArtifactDocument,
} from "#components/artifact-viewer/artifact-document"

function PageGlyph() {
  return (
    <svg
      {...stylex.props(s.glyph)}
      viewBox="0 0 30 36"
      aria-hidden="true"
      focusable="false"
    >
      <path
        {...stylex.props(s.sheet)}
        d="M4 1.5h15.5L28.5 10.5V32a2.5 2.5 0 0 1-2.5 2.5H4A2.5 2.5 0 0 1 1.5 32V4A2.5 2.5 0 0 1 4 1.5Z"
      />
      <line {...stylex.props(s.line)} x1="6" y1="8" x2="14" y2="8" />
      <line {...stylex.props(s.line)} x1="6" y1="12.5" x2="17" y2="12.5" />
      <rect
        {...stylex.props(s.barCritical)}
        x="6"
        y="24"
        width="3.2"
        height="6"
        rx="1"
      />
      <rect
        {...stylex.props(s.barAttention)}
        x="10.8"
        y="21"
        width="3.2"
        height="9"
        rx="1"
      />
      <rect
        {...stylex.props(s.barPositive)}
        x="15.6"
        y="18"
        width="3.2"
        height="12"
        rx="1"
      />
      <rect
        {...stylex.props(s.barAccent)}
        x="20.4"
        y="15"
        width="3.2"
        height="15"
        rx="1"
      />
    </svg>
  )
}

export function ArtifactCard({
  name,
  src,
  prepare,
  onOpen,
}: {
  readonly name: string
  readonly src?: string
  readonly prepare: ArtifactDocumentPrepare
  readonly onOpen: (card?: HTMLElement) => void
}) {
  const [loaded, setLoaded] = useState<ArtifactDocumentLoad>({
    kind: "loading",
  })
  const load = useCallback(
    (element: HTMLDivElement | null) => {
      if (element === null) return undefined
      if (src === undefined) {
        setLoaded({ kind: "loading" })
        return undefined
      }
      return loadArtifactDocument(element, src, setLoaded)
    },
    [src],
  )
  return (
    <div {...stylex.props(s.card)} data-outer-artifact-card="">
      <div ref={load} {...stylex.props(s.preview)} aria-hidden="true">
        {loaded.kind === "ready" && loaded.src === src ? (
          <iframe
            sandbox={ARTIFACT_FRAME_SANDBOX}
            srcDoc={prepare(loaded.document, loaded.theme, loaded.colors)}
            title={`${name} preview`}
            referrerPolicy="no-referrer"
            loading="lazy"
            tabIndex={-1}
            {...stylex.props(s.frame)}
          />
        ) : null}
        <div {...stylex.props(s.fade)} />
      </div>
      <div {...stylex.props(s.footer)}>
        <PageGlyph />
        <div {...stylex.props(s.text)}>
          <span {...stylex.props(s.title)}>{name}</span>
          <span {...stylex.props(s.kind)}>Page</span>
        </div>
      </div>
      <button
        {...stylex.props(s.open)}
        type="button"
        aria-label={`Open ${name}`}
        onClick={(event) =>
          onOpen(event.currentTarget.parentElement ?? undefined)
        }
      />
    </div>
  )
}
