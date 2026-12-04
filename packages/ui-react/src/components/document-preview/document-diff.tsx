import * as stylex from "@stylexjs/stylex"
import { useCallback, useRef, useState, type ReactNode } from "react"
import { Effect, Fiber } from "effect"
import type { FileDiffMetadata } from "@pierre/diffs"
import type { FileDiff as FileDiffView } from "@pierre/diffs/react"
import { Button } from "#components/button/button"
import { Icon } from "#components/icon/icon"
import { styles as s } from "#components/document-preview/document-diff.stylex"
import { styles as preview } from "#components/document-preview/document-preview.stylex"
import {
  changedLines,
  DiffChangeMark,
  DiffCounts,
  fileChangeLabel,
  type DiffFileSummary,
} from "#components/document-preview/document-diff-change"
import {
  DiffFileTree,
  diffFileMatches,
} from "#components/document-preview/document-diff-tree"
import { useScrollEdges } from "#hooks/use-scroll-edges/use-scroll-edges"
import { styles as modal } from "#internal/presentation/modal.stylex"

export type { DiffFileSummary } from "#components/document-preview/document-diff-change"

const FOLDED_CHANGED_LINES = 1000
const FOLDED_BYTES = 256 * 1024
const LINE_HEIGHT = 20

const diffModules = Effect.tryPromise(() =>
  Promise.all([import("@pierre/diffs"), import("@pierre/diffs/react")]),
)

const parsedFiles = (text: string) =>
  Effect.gen(function* () {
    const [diffs, react] = yield* diffModules
    const files = yield* Effect.try(() =>
      diffs
        .parsePatchFiles(text, undefined, false)
        .flatMap((patch) => patch.files),
    )
    return { files, View: react.FileDiff }
  })

const separatorCSS = `
[data-separator="line-info-basic"] { height: 28px; }
[data-separator="line-info-basic"] :is([data-separator-wrapper], [data-separator-content]) { background-color: transparent; }
[data-separator="line-info-basic"] [data-separator-content] { padding-inline: 12px; }
`

const diffOptions = {
  theme: { light: "github-light", dark: "github-dark" },
  themeType: "system",
  diffStyle: "unified",
  diffIndicators: "classic",
  hunkSeparators: "line-info-basic",
  overflow: "wrap",
  lineDiffType: "word",
  disableFileHeader: true,
  unsafeCSS: separatorCSS,
} as const

const summaryChanges = {
  new: "added",
  deleted: "deleted",
  change: "modified",
  "rename-pure": "renamed",
  "rename-changed": "renamed",
} as const satisfies Record<FileDiffMetadata["type"], DiffFileSummary["change"]>

const diffFileSummary = (file: FileDiffMetadata): DiffFileSummary => ({
  path: file.name,
  ...(file.prevName === undefined || file.prevName === file.name
    ? {}
    : { previousPath: file.prevName }),
  change: summaryChanges[file.type],
  binary: false,
  additions: file.hunks.reduce((sum, hunk) => sum + hunk.additionLines, 0),
  deletions: file.hunks.reduce((sum, hunk) => sum + hunk.deletionLines, 0),
  lines: file.hunks.reduce(
    (sum, hunk) => sum + hunk.additionCount + hunk.deletionLines,
    0,
  ),
  sizeBytes: 0,
})

export function DiffSummary({
  files,
}: {
  readonly files: ReadonlyArray<DiffFileSummary>
}) {
  const lines = changedLines(files)
  return (
    <p {...stylex.props(s.summary)}>
      {files.length === 1 ? "1 file changed" : `${files.length} files changed`}
      <DiffCounts {...lines} />
    </p>
  )
}

function DiffPath({ path }: { readonly path: string }) {
  const name = path.lastIndexOf("/") + 1
  return (
    <>
      {name > 0 ? (
        <span {...stylex.props(s.pathFolder)}>
          <bdi dir="ltr">{path.slice(0, name)}</bdi>
        </span>
      ) : null}
      <span {...stylex.props(s.pathName)}>{path.slice(name)}</span>
    </>
  )
}

function DiffFileHeader({
  file,
  alone,
}: {
  readonly file: DiffFileSummary
  readonly alone: boolean
}) {
  const label = fileChangeLabel(file)
  const renamedFrom = file.previousPath
  return (
    <div {...stylex.props(s.fileHeaderEdge)}>
      <div {...stylex.props(s.fileHeader, alone && s.fileHeaderAlone)}>
        <DiffChangeMark change={file.change} />
        <h3
          title={
            renamedFrom === undefined
              ? file.path
              : `${renamedFrom} → ${file.path}`
          }
          aria-label={`${file.path}, ${label.toLowerCase()}`}
          {...stylex.props(s.path)}
        >
          {renamedFrom === undefined ? null : (
            <>
              <span {...stylex.props(s.pathFolder)}>
                <bdi dir="ltr">{renamedFrom}</bdi>
              </span>
              <span {...stylex.props(s.pathArrow)}>
                <Icon name="arrow-right" size={12} tone="inherit" />
              </span>
            </>
          )}
          <DiffPath path={file.path} />
        </h3>
        {file.binary ? (
          <span {...stylex.props(s.fileNote)}>{`${label} · Binary`}</span>
        ) : file.additions + file.deletions === 0 ? (
          <span {...stylex.props(s.fileNote)}>{label}</span>
        ) : (
          <DiffCounts added={file.additions} removed={file.deletions} />
        )}
      </div>
    </div>
  )
}

export function DiffFilePlaceholder({ lines }: { readonly lines: number }) {
  return (
    <div
      aria-hidden="true"
      {...stylex.props(s.bodyPlaceholder(Math.max(1, lines) * LINE_HEIGHT))}
    />
  )
}

export function DiffFileNote({ children }: { readonly children: ReactNode }) {
  return (
    <div role="status" {...stylex.props(s.bodyNote)}>
      {children}
    </div>
  )
}

type LoadedFile =
  | { readonly kind: "loading" }
  | { readonly kind: "unreadable" }
  | {
      readonly kind: "ready"
      readonly file: FileDiffMetadata
      readonly View: typeof FileDiffView
    }

export function DiffFileBody({
  text,
  file,
  lines,
}: {
  readonly text?: string
  readonly file?: FileDiffMetadata
  readonly lines: number
}) {
  const [loaded, setLoaded] = useState<LoadedFile>({ kind: "loading" })
  const load = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return undefined
      const fiber = Effect.runFork(
        (file === undefined
          ? parsedFiles(text ?? "").pipe(
              Effect.map(({ files, View }) => ({ file: files[0], View })),
            )
          : diffModules.pipe(
              Effect.map(([, react]) => ({ file, View: react.FileDiff })),
            )
        ).pipe(
          Effect.match({
            onSuccess: (ready) =>
              setLoaded(
                ready.file === undefined
                  ? { kind: "unreadable" }
                  : { kind: "ready", file: ready.file, View: ready.View },
              ),
            onFailure: () => setLoaded({ kind: "unreadable" }),
          }),
        ),
      )
      return () => {
        Effect.runFork(Fiber.interrupt(fiber))
      }
    },
    [text, file],
  )
  return (
    <div ref={load}>
      {loaded.kind === "ready" ? (
        <loaded.View
          fileDiff={loaded.file}
          options={diffOptions}
          {...stylex.props(s.code)}
        />
      ) : loaded.kind === "unreadable" ? (
        <DiffFileNote>
          These changes can't be shown here. Download the diff to read them.
        </DiffFileNote>
      ) : (
        <DiffFilePlaceholder lines={lines} />
      )}
    </div>
  )
}

function DiffFileSlot({
  file,
  index,
  scroller,
  largestBytes,
  renderBody,
}: {
  readonly file: DiffFileSummary
  readonly index: number
  readonly scroller: HTMLElement | null
  readonly largestBytes: number | undefined
  readonly renderBody: (index: number) => ReactNode
}) {
  const [shown, setShown] = useState(false)
  const [opened, setOpened] = useState(false)
  const watch = useCallback(
    (element: HTMLDivElement | null) => {
      if (element === null || scroller === null) return undefined
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) setShown(true)
        },
        { root: scroller, rootMargin: "800px 0px" },
      )
      observer.observe(element)
      return () => observer.disconnect()
    },
    [scroller],
  )
  if (largestBytes !== undefined && file.sizeBytes > largestBytes)
    return (
      <DiffFileNote>
        This file's changes are too large to show here. Download the diff to
        read them.
      </DiffFileNote>
    )
  const folded =
    file.additions + file.deletions > FOLDED_CHANGED_LINES ||
    file.sizeBytes > FOLDED_BYTES
  if (folded && !opened)
    return (
      <DiffFileNote>
        <span {...stylex.props(s.bodyNoteText)}>
          This file has a large diff, so it isn't shown until you load it.
        </span>
        <Button size="card" onPress={() => setOpened(true)}>
          Load diff
        </Button>
      </DiffFileNote>
    )
  if (!shown)
    return (
      <div ref={watch}>
        <DiffFilePlaceholder lines={file.lines} />
      </div>
    )
  return renderBody(index)
}

export function DocumentDiff({
  name,
  files,
  largestBytes,
  renderBody,
}: {
  readonly name: string
  readonly files: ReadonlyArray<DiffFileSummary> | undefined
  readonly largestBytes?: number
  readonly renderBody: (index: number) => ReactNode
}) {
  const [selected, setSelected] = useState<number>()
  const [filter, setFilter] = useState("")
  const [scrollerRef, edges] = useScrollEdges<HTMLDivElement>()
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const cards = useRef(new Map<number, HTMLDivElement>())
  const attachScroller = useCallback(
    (element: HTMLDivElement | null) => {
      if (element === null) return undefined
      setScroller(element)
      const release = scrollerRef(element)
      return () => {
        setScroller(null)
        if (typeof release === "function") release()
      }
    },
    [scrollerRef],
  )
  const showsTree = files !== undefined && files.length > 1
  return (
    <div {...stylex.props(s.layout)}>
      <div
        ref={attachScroller}
        tabIndex={0}
        aria-label={`${name} content`}
        {...stylex.props(
          s.scroller,
          edges.below && modal.fadeBelow,
          edges.above && s.fadeAbove,
          edges.above && edges.below && s.fadeBoth,
        )}
      >
        {files === undefined ? (
          <p {...stylex.props(preview.status)} role="status">
            Loading changes…
          </p>
        ) : (
          <div {...stylex.props(s.files, showsTree && s.filesBesideTree)}>
            {files.map((file, index) => {
              if (!diffFileMatches(file, filter)) return null
              const alone = file.binary || file.lines === 0
              return (
                <div
                  key={`${index}:${file.previousPath ?? ""}:${file.path}`}
                  ref={(element) => {
                    if (element) cards.current.set(index, element)
                    else cards.current.delete(index)
                  }}
                  {...stylex.props(s.file)}
                >
                  <DiffFileHeader file={file} alone={alone} />
                  {alone ? null : (
                    <div {...stylex.props(s.fileBody)}>
                      <DiffFileSlot
                        file={file}
                        index={index}
                        scroller={scroller}
                        largestBytes={largestBytes}
                        renderBody={renderBody}
                      />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
      {showsTree ? (
        <DiffFileTree
          files={files}
          filter={filter}
          onFilterChange={setFilter}
          selected={selected}
          onSelect={(index) => {
            setSelected(index)
            cards.current.get(index)?.scrollIntoView({ block: "start" })
          }}
        />
      ) : null}
    </div>
  )
}

type ParsedDiff =
  | { readonly kind: "loading" }
  | { readonly kind: "unreadable" }
  | {
      readonly kind: "ready"
      readonly files: ReadonlyArray<FileDiffMetadata>
      readonly summaries: ReadonlyArray<DiffFileSummary>
    }

export function TextDocumentDiff({
  name,
  text,
  fallback,
  onFiles,
}: {
  readonly name: string
  readonly text: string
  readonly fallback: ReactNode
  readonly onFiles: (files: ReadonlyArray<DiffFileSummary>) => void
}) {
  const [parsed, setParsed] = useState<ParsedDiff>({ kind: "loading" })
  const load = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return undefined
      const fiber = Effect.runFork(
        parsedFiles(text).pipe(
          Effect.match({
            onSuccess: ({ files }) => {
              if (files.length === 0) {
                setParsed({ kind: "unreadable" })
                return
              }
              const summaries = files.map(diffFileSummary)
              setParsed({ kind: "ready", files, summaries })
              onFiles(summaries)
            },
            onFailure: () => setParsed({ kind: "unreadable" }),
          }),
        ),
      )
      return () => {
        Effect.runFork(Fiber.interrupt(fiber))
      }
    },
    [text, onFiles],
  )
  if (parsed.kind === "unreadable") return fallback
  return (
    <div ref={load} {...stylex.props(s.layout)}>
      <DocumentDiff
        name={name}
        files={parsed.kind === "ready" ? parsed.summaries : undefined}
        renderBody={(index) =>
          parsed.kind === "ready" ? (
            <DiffFileBody
              file={parsed.files[index]}
              lines={parsed.summaries[index]?.lines ?? 0}
            />
          ) : null
        }
      />
    </div>
  )
}
