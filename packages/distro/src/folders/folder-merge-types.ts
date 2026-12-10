import type { GatewayJsonObject } from "@outer/gate/contracts/common"
import type {
  FolderFileChange,
  FolderMergePreviewHistory,
  FolderTextDiff,
} from "@outer/gate/contracts/space-folders"
import type { SealedEditCopy } from "@outer/gate/contracts/task"
import { Data } from "effect"

export class FolderMergeRefused extends Data.TaggedError("FolderMergeRefused")<{
  readonly code:
    | "not_waiting"
    | "not_authorized"
    | "unsupported"
    | "busy"
    | "unpinned"
    | "uncommitted_edit"
    | "elsewhere"
    | "failed"
  readonly message: string
  readonly moved?: true
  readonly stalled?: true
  readonly approval?: true
  readonly named?: {
    readonly folderId: string
    readonly paths: ReadonlyArray<string>
  }
  readonly cause?: unknown
  readonly headStaysOn?: string | null
}> {}

export type FolderMergeResolution = {
  readonly path: string
  readonly take: "task" | "folder"
}

export type FolderMergeConflict = {
  readonly folderId: string
  readonly folderVersion: {
    readonly versionId: string
    readonly ordinal: number
  }
  readonly paths: ReadonlyArray<string>
}

export type FolderMergeOnto = {
  readonly folderId: string
  readonly folder: string
  readonly onto: string
  readonly revision: string
  readonly paths: ReadonlyArray<string>
  readonly whereStarted?: boolean
  readonly said?: string
}

export type FolderMergeArrived = {
  readonly folderId: string
  readonly versionId: string
  readonly folder: string
  readonly onto: string
  readonly changed: boolean
}

export function ontoSentence(whose: string, line: FolderMergeOnto) {
  const said = line.said === undefined ? "" : ` ${line.said}`
  return line.whereStarted === true
    ? `${whose} changes in ${line.folder} landed on ${line.onto} as ${line.revision}, where its branch started.${said}`
    : `${whose} changes in ${line.folder} are on ${line.onto} as ${line.revision}; the folder's own line is unchanged and the changes still wait to merge there.${said}`
}

export function arrivedSentence(whose: string, arrived: FolderMergeArrived) {
  return arrived.changed
    ? `${whose} changes in ${arrived.folder} landed on ${arrived.onto}, where its branch started; that Task gets them when it pulls.`
    : `${arrived.onto} already holds everything ${whose.toLowerCase()} changes in ${arrived.folder} hold.`
}

export type FolderMergeUnlanded = {
  readonly folderId: string
  readonly folder: string
  readonly code: FolderMergeRefused["code"] | "conflict"
  readonly message: string
  readonly paths: ReadonlyArray<string>
  readonly waits: boolean
}

export type FolderMergeOutcome =
  | {
      readonly outcome: "merged"
      readonly versions: ReadonlyArray<{
        readonly folderId: string
        readonly versionId: string
        readonly ordinal: number
        readonly line?: string
        readonly note?: string
        readonly revision?: string
        readonly folder?: string
        readonly published?: string
      }>
      readonly refused: ReadonlyArray<{
        readonly folderId: string
        readonly versionId: string
      }>
      readonly onto: ReadonlyArray<FolderMergeOnto>
      readonly folderWait: string | null
      readonly unlanded?: ReadonlyArray<FolderMergeUnlanded>
      readonly arrived?: ReadonlyArray<FolderMergeArrived>
      readonly told?: ReadonlyArray<string>
    }
  | {
      readonly outcome: "conflict"
      readonly conflicts: ReadonlyArray<FolderMergeConflict>
    }
  | {
      readonly outcome: "clean"
      readonly changes: ReadonlyArray<{
        readonly folderId: string
        readonly paths: ReadonlyArray<string>
        readonly history?: FolderMergePreviewHistory | undefined
        readonly diff?: FolderMergePreviewDiff | undefined
      }>
      readonly unlanded?: ReadonlyArray<FolderMergeUnlanded>
    }

export type FolderMergePreviewDiff = {
  readonly changes: ReadonlyArray<FolderFileChange>
  readonly textDiffs: ReadonlyArray<FolderTextDiff>
  readonly truncated: boolean
}

export type FolderMergeRequest = {
  readonly taskId: string
  readonly copies?: ReadonlyArray<SealedEditCopy> | undefined
  readonly preview?: boolean | undefined
  readonly commitsOnly?: boolean | undefined
  readonly diffs?: boolean | undefined
  readonly resolutions?: ReadonlyArray<FolderMergeResolution> | undefined
  readonly options?: GatewayJsonObject | undefined
}

const SEALED_NOTE_CHARACTERS_MAX = 1000

export function boundedNote(note: string) {
  const plain = note
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
  return plain.length > SEALED_NOTE_CHARACTERS_MAX
    ? `${plain.slice(0, SEALED_NOTE_CHARACTERS_MAX)}…`
    : plain
}
