import { useCallback, useState } from "react"
import { Effect, Fiber } from "effect"
import { useResource } from "@outer/constellation/react-dom"
import {
  DiffFileBody,
  DiffFileNote,
  DiffFilePlaceholder,
  DocumentPreview,
  type DocumentPreviewComment,
  type DocumentPreviewImage,
  type DocumentPreviewThread,
  type DocumentPreviewVideo,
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

type LoadedStoredFile = {
  readonly key: string
  readonly source: DocumentSource | undefined
  readonly failed: boolean
}

type LoadedStoredDiff = {
  readonly key: string
  readonly files: ReadonlyArray<MessageDiffFile> | undefined
  readonly failed: boolean
}

function StoredFileLoader({
  stored,
  onLoaded,
}: {
  readonly stored: StoredFile
  readonly onLoaded: (state: LoadedStoredFile) => void
}) {
  const file = useResource(SpaceThreadMessageFileResource, {
    taskId: stored.taskId,
    sha256: stored.sha256,
  })
  const key = `${stored.taskId}:${stored.sha256}`
  const ready = file.status === "ready" || file.status === "refreshing"
  const src = ready ? file.value.src : undefined
  const mediaType = ready ? file.value.mediaType : undefined
  const failed = file.status === "failed"

  const sync = useCallback(
    (element: HTMLSpanElement | null) => {
      if (element === null) return
      onLoaded({
        key,
        source: src !== undefined ? { src, mediaType } : undefined,
        failed,
      })
    },
    [failed, key, mediaType, onLoaded, src],
  )

  return <span ref={sync} hidden />
}

function StoredDiffLoader({
  stored,
  onLoaded,
}: {
  readonly stored: StoredFile
  readonly onLoaded: (state: LoadedStoredDiff) => void
}) {
  const diff = useResource(SpaceThreadMessageDiffResource, {
    taskId: stored.taskId,
    sha256: stored.sha256,
  })
  const key = `${stored.taskId}:${stored.sha256}`
  const ready = diff.status === "ready" || diff.status === "refreshing"
  const files = ready ? diff.value : undefined
  const failed = diff.status === "failed"

  const sync = useCallback(
    (element: HTMLSpanElement | null) => {
      if (element === null) return
      onLoaded({ key, files, failed })
    },
    [failed, files, key, onLoaded],
  )

  return <span ref={sync} hidden />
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

function triggerDownload(url: string, name: string) {
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.rel = "noopener noreferrer"
  link.click()
}

export function DocumentPreviewHost({
  attachment,
  gallery,
  meta,
  thread,
  defaultThreadOpen,
  onClose,
  onComment,
  onQuote,
  origin,
}: {
  readonly attachment: SpaceThreadAttachment
  readonly gallery?: ReadonlyArray<SpaceThreadAttachment>
  readonly meta?: string
  readonly thread?: DocumentPreviewThread
  readonly defaultThreadOpen?: boolean
  readonly onClose: () => void
  readonly onComment?: (comment: DocumentPreviewComment) => void
  readonly onQuote?: (text: string) => void
  readonly origin?: HTMLElement
}) {
  const [storedFile, setStoredFile] = useState<LoadedStoredFile>()
  const [storedDiff, setStoredDiff] = useState<LoadedStoredDiff>()
  const [downloads, setDownloads] = useState(0)
  const [saved, setSaved] = useState(0)
  const markSaved = useCallback(() => setSaved(downloads), [downloads])

  const stored = attachment.stored
  const storedKey =
    stored === undefined ? undefined : `${stored.taskId}:${stored.sha256}`
  const isMedia =
    attachment.preview !== undefined || attachment.video !== undefined
  const wantsStoredDiff =
    !isMedia &&
    attachment.document === undefined &&
    stored !== undefined &&
    (attachment.fileKind === "diff" || isDiffDocument(attachment.name))

  const activeStoredDiff =
    wantsStoredDiff && storedDiff?.key === storedKey ? storedDiff : undefined
  const diffFallbackToFile =
    wantsStoredDiff &&
    activeStoredDiff !== undefined &&
    (activeStoredDiff.failed || activeStoredDiff.files?.length === 0)
  const wantsStoredFile =
    !isMedia &&
    attachment.document === undefined &&
    stored !== undefined &&
    (!wantsStoredDiff || diffFallbackToFile)
  const activeStoredFile =
    wantsStoredFile && storedFile?.key === storedKey ? storedFile : undefined

  const source: DocumentSource | undefined = isMedia
    ? undefined
    : (attachment.document ?? activeStoredFile?.source)
  const unavailable =
    isMedia || (wantsStoredDiff && !diffFallbackToFile)
      ? undefined
      : wantsStoredFile
        ? activeStoredFile?.failed
          ? "This file could not be loaded. Try again."
          : undefined
        : attachment.document === undefined
          ? "The contents of this file are not available yet."
          : undefined

  const contentKey = `${attachment.id}:${attachment.name}:${source?.src ?? ""}`
  const [loadedContent, setLoadedContent] = useState<{
    readonly key: string
    readonly text?: string
    readonly pdfUrl?: string
    readonly office?: {
      readonly kind: OfficeDocumentKind
      readonly bytes: Uint8Array
    }
    readonly status?: string
  }>({ key: "" })

  const loadDocument = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element || isMedia || (wantsStoredDiff && !diffFallbackToFile)) {
        return undefined
      }
      if (!source) {
        setLoadedContent({ key: contentKey, status: unavailable })
        return undefined
      }
      if (isPdfDocument(attachment.name, source.mediaType)) {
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
              yield* Effect.sync(() =>
                setLoadedContent({ key: contentKey, pdfUrl }),
              )
              yield* Effect.never
            }),
          ).pipe(
            Effect.catch(() =>
              Effect.sync(() =>
                setLoadedContent({
                  key: contentKey,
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
      const officeKind = officeDocumentKind(attachment.name, source.mediaType)
      if (officeKind !== undefined) {
        const fiber = Effect.runFork(
          readOfficeDocument(source).pipe(
            Effect.match({
              onSuccess: (bytes) =>
                setLoadedContent({
                  key: contentKey,
                  office: { kind: officeKind, bytes },
                }),
              onFailure: (error) =>
                setLoadedContent({ key: contentKey, status: error.message }),
            }),
          ),
        )
        return () => {
          Effect.runFork(Fiber.interrupt(fiber))
        }
      }
      if (!canPreviewDocument(attachment.name, source.mediaType)) {
        setLoadedContent({
          key: contentKey,
          status:
            "Preview is not available for this file type. Download it to open in another app.",
        })
        return undefined
      }
      const fiber = Effect.runFork(
        readDocumentSource(source).pipe(
          Effect.match({
            onSuccess: (text) => setLoadedContent({ key: contentKey, text }),
            onFailure: (error) =>
              setLoadedContent({ key: contentKey, status: error.message }),
          }),
        ),
      )
      return () => {
        Effect.runFork(Fiber.interrupt(fiber))
      }
    },
    [
      attachment.name,
      contentKey,
      diffFallbackToFile,
      isMedia,
      source,
      unavailable,
      wantsStoredDiff,
    ],
  )

  const currentContent =
    loadedContent.key === contentKey ? loadedContent : undefined

  const image: DocumentPreviewImage | undefined =
    attachment.video === undefined && attachment.preview !== undefined
      ? (() => {
          const images = gallery?.filter(
            (item) => item.preview !== undefined && item.video === undefined,
          )
          const initialIndex = images?.findIndex(
            (item) => item.id === attachment.id,
          )
          return {
            src: attachment.preview.src,
            alt: attachment.preview.alt || attachment.name,
            ...(images && images.length > 1
              ? {
                  gallery: images.map((item) => ({
                    src: item.preview!.src,
                    alt: item.preview!.alt || item.name,
                    name: item.name,
                  })),
                  initialIndex:
                    initialIndex !== undefined && initialIndex >= 0
                      ? initialIndex
                      : 0,
                }
              : {}),
          }
        })()
      : undefined

  const video: DocumentPreviewVideo | undefined =
    attachment.video !== undefined
      ? {
          src: attachment.video.src,
          poster: attachment.video.poster,
        }
      : undefined

  const directDownloadUrl =
    video?.src ??
    image?.src ??
    (source && /^(https?:|blob:|data:)/iu.test(source.src)
      ? source.src
      : undefined)

  const onDownload =
    directDownloadUrl !== undefined
      ? () => triggerDownload(directDownloadUrl, attachment.name)
      : stored !== undefined
        ? () => setDownloads((count) => count + 1)
        : undefined

  const storedDiffFiles =
    wantsStoredDiff && !diffFallbackToFile ? activeStoredDiff?.files : undefined

  return (
    <div ref={loadDocument}>
      {wantsStoredDiff && stored !== undefined ? (
        <StoredDiffLoader
          key={`diff:${storedKey}`}
          stored={stored}
          onLoaded={setStoredDiff}
        />
      ) : null}
      {wantsStoredFile && stored !== undefined ? (
        <StoredFileLoader
          key={`file:${storedKey}`}
          stored={stored}
          onLoaded={setStoredFile}
        />
      ) : null}
      <DocumentPreview
        name={attachment.name}
        meta={meta}
        thread={thread}
        defaultThreadOpen={defaultThreadOpen}
        image={image}
        video={video}
        diff={
          !isMedia &&
          (wantsStoredDiff ||
            isDiffDocument(attachment.name, source?.mediaType))
        }
        {...(storedDiffFiles !== undefined && stored !== undefined
          ? {
              diffByFile: {
                files: storedDiffFiles,
                largestBytes: MESSAGE_DIFF_FILE_MAXIMUM_BYTES,
                renderBody: (index: number) => {
                  const file = storedDiffFiles[index]
                  return file === undefined ? null : (
                    <StoredDiffPartBody
                      stored={stored}
                      file={file}
                      index={index}
                    />
                  )
                },
              },
            }
          : currentContent !== undefined
            ? {
                text: currentContent.text,
                pdfUrl: currentContent.pdfUrl,
                office: currentContent.office,
                status: currentContent.status,
              }
            : {})}
        onClose={onClose}
        origin={origin}
        onDownload={onDownload}
        onComment={onComment}
        onQuote={onQuote}
      />
      {stored !== undefined && downloads > saved ? (
        <StoredFileDownload
          key={`${storedKey}:${String(downloads)}`}
          stored={stored}
          name={attachment.name}
          onDone={markSaved}
        />
      ) : null}
    </div>
  )
}
