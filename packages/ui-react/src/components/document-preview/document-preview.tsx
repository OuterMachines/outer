import {
  attachDocumentPreviewMotion,
  type DocumentPreviewMotion,
} from "#components/document-preview/document-preview-motion"
import { styles as modalSurface } from "#internal/presentation/modal.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import {
  scrollEdgeFade,
  useScrollEdges,
} from "#hooks/use-scroll-edges/use-scroll-edges"
import { Dialog } from "@astryxdesign/core/Dialog"
import * as stylex from "@stylexjs/stylex"
import {
  lazy,
  Suspense,
  useCallback,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { Effect, Fiber } from "effect"
import {
  highlightDocument,
  type DocumentHighlight,
} from "#internal/document-highlight/document-highlight"
import type { OfficeDocumentKind } from "#internal/office-preview/office-protocol"
import { IconButton } from "#components/icon-button/icon-button"
import {
  DiffSummary,
  DocumentDiff,
  TextDocumentDiff,
  type DiffFileSummary,
} from "#components/document-preview/document-diff"
import { styles as s } from "#components/document-preview/document-preview.stylex"

const OfficeDocumentPreview = lazy(
  () => import("#components/document-preview/office/office-preview"),
)

export type OfficePreviewDocument = {
  readonly kind: OfficeDocumentKind
  readonly bytes: Uint8Array
}

function DocumentCode({
  text,
  name,
}: {
  readonly text: string
  readonly name: string
}) {
  const [highlight, setHighlight] = useState<DocumentHighlight>()
  const load = useCallback(
    (element: HTMLPreElement | null) => {
      if (!element) return undefined
      const fiber = Effect.runFork(
        highlightDocument(text, name).pipe(
          Effect.match({
            onSuccess: (tokens) => setHighlight(tokens),
            onFailure: () => setHighlight(undefined),
          }),
        ),
      )
      return () => {
        Effect.runFork(Fiber.interrupt(fiber))
      }
    },
    [text, name],
  )
  return (
    <pre ref={load} {...stylex.props(s.code)}>
      {text.split("\n").map((line, index) => (
        <span key={index} {...stylex.props(s.line)}>
          <span {...stylex.props(s.number)} aria-hidden="true">
            {index + 1}
          </span>
          <code {...stylex.props(s.lineText)}>
            {highlight?.[index]?.length
              ? highlight[index]?.map((token) => (
                  <span
                    key={token.offset}
                    {...stylex.props(
                      s.token(token.color ?? "inherit"),
                      token.italic && s.italic,
                      token.bold && s.bold,
                    )}
                  >
                    {token.content}
                  </span>
                ))
              : line || "\n"}
          </code>
        </span>
      ))}
    </pre>
  )
}

function DocumentBody({
  name,
  framed = false,
  children,
}: {
  readonly name: string
  readonly framed?: boolean
  readonly children: ReactNode
}) {
  const [bodyRef, bodyEdges] = useScrollEdges<HTMLDivElement>()
  return (
    <div
      ref={bodyRef}
      {...stylex.props(s.body, framed && s.pdfBody, scrollEdgeFade(bodyEdges))}
      tabIndex={0}
      aria-label={`${name} content`}
    >
      {children}
    </div>
  )
}

type DiffFiles = {
  readonly text: string
  readonly files: ReadonlyArray<DiffFileSummary>
}

type DiffByFile = {
  readonly files: ReadonlyArray<DiffFileSummary>
  readonly largestBytes?: number
  readonly renderBody: (index: number) => ReactNode
}

export function DocumentPreview({
  name,
  text,
  diff,
  diffByFile,
  pdfUrl,
  office,
  status,
  onClose,
  onDownload,
  origin,
}: {
  readonly name: string
  readonly text?: string
  readonly diff?: boolean
  readonly diffByFile?: DiffByFile
  readonly pdfUrl?: string
  readonly office?: OfficePreviewDocument
  readonly status?: string
  readonly onClose: () => void
  readonly onDownload?: () => void
  readonly origin?: HTMLElement
}) {
  const title = useId()
  const [diffFiles, setDiffFiles] = useState<DiffFiles>()
  const motion = useRef<DocumentPreviewMotion>(undefined)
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
  const noteDiffFiles = useCallback(
    (files: ReadonlyArray<DiffFileSummary>) => {
      if (text !== undefined) setDiffFiles({ text, files })
    },
    [text],
  )
  const close = () => {
    if (motion.current) motion.current.close(onClose)
    else onClose()
  }
  const [failedPdf, setFailedPdf] = useState<string>()
  const changedFiles =
    diffByFile !== undefined
      ? diffByFile.files
      : diff === true && diffFiles !== undefined && diffFiles.text === text
        ? diffFiles.files
        : undefined
  return (
    <Dialog
      isOpen
      ref={attachMotion}
      onOpenChange={(open: boolean) => {
        if (!open) close()
      }}
      purpose="info"
      padding={0}
      width="min(1040px, calc(100vw - 48px))"
      maxHeight="calc(100dvh - 64px)"
      aria-labelledby={title}
      xstyle={[modalSurface.surface, p0.floatingCard, s.dialog]}
    >
      <div
        {...stylex.props(s.root, modalSurface.landing)}
        data-outer-document-content=""
        tabIndex={-1}
        data-autofocus=""
      >
        <header {...stylex.props(s.header)}>
          <div {...stylex.props(s.heading)}>
            <h2 id={title} {...stylex.props(s.title)}>
              {name}
            </h2>
            {changedFiles !== undefined && changedFiles.length > 1 ? (
              <DiffSummary files={changedFiles} />
            ) : null}
          </div>
          <div {...stylex.props(s.actions)}>
            <IconButton
              icon="download"
              label="Download file"
              native
              size="compact"
              disabled={!onDownload}
              onPress={onDownload}
            />
            <IconButton
              icon="close"
              label="Close preview"
              native
              size="compact"
              onPress={close}
            />
          </div>
        </header>
        {diffByFile !== undefined ? (
          <DocumentDiff
            name={name}
            files={diffByFile.files}
            {...(diffByFile.largestBytes === undefined
              ? {}
              : { largestBytes: diffByFile.largestBytes })}
            renderBody={diffByFile.renderBody}
          />
        ) : diff === true && pdfUrl === undefined && text ? (
          <TextDocumentDiff
            key={`${name}:${text}`}
            name={name}
            text={text}
            onFiles={noteDiffFiles}
            fallback={
              <DocumentBody name={name}>
                <DocumentCode text={text} name={name} />
              </DocumentBody>
            }
          />
        ) : office !== undefined ? (
          <DocumentBody name={name} framed>
            <Suspense
              fallback={
                <p {...stylex.props(s.status)} role="status">
                  Loading document…
                </p>
              }
            >
              <OfficeDocumentPreview kind={office.kind} bytes={office.bytes} />
            </Suspense>
          </DocumentBody>
        ) : (
          <DocumentBody name={name} framed={pdfUrl !== undefined}>
            {pdfUrl !== undefined && failedPdf !== pdfUrl ? (
              <iframe
                src={`${pdfUrl}#toolbar=0&navpanes=0&view=FitH`}
                title={`${name} PDF preview`}
                referrerPolicy="no-referrer"
                onError={() => setFailedPdf(pdfUrl)}
                {...stylex.props(s.pdf)}
              />
            ) : pdfUrl !== undefined ? (
              <p {...stylex.props(s.status)} role="status">
                The PDF could not be displayed. Download it to open in another
                app.
              </p>
            ) : text === undefined ? (
              <p {...stylex.props(s.status)} role="status">
                {status ?? "Loading document…"}
              </p>
            ) : text.length === 0 ? (
              <p {...stylex.props(s.status)}>This document is empty.</p>
            ) : (
              <DocumentCode key={`${name}:${text}`} text={text} name={name} />
            )}
          </DocumentBody>
        )}
      </div>
    </Dialog>
  )
}
