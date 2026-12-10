import { useCallback, useState } from "react"
import { Effect, Fiber } from "effect"
import { useResource } from "@outer/constellation/react-dom"
import {
  DiffFileBody,
  DiffFileNote,
  DiffFilePlaceholder,
  DocumentPreview,
} from "@outer/ui-react"
import {
  MESSAGE_DIFF_FILE_MAXIMUM_BYTES,
  type MessageDiffFile,
} from "@outer/gate/contracts/task-files"
import {
  canPreviewDocument,
  isDiffDocument,
  isPdfDocument,
  officeDocumentKind,
  readDocumentSource,
  readOfficeDocument,
  readPdfDocument,
  type DocumentSource,
  type OfficeDocumentKind,
} from "#internal/document-preview"
import type { SpaceThreadAttachment } from "#internal/space-thread-contract"
import {
  SpaceThreadMessageDiffPartResource,
  SpaceThreadMessageDiffResource,
  SpaceThreadMessageFileResource,
} from "#internal/space-thread"

type StoredFile = NonNullable<SpaceThreadAttachment["stored"]>

function StoredDocumentPreviewHost({
  attachment,
  stored,
  onClose,
  origin,
}: {
  readonly attachment: SpaceThreadAttachment
  readonly stored: StoredFile
  readonly onClose: () => void
  readonly origin?: HTMLElement
}) {
  const file = useResource(SpaceThreadMessageFileResource, {
    taskId: stored.taskId,
    sha256: stored.sha256,
  })
  return (
    <SourcedDocumentPreview
      name={attachment.name}
      source={
        file.status === "ready" || file.status === "refreshing"
          ? { src: file.value.src, mediaType: file.value.mediaType }
          : undefined
      }
      unavailable={
        file.status === "failed"
          ? "This file could not be loaded. Try again."
          : undefined
      }
      onClose={onClose}
      origin={origin}
    />
  )
}

function StoredFileDownload({
  stored,
  name,
  onDone,
}: {
  readonly stored: StoredFile
  readonly name: string
  readonly onDone: () => void
}) {
  const file = useResource(SpaceThreadMessageFileResource, {
    taskId: stored.taskId,
    sha256: stored.sha256,
  })
  const save = useCallback(
    (link: HTMLAnchorElement | null) => {
      if (link === null) return
      link.click()
      onDone()
    },
    [onDone],
  )
  return file.status === "ready" || file.status === "refreshing" ? (
    <a
      ref={save}
      href={file.value.src}
      download={name}
      rel="noopener noreferrer"
      hidden
    />
  ) : null
}

function StoredDiffPartBody({
  stored,
  file,
  index,
}: {
  readonly stored: StoredFile
  readonly file: MessageDiffFile
  readonly index: number
}) {
  const part = useResource(SpaceThreadMessageDiffPartResource, {
    taskId: stored.taskId,
    sha256: stored.sha256,
    index,
  })
  if (part.status === "ready" || part.status === "refreshing")
    return <DiffFileBody text={part.value} lines={file.lines} />
  if (part.status === "failed")
    return (
      <DiffFileNote>
        These changes could not be loaded. Download the diff to read them.
      </DiffFileNote>
    )
  return <DiffFilePlaceholder lines={file.lines} />
}

function StoredDiffPreviewHost({
  attachment,
  stored,
  onClose,
  origin,
}: {
  readonly attachment: SpaceThreadAttachment
  readonly stored: StoredFile
  readonly onClose: () => void
  readonly origin?: HTMLElement
}) {
  const diff = useResource(SpaceThreadMessageDiffResource, {
    taskId: stored.taskId,
    sha256: stored.sha256,
  })
  const [downloads, setDownloads] = useState(0)
  const [saved, setSaved] = useState(0)
  const markSaved = useCallback(() => setSaved(downloads), [downloads])
  const files =
    diff.status === "ready" || diff.status === "refreshing"
      ? diff.value
      : undefined
  if (diff.status === "failed" || files?.length === 0)
    return (
      <StoredDocumentPreviewHost
        attachment={attachment}
        stored={stored}
        onClose={onClose}
        origin={origin}
      />
    )
  return (
    <>
      <DocumentPreview
        name={attachment.name}
        diff
        {...(files === undefined
          ? {}
          : {
              diffByFile: {
                files,
                largestBytes: MESSAGE_DIFF_FILE_MAXIMUM_BYTES,
                renderBody: (index: number) => {
                  const file = files[index]
                  return file === undefined ? null : (
                    <StoredDiffPartBody
                      stored={stored}
                      file={file}
                      index={index}
                    />
                  )
                },
              },
            })}
        onClose={onClose}
        origin={origin}
        onDownload={() => setDownloads((count) => count + 1)}
      />
      {downloads > saved ? (
        <StoredFileDownload
          key={downloads}
          stored={stored}
          name={attachment.name}
          onDone={markSaved}
        />
      ) : null}
    </>
  )
}

export function DocumentPreviewHost({
  attachment,
  onClose,
  origin,
}: {
  readonly attachment: SpaceThreadAttachment
  readonly onClose: () => void
  readonly origin?: HTMLElement
}) {
  return attachment.document === undefined &&
    attachment.stored !== undefined ? (
    attachment.fileKind === "diff" || isDiffDocument(attachment.name) ? (
      <StoredDiffPreviewHost
        attachment={attachment}
        stored={attachment.stored}
        onClose={onClose}
        origin={origin}
      />
    ) : (
      <StoredDocumentPreviewHost
        attachment={attachment}
        stored={attachment.stored}
        onClose={onClose}
        origin={origin}
      />
    )
  ) : (
    <SourcedDocumentPreview
      name={attachment.name}
      source={attachment.document}
      unavailable={
        attachment.document === undefined
          ? "The contents of this file are not available yet."
          : undefined
      }
      onClose={onClose}
      origin={origin}
    />
  )
}

function SourcedDocumentPreview({
  name,
  source,
  unavailable,
  onClose,
  origin,
}: {
  readonly name: string
  readonly source: DocumentSource | undefined
  readonly unavailable: string | undefined
  readonly onClose: () => void
  readonly origin?: HTMLElement
}) {
  const [content, setContent] = useState<{
    readonly text?: string
    readonly pdfUrl?: string
    readonly office?: {
      readonly kind: OfficeDocumentKind
      readonly bytes: Uint8Array
    }
    readonly status?: string
  }>({})
  const load = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return undefined
      if (!source) {
        setContent({ status: unavailable })
        return undefined
      }
      if (isPdfDocument(name, source.mediaType)) {
        const fiber = Effect.runFork(
          Effect.scoped(
            Effect.gen(function* () {
              const bytes = yield* readPdfDocument(source)
              const pdfUrl = yield* Effect.acquireRelease(
                Effect.sync(() =>
                  URL.createObjectURL(
                    new Blob([new Uint8Array(bytes)], {
                      type: "application/pdf",
                    }),
                  ),
                ),
                (url) => Effect.sync(() => URL.revokeObjectURL(url)),
              )
              yield* Effect.sync(() => setContent({ pdfUrl }))
              yield* Effect.never
            }),
          ).pipe(
            Effect.catch(() =>
              Effect.sync(() =>
                setContent({
                  status:
                    "The PDF could not be loaded. Download it to open in another app.",
                }),
              ),
            ),
          ),
        )
        return () => {
          Effect.runFork(Fiber.interrupt(fiber))
        }
      }
      const officeKind = officeDocumentKind(name, source.mediaType)
      if (officeKind !== undefined) {
        const fiber = Effect.runFork(
          readOfficeDocument(source).pipe(
            Effect.match({
              onSuccess: (bytes) =>
                setContent({ office: { kind: officeKind, bytes } }),
              onFailure: (error) => setContent({ status: error.message }),
            }),
          ),
        )
        return () => {
          Effect.runFork(Fiber.interrupt(fiber))
        }
      }
      if (!canPreviewDocument(name, source.mediaType)) {
        setContent({
          status:
            "Preview is not available for this file type. Download it to open in another app.",
        })
        return undefined
      }
      const fiber = Effect.runFork(
        readDocumentSource(source).pipe(
          Effect.match({
            onSuccess: (text) => setContent({ text }),
            onFailure: (error) => setContent({ status: error.message }),
          }),
        ),
      )
      return () => {
        Effect.runFork(Fiber.interrupt(fiber))
      }
    },
    [name, source, unavailable],
  )
  const downloadable = source && /^(https?:|blob:|data:)/iu.test(source.src)
  return (
    <div ref={load}>
      <DocumentPreview
        name={name}
        diff={isDiffDocument(name, source?.mediaType)}
        {...content}
        onClose={onClose}
        origin={origin}
        onDownload={
          downloadable
            ? () => {
                const link = document.createElement("a")
                link.href = source.src
                link.download = name
                link.rel = "noopener noreferrer"
                link.click()
              }
            : undefined
        }
      />
    </div>
  )
}
