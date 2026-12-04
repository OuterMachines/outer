import type {
  FolderFileChange,
  FolderMergePreviewHistory,
  FolderTextDiff,
} from "@outer/gate/contracts/space-folders"
import { MESSAGE_FILES_DIRECTORY } from "@outer/gate/contracts/message-send"
import type { FolderMergePreviewDiff } from "#outer/folders/folder-merge-types"

const MERGE_PREVIEW_FILE_BYTES_MAX = 2 * 1_048_576
export const MERGE_PREVIEW_SHOWN_BYTES_MAX = 24 * 1024

type MergePreviewFolder = {
  readonly folderId: string
  readonly folder: string
  readonly paths: ReadonlyArray<string>
  readonly history?: FolderMergePreviewHistory | undefined
  readonly diff?: FolderMergePreviewDiff | undefined
}

type PreviewFile = {
  readonly path: string
  readonly status: FolderFileChange["status"] | null
  readonly bytesBefore: number | null
  readonly bytesAfter: number | null
  readonly diff: string | null
  readonly notShown?: string
}

const withheldReasons = {
  binary: "binary",
  oversized: "too big to show",
  redacted: "withheld by the folder's provider",
  failed: "could not be read",
} satisfies Record<Exclude<FolderTextDiff["disposition"], "rendered">, string>

function byteLength(text: string) {
  return new TextEncoder().encode(text).byteLength
}

function sizes(file: Pick<PreviewFile, "bytesBefore" | "bytesAfter">) {
  const shown = (bytes: number | null) =>
    bytes === null ? "none" : `${bytes.toLocaleString("en-US")} bytes`
  return `${shown(file.bytesBefore)} -> ${shown(file.bytesAfter)}`
}

function folderFiles(folder: MergePreviewFolder) {
  if (folder.diff === undefined)
    return folder.paths.map(
      (path): PreviewFile & { readonly rendered: string | null } => ({
        path,
        status: null,
        bytesBefore: null,
        bytesAfter: null,
        diff: null,
        rendered: null,
        notShown: "its folder is on another computer, which names paths only",
      }),
    )
  const diffs = new Map(folder.diff.textDiffs.map((diff) => [diff.path, diff]))
  return folder.diff.changes.map(
    (change): PreviewFile & { readonly rendered: string | null } => {
      const text = diffs.get(change.path)
      const rendered =
        text?.disposition === "rendered" && text.unifiedDiff !== null
          ? text.unifiedDiff
          : null
      return {
        path: change.path,
        status: change.status,
        bytesBefore: change.previousByteLength,
        bytesAfter: change.nextByteLength,
        diff: null,
        rendered,
        ...(rendered !== null
          ? {}
          : {
              notShown:
                text === undefined || text.disposition === "rendered"
                  ? "could not be read"
                  : withheldReasons[text.disposition],
            }),
      }
    },
  )
}

export function mergePreviewFileName(at: string) {
  return `${MESSAGE_FILES_DIRECTORY}/merge-preview-${at.replace(/[^0-9]/gu, "").slice(0, 17)}.diff`
}

export function mergePreview(input: {
  readonly folders: ReadonlyArray<MergePreviewFolder>
  readonly at: string
}) {
  let fileLeft = MERGE_PREVIEW_FILE_BYTES_MAX
  let shownLeft = MERGE_PREVIEW_SHOWN_BYTES_MAX
  const patches: Array<string> = []
  const listed = input.folders.map((folder) => {
    const files = folderFiles(folder).map(
      ({ rendered, ...file }): PreviewFile => {
        if (rendered === null) return file
        const bytes = byteLength(rendered) + 1
        if (bytes > fileLeft)
          return { ...file, notShown: "over the preview file's 2 MiB" }
        fileLeft -= bytes
        patches.push(rendered)
        if (bytes > shownLeft)
          return { ...file, notShown: "in the preview file only" }
        shownLeft -= bytes
        return { ...file, diff: rendered }
      },
    )
    return {
      folderId: folder.folderId,
      folder: folder.folder,
      files,
      truncated: folder.diff?.truncated ?? false,
      ...(folder.history === undefined ? {} : { history: folder.history }),
    }
  })
  const header = [
    `# What merging this Task's changes would land, read at ${input.at}.`,
    "# The Task's copy and its folders may change before the merge itself.",
    ...listed.flatMap((folder) => [
      "#",
      `# ${folder.folder}: ${folder.files.length} ${folder.files.length === 1 ? "file" : "files"}${folder.truncated ? " listed; more changed than the folder lists, and the merge lands them all" : ""}`,
      ...folder.files.map(
        (file) =>
          `#   ${file.status ?? "changed"} ${file.path}${file.status === null ? "" : ` (${sizes(file)})`}${file.notShown === undefined || file.notShown === "in the preview file only" ? "" : `: ${file.notShown}, not shown`}`,
      ),
    ]),
  ]
  const text = `${[...header, "", ...patches].join("\n")}\n`
  return {
    text,
    folders: listed,
    inFileOnly: listed.some((folder) =>
      folder.files.some((file) => file.notShown === "in the preview file only"),
    ),
  }
}
