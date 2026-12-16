import {
  environmentSourcedCommand,
  type WorkspaceWriteCommandSandbox,
  workspaceWriteSandboxedCommand,
} from "@outer/services/sandbox"
import type { HarnessApproval } from "@outer/gate/contracts/space-place-permission"
import type { ToolAnnotations } from "@outer/gate/contracts/callable-admission"
import { FOLDER_INSTRUCTIONS_DEFAULT_MAX_BYTES } from "@outer/gate/contracts/folder-instructions"
import { MESSAGE_FILES_DIRECTORY } from "@outer/gate/contracts/message-send"
import { OUTSIDE_SANDBOX_PERMISSION } from "@outer/gate/contracts/place-server"
import {
  boundedFolderInstructions,
  folderInstructionsFile,
  type FolderInstructionsFile,
} from "#runner-host/folder-instructions"
import { ACCOUNT_COPY_DIRECTORY } from "@outer/gate/contracts/account-settings"
import {
  executionTaskFolderOf,
  TASK_FOLDER_TARGET_PATH,
} from "@outer/gate/contracts/space-folders"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { RunnerHarnessToolAuthority } from "@outer/invocation-runtime-protocol"
import {
  type ExecutorDefinition,
  type ExecutorOwnFile,
  type ExecutorPorts,
  workspaceRefusal,
} from "@outer/processor/executor"
import type { ProcessorToolDefinition } from "@outer/processor"
import type { HostToolInventoryEntry } from "#runner-host/tool-runtime"
import {
  type ProcessorHarnessCallRuntime,
  type ProcessorHarnessNativeToolDecision,
  type ProcessorHarnessNativeToolRequest,
  ProcessorHarnessNativeToolRequestSchema,
  type ProcessorHarnessNativeToolResult,
  type ProcessorHarnessSettings,
} from "@outer/processor/harness-runtime"
import {
  assertHarnessToolInvocationAllowed,
  harnessNativeToolAddress,
  HarnessToolCapabilityManifestSchema,
  type HarnessToolCapability,
} from "@outer/services/processor"
import {
  hookInputOf,
  hookJsonOf,
  type SandboxProcessorExecution,
  type SandboxRunInput,
  sandboxFolderExecutionHostMounts,
} from "@outer/services/sandbox"
import { readOnlyTool, toolCallNeedsApproval } from "@outer/services/tool"
import { canonicalJson } from "@outer/utils/canonical-json"
import { wellFormedValue } from "@outer/utils/well-formed-text"
import type { RunnerHostBridgeApi } from "@outer/invocation-runtime/tools/host-bridge"
import {
  keepOwnFiles,
  ownFilesFolderNow,
} from "@outer/invocation-runtime/host/tool-files"
import { Data, Effect, Option, Result, Schema } from "effect"
import {
  afterHooks,
  appendTrailersToToolResult,
  beforeHooks,
} from "@outer/invocation-runtime/host/tool-call-hooks"

const REFUSED_WRITE =
  /operation not permitted|read-only file system|permission denied/iu

function readOnlyNote(links: ReadonlyArray<string>) {
  return `Outer: ${links.join(", ")} is read-only for this Task, so nothing can change there.`
}

export function harnessApprovalOf(
  input: Pick<SandboxRunInput, "harnessApproval">,
): HarnessApproval {
  return (
    input.harnessApproval ?? {
      choice: "ask_for_approval",
      sandbox: "none",
      commandNetwork: false,
    }
  )
}

export class NativeHarnessRuntimeAdmissionError extends Data.TaggedError(
  "NativeHarnessRuntimeAdmissionError",
)<{
  readonly message: string
}> {}

type HarnessExecutorClass = "boundary_verified" | "unconfined"

export function nativeHarnessIdentity(
  processorExecution: SandboxProcessorExecution | undefined,
):
  | { readonly harnessId: string; readonly executorClass: HarnessExecutorClass }
  | undefined {
  const isNative = Boolean(
    processorExecution && "entryPath" in processorExecution,
  )
  const harnessId = processorExecution?.harnessId?.trim()
  if (processorExecution?.executorClass === "boundary_verified" && !harnessId)
    throw new NativeHarnessRuntimeAdmissionError({
      message:
        "Boundary-verified Processor execution requires a host-materialized native entry and harness identity.",
    })
  if (!harnessId) return undefined
  if (!isNative) {
    if (processorExecution?.executorClass === "boundary_verified")
      throw new NativeHarnessRuntimeAdmissionError({
        message:
          "Boundary-verified Processor execution requires a host-materialized native entry and harness identity.",
      })
    return undefined
  }
  const executorClass = processorExecution?.executorClass
  if (executorClass !== "boundary_verified" && executorClass !== "unconfined")
    return undefined
  return { harnessId, executorClass }
}

function deny(input: {
  readonly harnessId: string
  readonly toolName: string
  readonly reason: Extract<
    ProcessorHarnessNativeToolDecision,
    { readonly decision: "deny" }
  >["reason"]
  readonly message: string
}): ProcessorHarnessNativeToolDecision {
  return { decision: "deny", ...input }
}

const SHELL_PROGRAMS = [
  "bash",
  "sh",
  "zsh",
  "/bin/bash",
  "/bin/sh",
  "/bin/zsh",
  "/usr/bin/bash",
  "/usr/bin/sh",
  "/usr/bin/zsh",
]

function sandboxedCommandArgument(
  value: Schema.Schema.Type<typeof Schema.Unknown>,
  wrap: (command: string) => string | null,
): string | ReadonlyArray<string> | undefined {
  if (Schema.is(Schema.String)(value)) return wrap(value) ?? undefined
  const words = Schema.decodeUnknownOption(Schema.Array(Schema.String))(value)
  if (Option.isNone(words) || words.value.length === 0) return undefined
  if (words.value.length === 3) {
    const [program, flag, command] = words.value
    if (
      program !== undefined &&
      command !== undefined &&
      SHELL_PROGRAMS.includes(program) &&
      (flag === "-c" || flag === "-lc")
    ) {
      const wrapped = wrap(command)
      return wrapped === null ? undefined : [program, flag, wrapped]
    }
  }
  const wrapped = wrap(words.value.map(shellWord).join(" "))
  return wrapped === null ? undefined : ["/bin/sh", "-c", wrapped]
}

function shellWord(word: string) {
  return "'" + word.replaceAll("'", "'\\''") + "'"
}

function nativeShellCommand(
  value: Schema.Schema.Type<typeof Schema.Unknown>,
): string | undefined {
  if (Schema.is(Schema.String)(value)) return value
  const words = Schema.decodeUnknownOption(Schema.Array(Schema.String))(value)
  if (Option.isNone(words) || words.value.length === 0) return undefined
  const [program, flag, command] = words.value
  if (
    words.value.length === 3 &&
    program !== undefined &&
    SHELL_PROGRAMS.includes(program) &&
    (flag === "-c" || flag === "-lc")
  )
    return command
  return words.value.map(shellWord).join(" ")
}

export function insideWorkspace(
  workspace: string | undefined,
  file: Schema.Schema.Type<typeof Schema.Unknown>,
) {
  return Effect.gen(function* () {
    if (workspace === undefined || !Schema.is(Schema.String)(file)) return false
    if (file.length === 0 || file !== file.trim() || file.includes("\0"))
      return false
    const fs = yield* FileSystem
    const path = yield* Path
    const root = yield* fs.realPath(workspace)
    const within = (candidate: string) =>
      candidate === root || candidate.startsWith(root + path.sep)
    const segments = file.split(path.sep)
    if (segments.includes("..")) return false
    let current = path.isAbsolute(file) ? yield* fs.realPath(path.sep) : root
    let missing = false
    for (const segment of segments) {
      if (segment.length === 0 || segment === ".") continue
      const next = path.join(current, segment)
      if (!missing) {
        const link = yield* fs.readLink(next).pipe(Effect.option)
        if (Option.isSome(link)) {
          current = yield* fs.realPath(next)
          continue
        }
        missing = Option.isNone(yield* fs.stat(next).pipe(Effect.option))
      }
      current = next
    }
    return within(current)
  }).pipe(
    Effect.catch(() => Effect.succeed(false)),
    Effect.provide(BunFileSystem.layer),
    Effect.provide(BunPath.layer),
  )
}

const patchHeaders = [
  "*** Add File: ",
  "*** Delete File: ",
  "*** Update File: ",
] as const

function patchPaths(patch: string): ReadonlyArray<string> | null {
  const lines = patch
    .trim()
    .split("\n")
    .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line))
  const heredoc =
    lines.length >= 4 &&
    ["<<EOF", "<<'EOF'", '<<"EOF"'].includes(lines[0] ?? "") &&
    (lines.at(-1) ?? "").endsWith("EOF")
  const body = heredoc ? lines.slice(1, -1) : lines
  if (body[0]?.trim() !== "*** Begin Patch") return null
  const paths: Array<string> = []
  let mode: "started" | "add" | "delete" | "update" | "ended" = "started"
  let moved = true
  for (const line of body.slice(1)) {
    if (mode === "ended") return null
    const header: string = mode === "update" ? line.trimEnd() : line.trim()
    if (header === "*** End Patch") {
      mode = "ended"
      continue
    }
    if (header.startsWith("*** Environment ID:")) continue
    const marker: string | undefined = patchHeaders.find((candidate) =>
      header.startsWith(candidate),
    )
    if (marker !== undefined) {
      const target = header.slice(marker.length).trim()
      if (target.length === 0) return null
      paths.push(target)
      mode =
        marker === "*** Add File: "
          ? "add"
          : marker === "*** Delete File: "
            ? "delete"
            : "update"
      moved = mode !== "update"
      continue
    }
    if (mode === "update") {
      if (!moved && header.startsWith("*** Move to: ")) {
        const target = header.slice("*** Move to: ".length).trim()
        if (target.length === 0) return null
        paths.push(target)
        moved = true
        continue
      }
      moved = true
      continue
    }
    if (mode === "add" && line.startsWith("+")) continue
    return null
  }
  return mode === "ended" ? paths : null
}

function patchInsideWorkspace(
  workspace: string | undefined,
  patch: Schema.Schema.Type<typeof Schema.Unknown>,
) {
  return Effect.gen(function* () {
    if (!Schema.is(Schema.String)(patch)) return false
    const paths = patchPaths(patch)
    if (paths === null || paths.length === 0) return false
    for (const path of paths) {
      if (!(yield* insideWorkspace(workspace, path))) return false
    }
    return true
  })
}

type HookedInput = Parameters<typeof afterHooks>[0]["input"]

type NativeToolArguments = NonNullable<
  ProcessorHarnessNativeToolRequest["arguments"]
>

export type HarnessFolderView = {
  readonly link: string
  readonly name: string
}

export function harnessFolderViews(
  input: Pick<
    SandboxRunInput,
    "folderExecutionDirectory" | "temporaryAdditionalMounts"
  >,
): ReadonlyArray<HarnessFolderView> {
  const directory = input.folderExecutionDirectory
  if (directory?.kind !== "folder_workspace") return []
  const onDisk = directory.mounts.flatMap((mount) =>
    mount.placement === "on_disk" ? [mount] : [],
  )
  if (onDisk.length === 0) return []
  const hosts = sandboxFolderExecutionHostMounts(input)
  return onDisk.flatMap((mount) => {
    const host = hosts.find(
      (candidate) => candidate.folderId === mount.folderId,
    )
    return host === undefined
      ? []
      : [{ link: host.hostPath, name: mount.folderName }]
  })
}

function folderPathsTurnText(
  input: Pick<
    SandboxRunInput,
    "folderExecutionDirectory" | "temporaryAdditionalMounts"
  >,
) {
  return folderPathsSentence(
    harnessFolderViews(input).map((view) => ({
      name: view.name,
      path: view.link,
    })),
  )
}

function folderPathsSentence(
  folders: ReadonlyArray<{
    readonly name: string
    readonly path: string | undefined
  }>,
) {
  const known = folders.flatMap((folder) =>
    folder.path === undefined ? [] : [`${folder.name}/ is ${folder.path}`],
  )
  const unknown = folders.flatMap((folder) =>
    folder.path === undefined ? [`${folder.name}/`] : [],
  )
  return [
    known.length === 0
      ? ""
      : ` This Task's Folders are at these paths: ${known.join(", ")}.`,
    unknown.length === 0
      ? ""
      : ` ${unknown.join(", ")} ${unknown.length === 1 ? "has" : "have"} no path here until checkout puts ${unknown.length === 1 ? "it" : "them"} here, and its answer names where.`,
  ].join("")
}

function accountFilesSentence(folderName: string) {
  return `Read account files with the Task file tool at ${ACCOUNT_COPY_DIRECTORY}/ (${folderName}/${ACCOUNT_COPY_DIRECTORY}/ after checkout). Edits request approval on merge.`
}

function accountFilesGoneSentence(folderName: string) {
  return `Account files: ${folderName}/${ACCOUNT_COPY_DIRECTORY}/ after checkout; edits request approval on merge.`
}

export function accountFilesInstruction(
  directory: SandboxRunInput["folderExecutionDirectory"],
) {
  if (directory?.kind !== "folder_workspace") return []
  return directory.mounts.flatMap((mount) =>
    mount.placement === "on_disk" && mount.accountFiles !== undefined
      ? [
          {
            text: accountFilesSentence(mount.folderName),
            gone: accountFilesGoneSentence(mount.folderName),
          },
        ]
      : [],
  )
}

function foldersInTaskFolder(named: string) {
  return `Task Folders: ${named} (in cwd).`
}

export function placeFoldersInstruction(
  input: Pick<SandboxRunInput, "folderExecutionDirectory">,
) {
  const directory = input.folderExecutionDirectory
  if (directory?.kind !== "folder_workspace" || directory.mounts.length === 0)
    return []
  return [
    foldersInTaskFolder(
      directory.mounts.map((mount) => `${mount.folderName}/`).join(", "),
    ),
  ]
}

export function foldersInstruction(
  input: Pick<SandboxRunInput, "folderExecutionDirectory">,
) {
  const directory = input.folderExecutionDirectory
  if (directory?.kind !== "folder_workspace" || directory.mounts.length === 0)
    return []
  const named = directory.mounts
    .map((mount) => `${mount.folderName}/`)
    .join(", ")
  if (directory.mounts.every((mount) => mount.placement === "on_disk"))
    return [foldersInTaskFolder(named)]
  return [`Task Folders: ${named} (see turn message for paths).`]
}

export function messageFilesInstruction(
  input: Pick<SandboxRunInput, "folderExecutionDirectory">,
) {
  const taskFolder = onDiskTaskFolder(input)
  return taskFolder === undefined
    ? []
    : [
        `Message files are in ${MESSAGE_FILES_DIRECTORY}/. Before checkout, read them with the Task file tool.`,
      ]
}

const CHECKOUT_NOTE =
  "Use the Task file tool to read, list and search Folders before checkout. Check out just the Folders you need to work on this Task's branch here. Only changes on that branch merge into the Space."

function within(folder: string, path: string) {
  return path === folder || path.startsWith(`${folder}/`)
}

export function taskFolderTurnText(
  input: Pick<
    SandboxRunInput,
    "folderExecutionDirectory" | "temporaryAdditionalMounts"
  >,
  startFolder: string,
) {
  const taskFolder = onDiskTaskFolder(input)
  if (taskFolder === undefined) return undefined
  const withTask = withTaskFolderOf(input)
  if (
    startFolder.startsWith("/") &&
    !within(taskFolder, startFolder) &&
    (withTask?.folder === undefined || !within(withTask.folder, startFolder))
  )
    return placeTaskFolderTurnText(input, startFolder, "", new Map())
  const directory = input.folderExecutionDirectory
  const writable =
    directory?.kind === "folder_workspace"
      ? directory.mounts.flatMap((mount) =>
          mount.placement === "on_disk" && mount.access === "read_write"
            ? [mount]
            : [],
        )
      : []
  const copiesOnEdit = writable.length === 0 ? "" : ` ${CHECKOUT_NOTE}`
  return taskFolderSentences({
    taskFolder,
    temporary: `${taskFolder}/${TASK_TEMPORARY_FOLDER}`,
    withTask,
    copiesOnEdit,
    paths: folderPathsTurnText(input),
  })
}

function primaryMountOf(
  input: Pick<SandboxRunInput, "folderExecutionDirectory">,
) {
  const directory = input.folderExecutionDirectory
  return directory?.kind === "folder_workspace"
    ? directory.mounts.find(
        (mount) => mount.folderId === directory.primaryFolderId,
      )
    : undefined
}

export function placeTaskFolderTurnText(
  input: Pick<SandboxRunInput, "folderExecutionDirectory">,
  placeFolder: string | undefined,
  place: string,
  folderDirectories: ReadonlyMap<string, string>,
) {
  const onDisk = onDiskTaskFolder(input)
  const primary = primaryMountOf(input)
  const directory = input.folderExecutionDirectory
  const startFolder = `the folder your tools start in, in ${place}`
  if (primary === undefined || directory?.kind !== "folder_workspace")
    return `Your Task folder is ${placeFolder ?? startFolder}. ${HOME_NOTE}`
  const withTask = onDisk === undefined ? undefined : withTaskFolderOf(input)
  return Effect.runSync(
    Path.pipe(
      Effect.map((path) => {
        const known = placeFolder !== undefined && path.isAbsolute(placeFolder)
        const ownPaths =
          known && placeFolder !== onDisk && placeFolder !== withTask?.folder
        const named =
          ownPaths || placeFolder === undefined
            ? placeFolder
            : (onDisk ?? placeFolder)
        return taskFolderSentences({
          taskFolder: named ?? startFolder,
          temporary:
            named === undefined
              ? undefined
              : `${named}/${TASK_TEMPORARY_FOLDER}`,
          withTask: ownPaths ? undefined : withTask,
          copiesOnEdit: directory.mounts.some(
            (mount) => mount.access === "read_write",
          )
            ? ` ${CHECKOUT_NOTE}`
            : "",
          paths: folderPathsSentence(
            directory.mounts.map((mount) => ({
              name: mount.folderName,
              path:
                folderDirectories.get(mount.folderId) ??
                (placeFolder === undefined
                  ? undefined
                  : mount.placement === "on_disk" && !ownPaths
                    ? path.join(mount.taskFolder, mount.folderName)
                    : known
                      ? path.join(placeFolder, mount.folderName)
                      : undefined),
            })),
          ),
        })
      }),
      Effect.provide(BunPath.layer),
    ),
  )
}

const HOME_NOTE =
  "In a place on the person's own computer, ~ in your shell is their home, with their own logins and settings. In a sandbox it is this Task's own, which goes when the Task ends, and in a VM it is the VM's. Tell the person where a file is by its full path."

function taskFolderSentences(input: {
  readonly taskFolder: string
  readonly temporary: string | undefined
  readonly withTask: ReturnType<typeof withTaskFolderOf>
  readonly copiesOnEdit: string
  readonly paths: string
}) {
  const { taskFolder, temporary, withTask, copiesOnEdit, paths } = input
  if (withTask === undefined)
    return `Your Task folder is ${taskFolder}. Put scratch files in ${temporary ?? `its ${TASK_TEMPORARY_FOLDER}/ folder`}, which is $TMPDIR in your shell, not in /tmp; it is removed when this Task ends. ${HOME_NOTE}${copiesOnEdit}${paths}`
  const access =
    withTask.access === "read_only"
      ? `You run read-only: nothing you run can write any file, there or anywhere else, but your own ${TASK_TEMPORARY_FOLDER} folder${temporary === undefined ? "" : `, ${temporary}`}.`
      : "You may change its files. If that Task is running, message it first with tools.tasks.sendMessage."
  const where =
    withTask.folder === undefined
      ? "this computer keeps no folder of it now: a Task's folder is removed when it settles, and its edits reach the Space folder when they are merged."
      : `its folder is ${withTask.folder}, also in ${WITH_TASK_FOLDER_VARIABLE} in your shell.`
  return `Your Task folder is ${taskFolder}. You run with Task ${withTask.taskId}, in its instance: ${where} ${access} ${HOME_NOTE}${withTask.access === "read_only" ? "" : copiesOnEdit}${paths}`
}

const FOLDER_INSTRUCTIONS_FILE = "AGENTS.md"

function foldersBelow(root: string, folderPath: string) {
  if (folderPath === root) return []
  return folderPath.startsWith(`${root}/`)
    ? folderPath.slice(root.length + 1).split("/")
    : undefined
}

export function folderInstructionsMaxBytes(
  input: Pick<SandboxRunInput, "folderInstructionsMaxBytes">,
) {
  return (
    input.folderInstructionsMaxBytes ?? FOLDER_INSTRUCTIONS_DEFAULT_MAX_BYTES
  )
}

export function folderInstructionsTurnText(
  input: Pick<
    SandboxRunInput,
    "folderExecutionDirectory" | "folderInstructionsMaxBytes"
  >,
  startFolder: string,
) {
  return Effect.gen(function* () {
    const directory = input.folderExecutionDirectory
    if (directory?.kind !== "folder_workspace") return undefined
    const primary = directory.mounts.find(
      (mount) => mount.folderId === directory.primaryFolderId,
    )
    const segments =
      primary === undefined
        ? undefined
        : directory.cwd === TASK_FOLDER_TARGET_PATH
          ? []
          : foldersBelow(primary.targetPath, directory.cwd)
    if (primary === undefined || segments === undefined) return undefined
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const root =
      primary.placement === "on_disk"
        ? path.join(primary.taskFolder, primary.folderName)
        : segments.reduce((folderPath) => path.dirname(folderPath), startFolder)
    const chain = segments.reduce<ReadonlyArray<ReadonlyArray<string>>>(
      (walked, segment) => [...walked, [...(walked.at(-1) ?? []), segment]],
      [[]],
    )
    const found = yield* Effect.forEach(chain, (inside) => {
      const file = path.join(root, ...inside, FOLDER_INSTRUCTIONS_FILE)
      return fileSystem.stat(file).pipe(
        Effect.flatMap((info) =>
          info.type === "File"
            ? fileSystem.readFileString(file)
            : Effect.succeed(""),
        ),
        Effect.catchReason("PlatformError", "NotFound", () =>
          Effect.succeed(""),
        ),
        Effect.map((content) =>
          folderInstructionsFile(
            [primary.folderName, ...inside, FOLDER_INSTRUCTIONS_FILE].join("/"),
            content,
          ),
        ),
      )
    })
    return folderInstructionsText(found, folderInstructionsMaxBytes(input))
  })
}

export function taskFolderRootInstructions(
  input: Pick<SandboxRunInput, "folderExecutionDirectory">,
  folderName: string,
) {
  return Effect.gen(function* () {
    const directory = input.folderExecutionDirectory
    if (directory?.kind !== "folder_workspace") return undefined
    const mount = directory.mounts.find(
      (candidate) =>
        candidate.placement === "on_disk" &&
        candidate.folderName === folderName,
    )
    if (mount?.placement !== "on_disk") return undefined
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const file = path.join(
      mount.taskFolder,
      folderName,
      FOLDER_INSTRUCTIONS_FILE,
    )
    const info = yield* fileSystem.stat(file)
    return info.type === "File"
      ? folderInstructionsFile(
          rootInstructionsLabel(folderName),
          yield* fileSystem.readFileString(file),
        )
      : undefined
  }).pipe(Effect.orElseSucceed(() => undefined))
}

export function rootInstructionsLabel(folderName: string) {
  return `${folderName}/${FOLDER_INSTRUCTIONS_FILE}`
}

export const PLACE_FOLDER_INSTRUCTIONS_READ_BYTES = 1_048_576

export type PlaceFileStart = {
  readonly content: string
  readonly size: number
}

export function placeFolderInstructionsTurnText(input: {
  readonly run: Pick<
    SandboxRunInput,
    "folderExecutionDirectory" | "folderInstructionsMaxBytes"
  >
  readonly placeFolder: string
  readonly read: (path: string) => Promise<PlaceFileStart | undefined>
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const label = [
      primaryMountOf(input.run)?.folderName ?? path.basename(input.placeFolder),
      FOLDER_INSTRUCTIONS_FILE,
    ].join("/")
    const found = yield* Effect.promise(() =>
      input.read(path.join(input.placeFolder, FOLDER_INSTRUCTIONS_FILE)),
    )
    return folderInstructionsText(
      found === undefined
        ? []
        : [folderInstructionsFile(label, found.content, found.size)],
      folderInstructionsMaxBytes(input.run),
    )
  })
}

function folderInstructionsText(
  found: ReadonlyArray<FolderInstructionsFile>,
  maxBytes: number,
) {
  const { sections } = boundedFolderInstructions(
    found.filter((entry) => entry.content.trim().length > 0),
    maxBytes,
  )
  return sections.length === 0
    ? undefined
    : [
        "These AGENTS.md files hold instructions for the Folder each one is in, named by its path from that Folder's name, and each applies to work in its own Folder:",
        ...sections,
      ].join("\n\n")
}

const FOLDER_INSTRUCTIONS_TOLD_FOLDER = "folder-instructions-told"

export type FolderInstructionsSession = {
  readonly processorDir: string
  readonly harness: string
  readonly sessionId: string
}

function folderInstructionsToldFile(session: FolderInstructionsSession) {
  return Effect.map(Path, (path) =>
    path.join(
      session.processorDir,
      FOLDER_INSTRUCTIONS_TOLD_FOLDER,
      encodeURIComponent(session.harness),
      encodeURIComponent(session.sessionId),
    ),
  )
}

export type HandedFolderInstructions = {
  readonly label: string
  readonly content: string
  readonly cutAt?: number | undefined
}

export type FolderInstructionsTold =
  | { readonly kind: "unknown" }
  | {
      readonly kind: "known"
      readonly text: string | undefined
      readonly handed: ReadonlyArray<HandedFolderInstructions>
    }

export const FOLDER_INSTRUCTIONS_UNKNOWN: FolderInstructionsTold = {
  kind: "unknown",
}

const FOLDER_INSTRUCTIONS_REPLACE_EARLIER =
  "The AGENTS.md instructions below replace all AGENTS.md instructions given before."

const FOLDER_INSTRUCTIONS_NO_LONGER_APPLY =
  "The AGENTS.md instructions given before no longer apply."

const FolderInstructionsToldRecordSchema = Schema.fromJsonString(
  Schema.Struct({
    text: Schema.NullOr(Schema.String),
    handed: Schema.optional(
      Schema.Array(
        Schema.Struct({
          label: Schema.String,
          content: Schema.String,
          cutAt: Schema.optional(Schema.Number),
        }),
      ),
    ),
  }),
)

export function folderInstructionsKnown(
  text: string | undefined,
  handed: ReadonlyArray<HandedFolderInstructions> = [],
): FolderInstructionsTold {
  return { kind: "known", text, handed }
}

export function handedFolderInstructionsOf(told: FolderInstructionsTold) {
  return told.kind === "known" ? told.handed : []
}

export function sameFolderInstructionsTold(
  left: FolderInstructionsTold,
  right: FolderInstructionsTold,
) {
  return left.kind === "known" && right.kind === "known"
    ? left.text === right.text &&
        left.handed.length === right.handed.length &&
        left.handed.every(
          (entry, index) =>
            entry.label === right.handed[index]?.label &&
            entry.content === right.handed[index]?.content &&
            entry.cutAt === right.handed[index]?.cutAt,
        )
    : left.kind === right.kind
}

export function folderInstructionsAfterCompaction(
  told: FolderInstructionsTold,
  harnessReads: boolean,
) {
  if (harnessReads && told.kind === "known")
    return folderInstructionsKnown(told.text)
  return told.kind === "known" &&
    (told.text !== undefined || told.handed.length > 0)
    ? FOLDER_INSTRUCTIONS_UNKNOWN
    : told
}

const HANDED_FOLDER_INSTRUCTIONS_HEADING =
  "Checkout returned these AGENTS.md files. Each path starts with the Folder name. Follow its instructions when working in that Folder."

export function folderInstructionsToHand(
  told: FolderInstructionsTold,
  found: ReadonlyArray<FolderInstructionsFile>,
  maxBytes: number,
) {
  const known = told.kind === "known" ? told : undefined
  const fresh = found.filter((entry) => {
    const content = entry.content.trim()
    return (
      content.length > 0 &&
      known?.text?.includes(
        boundedFolderInstructions([entry], maxBytes).sections.join("\n\n"),
      ) !== true &&
      known?.handed.some(
        (handed) =>
          handed.label === entry.label &&
          handed.content === content &&
          (handed.cutAt === undefined || handed.cutAt >= maxBytes),
      ) !== true
    )
  })
  const { sections, cut } = boundedFolderInstructions(fresh, maxBytes)
  return sections.length === 0
    ? undefined
    : {
        text: [HANDED_FOLDER_INSTRUCTIONS_HEADING, ...sections].join("\n\n"),
        told: folderInstructionsKnown(known?.text, [
          ...(known?.handed ?? []).filter(
            (handed) => !fresh.some((entry) => entry.label === handed.label),
          ),
          ...fresh.map((entry) => ({
            label: entry.label,
            content: entry.content.trim(),
            ...(cut.has(entry.label) ? { cutAt: maxBytes } : {}),
          })),
        ]),
      }
}

export function folderInstructionsGivenBack(current: string) {
  return `${FOLDER_INSTRUCTIONS_REPLACE_EARLIER}\n\n${current}`
}

export function folderInstructionsToGive(
  told: FolderInstructionsTold,
  current: string | undefined,
) {
  if (told.kind === "known" && told.text === current) return undefined
  const mayHoldEarlier = told.kind === "unknown" || told.text !== undefined
  if (current === undefined)
    return mayHoldEarlier ? FOLDER_INSTRUCTIONS_NO_LONGER_APPLY : undefined
  return mayHoldEarlier
    ? `${FOLDER_INSTRUCTIONS_REPLACE_EARLIER}\n\n${current}`
    : current
}

export function folderInstructionsLastTold(session: FolderInstructionsSession) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const record = yield* Schema.decodeUnknownEffect(
      FolderInstructionsToldRecordSchema,
    )(
      yield* fileSystem.readFileString(
        yield* folderInstructionsToldFile(session),
      ),
    )
    return folderInstructionsKnown(
      record.text ?? undefined,
      record.handed ?? [],
    )
  }).pipe(Effect.orElseSucceed(() => FOLDER_INSTRUCTIONS_UNKNOWN))
}

export function rememberFolderInstructionsTold(
  session: FolderInstructionsSession,
  told: FolderInstructionsTold,
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const file = yield* folderInstructionsToldFile(session)
    if (told.kind === "unknown") {
      yield* fileSystem.remove(file, { force: true })
      return
    }
    const record = yield* Schema.encodeEffect(
      FolderInstructionsToldRecordSchema,
    )({
      text: told.text ?? null,
      ...(told.handed.length === 0 ? {} : { handed: told.handed }),
    })
    yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true })
    yield* fileSystem.writeFileString(file, record)
  })
}

export const WITH_TASK_FOLDER_VARIABLE = "OUTER_WITH_TASK_FOLDER"

export const TASK_FOLDER_VARIABLE = "OUTER_TASK_FOLDER"

const TASK_TEMPORARY_FOLDER = "temporary"

export function taskTemporaryEnvironment(
  input: Pick<SandboxRunInput, "folderExecutionDirectory">,
): Readonly<Record<string, string>> {
  const taskFolder = executionTaskFolderOf(
    input.folderExecutionDirectory,
  )?.taskFolder
  if (taskFolder === undefined) return {}
  return Effect.runSync(
    Path.pipe(
      Effect.map((path) => {
        const temporary = path.join(taskFolder, TASK_TEMPORARY_FOLDER)
        return {
          HOME: path.join(temporary, "home"),
          TMPDIR: temporary,
          TMP: temporary,
          TEMP: temporary,
        }
      }),
      Effect.provide(BunPath.layer),
    ),
  )
}

export function withTaskFolderOf(
  input: Pick<SandboxRunInput, "folderExecutionDirectory">,
) {
  const directory = input.folderExecutionDirectory
  const withTask =
    directory?.kind === "folder_workspace" || directory?.kind === "task_folder"
      ? directory.withTask
      : undefined
  if (withTask === undefined) return undefined
  return withTask.folder === undefined
    ? { taskId: withTask.taskId, access: withTask.access }
    : {
        taskId: withTask.taskId,
        access: withTask.access,
        folder: withTask.folder,
      }
}

function ownFilesNow(input: Pick<SandboxRunInput, "folderExecutionDirectory">) {
  const runnerFolder = executionTaskFolderOf(input.folderExecutionDirectory)
  return Effect.runPromise(
    ownFilesFolderNow({
      taskFolder: runnerFolder?.taskFolder,
      ownFiles: runnerFolder?.ownFiles,
    }).pipe(
      Effect.provide(BunFileSystem.layer),
      Effect.provide(BunPath.layer),
      Effect.orElseSucceed(() => undefined),
    ),
  )
}

export function ownFilesKept(
  input: Pick<SandboxRunInput, "folderExecutionDirectory">,
  files: ReadonlyArray<ExecutorOwnFile>,
) {
  const runnerFolder = executionTaskFolderOf(input.folderExecutionDirectory)
  return Effect.runPromise(
    keepOwnFiles(
      {
        taskFolder: runnerFolder?.taskFolder,
        ownFiles: runnerFolder?.ownFiles,
      },
      files,
    ).pipe(
      Effect.provide(BunFileSystem.layer),
      Effect.provide(BunPath.layer),
      Effect.orElseSucceed(() => false),
    ),
  )
}

export async function messageFilesOnDisk<
  File extends { readonly path: string },
>(
  input: Pick<SandboxRunInput, "folderExecutionDirectory">,
  files: ReadonlyArray<File> | undefined,
  attached?: string,
): Promise<ReadonlyArray<File & { readonly sourcePath?: string }> | undefined> {
  const taskFolder = onDiskTaskFolder(input)
  if (files === undefined) return files
  if (taskFolder === undefined && attached === undefined) return files
  const own = taskFolder === undefined ? undefined : await ownFilesNow(input)
  return Effect.runPromise(
    Effect.gen(function* () {
      const path = yield* Path
      const fileSystem = yield* FileSystem
      return yield* Effect.forEach(files, (file) =>
        Effect.gen(function* () {
          const inside = file.path.startsWith(`${MESSAGE_FILES_DIRECTORY}/`)
            ? file.path.slice(MESSAGE_FILES_DIRECTORY.length + 1)
            : undefined
          if (own?.inTaskFolder === true && inside !== undefined)
            return { ...file, path: path.join(own.folder, inside) }
          const sent =
            attached === undefined || inside === undefined
              ? undefined
              : path.join(attached, inside)
          if (
            sent !== undefined &&
            (yield* fileSystem
              .exists(sent)
              .pipe(Effect.orElseSucceed(() => false)))
          )
            return { ...file, path: sent, sourcePath: file.path }
          if (taskFolder === undefined) return file
          const held =
            own === undefined || inside === undefined
              ? path.join(taskFolder, file.path)
              : path.join(own.folder, inside)
          return own?.inTaskFolder === true
            ? { ...file, path: held }
            : { ...file, path: held, sourcePath: file.path }
        }),
      )
    }).pipe(Effect.provide(BunPath.layer), Effect.provide(BunFileSystem.layer)),
  )
}

export async function messageFilePathsTold(
  input: Pick<SandboxRunInput, "folderExecutionDirectory">,
  text: string,
  files: ReadonlyArray<{ readonly path: string }> | undefined,
) {
  const placed = await messageFilesOnDisk(input, files)
  if (files === undefined || placed === undefined || placed === files)
    return text
  return files.reduce((told, file, index) => {
    const at = placed[index]
    return at === undefined || at.sourcePath !== undefined
      ? told
      : told.replaceAll(` at ${file.path}`, ` at ${at.path}`)
  }, text)
}

export async function programFolderViews(
  input: Pick<SandboxRunInput, "folderExecutionDirectory">,
  skillsDir?: string,
) {
  const directory = input.folderExecutionDirectory
  const taskFolder = executionTaskFolderOf(directory)?.taskFolder
  if (taskFolder === undefined) return []
  const accountFiles =
    directory?.kind === "folder_workspace"
      ? directory.mounts.flatMap((mount) =>
          mount.placement === "on_disk" && mount.accountFiles !== undefined
            ? [mount.accountFiles]
            : [],
        )[0]
      : undefined
  const own = await ownFilesNow(input)
  const messageFiles = own?.folder ?? `${taskFolder}/${MESSAGE_FILES_DIRECTORY}`
  const skillsHeld =
    skillsDir !== undefined &&
    own?.inTaskFolder !== true &&
    (await Effect.runPromise(
      FileSystem.pipe(
        Effect.flatMap((fileSystem) => fileSystem.exists(skillsDir)),
        Effect.provide(BunFileSystem.layer),
        Effect.orElseSucceed(() => false),
      ),
    ))
  return [
    {
      mountPoint: `/${MESSAGE_FILES_DIRECTORY}`,
      root: messageFiles,
      writable: true,
    },
    ...(skillsDir === undefined || !skillsHeld
      ? []
      : [
          {
            mountPoint: `/${MESSAGE_FILES_DIRECTORY}/skills`,
            root: skillsDir,
            writable: false,
          },
        ]),
    ...(accountFiles === undefined
      ? []
      : [
          {
            mountPoint: `/${ACCOUNT_COPY_DIRECTORY}`,
            root: accountFiles,
            writable: false,
          },
        ]),
  ]
}

export function onDiskTaskFolder(
  input: Pick<SandboxRunInput, "folderExecutionDirectory">,
) {
  const directory = input.folderExecutionDirectory
  if (directory?.kind !== "folder_workspace") return undefined
  return directory.mounts.flatMap((mount) =>
    mount.placement === "on_disk" ? [mount.taskFolder] : [],
  )[0]
}

export function commandSandboxWritableRoots(
  directories: {
    readonly workspacePrimaryDir: string
    readonly workspaceProcessorDir: string
    readonly workspaceExtraDir: string
  },
  input: Pick<SandboxRunInput, "folderExecutionDirectory">,
) {
  const taskFolder = executionTaskFolderOf(
    input.folderExecutionDirectory,
  )?.taskFolder
  return [
    directories.workspacePrimaryDir,
    directories.workspaceProcessorDir,
    directories.workspaceExtraDir,
    ...(taskFolder === undefined ? [] : [taskFolder]),
    "/tmp",
    ...(process.env.TMPDIR === undefined ? [] : [process.env.TMPDIR]),
  ]
}

export function withRefusedFolderWriteMessage(input: {
  readonly result: string
  readonly folders: ReadonlyArray<HarnessFolderView>
}): string | null {
  return input.folders.length > 0 && REFUSED_WRITE.test(input.result)
    ? `${input.result}\n\n${readOnlyNote(input.folders.map((folder) => folder.link))}`
    : null
}

function makeHarnessNativeToolAuthorizer(input: {
  readonly harnessId: string
  readonly authority: RunnerHarnessToolAuthority | undefined
  readonly authorizePermission: RunnerHostBridgeApi["authorizePermission"]
  readonly recordToolIntent: RunnerHostBridgeApi["recordToolIntent"]
  readonly toolCallHook: RunnerHostBridgeApi["toolCallHook"]
  readonly folders?: ReadonlyArray<HarnessFolderView>
  readonly sourceSpace: string
  readonly workspaceDirectory?: string
  readonly approval: HarnessApproval
  readonly commandSandbox: WorkspaceWriteCommandSandbox
}) {
  const intended = new Map<string, string>()
  const hookedResults = new Map<
    string,
    {
      readonly toolName: string
      readonly input: HookedInput
      readonly required: boolean
    }
  >()
  const admitted = input.authority
    ? Schema.decodeUnknownEffect(HarnessToolCapabilityManifestSchema, {
        onExcessProperty: "error",
      })(input.authority.manifest).pipe(
        Effect.map((manifest) => ({
          manifest,
          tools: input.authority?.tools ?? [],
        })),
        Effect.result,
        Effect.runSync,
      )
    : undefined
  const recordResult = (toolCallId: string): Promise<void> => {
    const toolName = intended.get(toolCallId)
    if (toolName === undefined) return Promise.resolve()
    intended.delete(toolCallId)
    return input
      .recordToolIntent({ toolCallId, toolName, phase: "result" })
      .then(() => undefined)
  }
  const authorizeInPlace = (call: {
    readonly place: string
    readonly toolName: string
    readonly toolCallId: string | undefined
    readonly args: NativeToolArguments
    readonly annotations: ToolAnnotations
    readonly request: ProcessorHarnessNativeToolRequest
  }) =>
    Effect.gen(function* () {
      const { place, toolName, toolCallId, args } = call
      if (toolCallId !== undefined) {
        const intent = yield* Effect.tryPromise(() =>
          input.recordToolIntent({
            toolCallId,
            toolName,
            phase: "intent",
            placeId: place,
          }),
        ).pipe(Effect.option)
        if (intent._tag === "None")
          return deny({
            harnessId: input.harnessId,
            toolName,
            reason: "policy_unavailable",
            message:
              "Outer could not record this call before it runs, so it does not run.",
          })
        if (intent.value.disposition !== "recorded")
          return deny({
            harnessId: input.harnessId,
            toolName,
            reason: "interrupted",
            message:
              intent.value.message ??
              "This call was cut off before and may have run, so it is not run again.",
          })
        intended.set(toolCallId, toolName)
      }
      const command = nativeShellCommand(args.command)
      const patched = Schema.is(Schema.String)(args.patch)
        ? patchPaths(args.patch)
        : null
      const withoutAsking =
        command === undefined &&
        (readOnlyTool(call.annotations) ||
          (yield* patchInsideWorkspace(input.workspaceDirectory, args.patch)))
      if (withoutAsking)
        return {
          decision: "allow" as const,
          harnessId: input.harnessId,
          toolName,
        }
      const authorization = yield* Effect.tryPromise({
        try: () =>
          input.authorizePermission({
            sourceSpace: input.sourceSpace,
            toolName,
            permission:
              command === undefined
                ? "edit"
                : args.outsideSandbox === true
                  ? OUTSIDE_SANDBOX_PERMISSION
                  : "bash",
            patterns:
              command !== undefined
                ? [command]
                : patched !== null
                  ? [...patched]
                  : [JSON.stringify({ toolName, arguments: args })],
            metadata: {
              harnessId: input.harnessId,
              toolName,
              arguments: args,
              decidedByHarness: call.request.decidedByHarness === true,
              reviewedByHarness: call.request.reviewedByHarness === true,
              ...(toolCallId === undefined ? {} : { toolCallId }),
            },
            placeId: place,
            ...(call.request.answerWithinMs === undefined
              ? {}
              : { timeoutMs: call.request.answerWithinMs }),
          }),
        catch: (cause) =>
          cause instanceof Error ? cause.message : String(cause),
      }).pipe(Effect.result)
      if (Result.isFailure(authorization) || !authorization.success.allowed) {
        if (toolCallId !== undefined)
          yield* Effect.tryPromise(() => recordResult(toolCallId)).pipe(
            Effect.ignore,
          )
        return deny({
          harnessId: input.harnessId,
          toolName,
          reason: "tool_disabled",
          message: Result.isFailure(authorization)
            ? `Place authorization failed: ${authorization.failure}`
            : (authorization.success.message ??
              `${place} did not approve this action.`),
        })
      }
      return {
        decision: "allow" as const,
        harnessId: input.harnessId,
        toolName,
      }
    })
  const authorize = (
    request: ProcessorHarnessNativeToolRequest,
  ): Promise<ProcessorHarnessNativeToolDecision> =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(
        ProcessorHarnessNativeToolRequestSchema,
      )(request).pipe(Effect.option)
      const toolName =
        decoded._tag === "Some" ? decoded.value.toolName : "unknown"
      if (decoded._tag === "None")
        return deny({
          harnessId: input.harnessId,
          toolName,
          reason: "policy_invalid",
          message: "Native harness tool request must name one tool.",
        })
      if (!admitted)
        return deny({
          harnessId: input.harnessId,
          toolName,
          reason: "policy_unavailable",
          message: `Native harness ${input.harnessId} has no host-frozen tool manifest for this Attempt.`,
        })
      if (
        Result.isFailure(admitted) ||
        admitted.success.manifest.harnessId !== input.harnessId
      )
        return deny({
          harnessId: input.harnessId,
          toolName,
          reason: "policy_invalid",
          message: `Native harness ${input.harnessId} received an invalid or foreign harness tool authority.`,
        })
      const tool = yield* assertHarnessToolInvocationAllowed({
        manifest: admitted.success.manifest,
        tools: admitted.success.tools,
        toolName,
      }).pipe(Effect.option)
      if (tool._tag === "None")
        return deny({
          harnessId: input.harnessId,
          toolName,
          reason: "tool_disabled",
          message: `${toolName} is not among this Task's tools.`,
        })
      const callHints = tool.value.callHints === true
      const annotations =
        callHints && decoded.value.annotations !== undefined
          ? decoded.value.annotations
          : tool.value.annotations
      const given = decoded.value.arguments
      if (given === undefined)
        return deny({
          harnessId: input.harnessId,
          toolName,
          reason: "policy_invalid",
          message: "A native tool call must carry its arguments.",
        })
      const toolCallId = decoded.value.toolCallId
      const hooked = yield* beforeHooks({
        hook: input.toolCallHook,
        toolName,
        toolCallId: toolCallId ?? null,
        input: hookInputOf(given),
      })
      if (hooked.kind === "refused")
        return deny({
          harnessId: input.harnessId,
          toolName,
          reason: "tool_disabled",
          message: hooked.message,
        })
      if (hooked.changed && decoded.value.runsChangedInput !== true)
        return deny({
          harnessId: input.harnessId,
          toolName,
          reason: "tool_disabled",
          message: `A plugin's tool-call hook changed this ${toolName} call, and the ${input.harnessId} harness runs only the call it made, so the call was refused.`,
        })
      if (
        hooked.afterHooksRequired &&
        (decoded.value.returnsChangedResult !== true ||
          toolCallId === undefined)
      )
        return deny({
          harnessId: input.harnessId,
          toolName,
          reason: "tool_disabled",
          message: `A plugin's tool-call hook must see this ${toolName} call's result, and the ${input.harnessId} harness cannot hand a changed result back, so the call was refused.`,
        })
      const args = hooked.changed ? hooked.input : given
      const place = decoded.value.placeId
      if (place !== undefined || decoded.value.place !== undefined) {
        if (place !== undefined) {
          const decision = yield* authorizeInPlace({
            place,
            toolName,
            toolCallId,
            args,
            annotations,
            request: decoded.value,
          })
          if (decision.decision !== "allow") return decision
        }
        if (
          hooked.afterHooks &&
          decoded.value.returnsChangedResult === true &&
          toolCallId !== undefined
        )
          hookedResults.set(toolCallId, {
            toolName,
            input: hooked.input,
            required: hooked.afterHooksRequired,
          })
        return {
          decision: "allow" as const,
          harnessId: input.harnessId,
          toolName,
          ...(hooked.changed ? { changedArguments: hooked.input } : {}),
        }
      }
      if (toolCallId !== undefined) {
        const intent = yield* Effect.tryPromise(() =>
          input.recordToolIntent({ toolCallId, toolName, phase: "intent" }),
        ).pipe(Effect.option)
        if (intent._tag === "None")
          return deny({
            harnessId: input.harnessId,
            toolName,
            reason: "policy_unavailable",
            message:
              "Outer could not record this call before it runs, so it does not run.",
          })
        if (intent.value.disposition !== "recorded")
          return deny({
            harnessId: input.harnessId,
            toolName,
            reason: "interrupted",
            message:
              intent.value.message ??
              "This call was cut off before and may have run, so it is not run again.",
          })
        intended.set(toolCallId, toolName)
      }
      const command = nativeShellCommand(args.command)
      const confines =
        input.approval.sandbox === "workspace_write" &&
        input.commandSandbox.platform === "darwin"
      const wrap = (shellCommand: string) =>
        confines
          ? workspaceWriteSandboxedCommand(shellCommand, input.commandSandbox)
          : environmentSourcedCommand(shellCommand, input.commandSandbox)
      const wrappedCandidate =
        command !== undefined &&
        decoded.value.decidedByHarness !== true &&
        decoded.value.runsChangedInput === true
          ? sandboxedCommandArgument(args.command, wrap)
          : undefined
      if (
        confines &&
        command !== undefined &&
        decoded.value.decidedByHarness !== true &&
        decoded.value.runsChangedInput === true &&
        wrappedCandidate === undefined
      ) {
        if (toolCallId !== undefined)
          yield* Effect.tryPromise(() => recordResult(toolCallId)).pipe(
            Effect.ignore,
          )
        return deny({
          harnessId: input.harnessId,
          toolName,
          reason: "tool_disabled",
          message:
            "This command could not be confined to the workspace sandbox.",
        })
      }
      const wrapsCommand = wrappedCandidate !== undefined
      const pathTargets = [
        args.file_path,
        args.path,
        args.filePath,
        args.notebook_path,
      ].filter((candidate) => candidate !== undefined)
      const badPathTarget = pathTargets.find(
        (candidate) =>
          typeof candidate !== "string" || candidate.trim().length === 0,
      )
      if (badPathTarget !== undefined) {
        if (toolCallId !== undefined)
          yield* Effect.tryPromise(() => recordResult(toolCallId)).pipe(
            Effect.ignore,
          )
        return deny({
          harnessId: input.harnessId,
          toolName,
          reason: "policy_invalid",
          message: "Invalid path argument: expected a non-empty string.",
        })
      }
      const pathModule = yield* Path
      const aliasPaths = [args.file_path, args.path, args.filePath]
        .filter(
          (candidate): candidate is string => typeof candidate === "string",
        )
        .map((candidate) =>
          input.workspaceDirectory === undefined
            ? candidate
            : pathModule.resolve(input.workspaceDirectory, candidate),
        )
      if (new Set(aliasPaths).size > 1) {
        if (toolCallId !== undefined)
          yield* Effect.tryPromise(() => recordResult(toolCallId)).pipe(
            Effect.ignore,
          )
        return deny({
          harnessId: input.harnessId,
          toolName,
          reason: "policy_invalid",
          message:
            "Provide either file_path or path, not two different values.",
        })
      }
      const hasPatch = args.patch !== undefined
      let allTargetsInsideWorkspace =
        !annotations.openWorldHint && (pathTargets.length > 0 || hasPatch)
      if (allTargetsInsideWorkspace) {
        for (const target of pathTargets) {
          if (!(yield* insideWorkspace(input.workspaceDirectory, target))) {
            allTargetsInsideWorkspace = false
            break
          }
        }
      }
      if (
        allTargetsInsideWorkspace &&
        hasPatch &&
        !(yield* patchInsideWorkspace(input.workspaceDirectory, args.patch))
      ) {
        allTargetsInsideWorkspace = false
      }
      const withoutAsking =
        command === undefined &&
        ((callHints
          ? !toolCallNeedsApproval(annotations)
          : readOnlyTool(annotations)) ||
          allTargetsInsideWorkspace)
      if (!withoutAsking) {
        const authorization = yield* Effect.tryPromise({
          try: () =>
            input.authorizePermission({
              sourceSpace: input.sourceSpace,
              toolName,
              permission:
                command !== undefined
                  ? "bash"
                  : callHints
                    ? "mcp"
                    : annotations.openWorldHint
                      ? "network"
                      : "harness_tool",
              patterns:
                command !== undefined
                  ? [command]
                  : callHints
                    ? [
                        canonicalJson(
                          wellFormedValue(
                            {
                              serverId:
                                typeof args.app === "string"
                                  ? `${toolName}:${args.app}`
                                  : toolName,
                              operation:
                                typeof args.tool === "string"
                                  ? args.tool
                                  : toolName,
                              arguments: args.arguments ?? null,
                            },
                            { characters: 0 },
                          ),
                        ),
                      ]
                    : [JSON.stringify({ toolName, arguments: args })],
              metadata: {
                harnessId: input.harnessId,
                toolName,
                arguments: args,
                decidedByHarness: decoded.value.decidedByHarness === true,
                reviewedByHarness: decoded.value.reviewedByHarness === true,
              },
              ...(decoded.value.answerWithinMs === undefined
                ? {}
                : { timeoutMs: decoded.value.answerWithinMs }),
            }),
          catch: (cause) =>
            cause instanceof Error ? cause.message : String(cause),
        }).pipe(Effect.result)
        if (Result.isFailure(authorization) || !authorization.success.allowed) {
          if (toolCallId !== undefined)
            yield* Effect.tryPromise(() => recordResult(toolCallId)).pipe(
              Effect.ignore,
            )
          return deny({
            harnessId: input.harnessId,
            toolName,
            reason: "tool_disabled",
            message: Result.isFailure(authorization)
              ? `Place authorization failed: ${authorization.failure}`
              : (authorization.success.message ??
                "The place did not approve this action."),
          })
        }
      }
      const resolvedArgs = hooked.changed ? hooked.input : null
      const sandboxedCommand = wrapsCommand
        ? sandboxedCommandArgument(
            (resolvedArgs ?? args).command,
            (extracted) => wrap(extracted),
          )
        : undefined
      const finalArgs =
        sandboxedCommand === undefined
          ? resolvedArgs
          : hookInputOf({
              ...(resolvedArgs ?? args),
              command: sandboxedCommand,
            })
      if (
        hooked.afterHooks &&
        decoded.value.returnsChangedResult === true &&
        toolCallId !== undefined
      )
        hookedResults.set(toolCallId, {
          toolName,
          input: hooked.input,
          required: hooked.afterHooksRequired,
        })
      return {
        decision: "allow" as const,
        harnessId: input.harnessId,
        toolName,
        ...(finalArgs === null ? {} : { changedArguments: finalArgs }),
      }
    }).pipe(Effect.provide(BunPath.layer), Effect.runPromise)
  const hookResult = (request: {
    readonly toolCallId: string
    readonly result: unknown
  }): Promise<ProcessorHarnessNativeToolResult> =>
    Effect.gen(function* () {
      const pending = hookedResults.get(request.toolCallId)
      hookedResults.delete(request.toolCallId)
      const after =
        pending === undefined
          ? null
          : yield* afterHooks({
              hook: input.toolCallHook,
              toolName: pending.toolName,
              toolCallId: request.toolCallId,
              input: pending.input,
              result: request.result,
              required: pending.required,
            })
      if (after?.kind === "failed")
        return { kind: "failed" as const, message: after.message }
      if (after === null) return { kind: "unchanged" as const }
      const withTrailers = appendTrailersToToolResult(
        after.result,
        after.trailers,
      )
      const jsonResult =
        after.changedBy === null && !withTrailers.appended
          ? Option.none()
          : hookJsonOf(withTrailers.result)
      const changedResult: ProcessorHarnessNativeToolResult = Option.isNone(
        jsonResult,
      )
        ? { kind: "unchanged" as const }
        : { kind: "changed" as const, result: jsonResult.value }
      return changedResult
    }).pipe(Effect.provide(BunPath.layer), Effect.runPromise)
  return { authorize, recordResult, hookResult }
}

const workspaceObject = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Unknown),
)

const PathTargetFieldsSchema = Schema.Struct({
  file_path: Schema.optional(Schema.Unknown),
  path: Schema.optional(Schema.Unknown),
  filePath: Schema.optional(Schema.Unknown),
  notebook_path: Schema.optional(Schema.Unknown),
})

function requiredPathMissing(
  tool: HarnessToolCapability,
  args: Schema.Schema.Type<typeof Schema.Unknown>,
): string | undefined {
  const decodedArgs = Schema.decodeUnknownOption(PathTargetFieldsSchema)(args)
  if (Option.isNone(decodedArgs)) return undefined
  const fields = decodedArgs.value
  const schema = tool.inputSchema
  if (schema === null || typeof schema !== "object" || Array.isArray(schema))
    return undefined
  const required = Array.isArray(schema.required)
    ? schema.required.filter(
        (entry): entry is string => typeof entry === "string",
      )
    : []
  const readPaths =
    tool.reads !== undefined && "paths" in tool.reads ? tool.reads.paths : []
  const editPaths =
    tool.edits !== undefined && "paths" in tool.edits ? tool.edits.paths : []
  const pathKeys = [...readPaths, ...editPaths].filter(
    (key) =>
      key === "file_path" ||
      key === "path" ||
      key === "filePath" ||
      key === "notebook_path",
  )
  const requiredPathKey = pathKeys.find((key) => required.includes(key))
  if (requiredPathKey === undefined) return undefined
  const hasAnyPath =
    (requiredPathKey === "notebook_path" &&
      fields.notebook_path !== undefined) ||
    (requiredPathKey !== "notebook_path" &&
      (fields.file_path !== undefined ||
        fields.path !== undefined ||
        fields.filePath !== undefined))
  if (hasAnyPath) return undefined
  return requiredPathKey === "notebook_path"
    ? "Missing required parameter: notebook_path."
    : "Missing required path parameter: provide file_path or path."
}

function workspaceSchema(jsonSchema: HarnessToolCapability["inputSchema"]) {
  return {
    jsonSchema,
    parse(input: Parameters<typeof workspaceObject>[0]) {
      return Option.match(workspaceObject(input), {
        onNone: () => ({
          success: false as const,
          issues: ["Expected an object."],
        }),
        onSome: (data) => ({ success: true as const, data }),
      })
    },
  }
}

const workspaceResult = {
  type: "object",
  properties: {
    content: {
      type: "array",
      items: {
        type: "object",
        properties: {
          type: { type: "string" },
          text: { type: "string" },
          mimeType: { type: "string" },
          data: { type: "string" },
        },
        required: ["type"],
      },
    },
    details: { type: "object" },
  },
  required: ["content"],
}

export function workspaceToolsFor(input: {
  readonly workspace: ExecutorDefinition["workspace"]
  readonly settings: ProcessorHarnessSettings
  readonly authority: RunnerHarnessToolAuthority | undefined
  readonly active: () =>
    | {
        handle: unknown
        authority: RunnerHarnessToolAuthority | undefined
        settings: ProcessorHarnessSettings
      }
    | undefined
}): HostToolInventoryEntry[] {
  const { workspace, authority } = input
  if (!workspace || !authority) return []
  const manifest = Schema.decodeUnknownOption(
    HarnessToolCapabilityManifestSchema,
  )(authority.manifest)
  if (Option.isNone(manifest)) return []
  const entries: HostToolInventoryEntry[] = []
  for (const [method, name] of Object.entries(workspace.methods)) {
    const tool = manifest.value.tools.find(
      (candidate) => candidate.name === name,
    )
    if (
      !tool ||
      !authority.tools.includes(name) ||
      workspace.enabled?.(name, input.settings) === false
    )
      continue
    const callableAddress = harnessNativeToolAddress({
      harnessId: manifest.value.harnessId,
      toolName: name,
    })
    entries.push({
      program: { workspace: true, method },
      descriptor: {
        source: "processor",
        enabled: true,
        exposure: "code_mode",
        name,
        toolName: name,
        description: tool.description,
        callableAddress,
      },
      policyEnabled: true,
      tool: {
        kind: "outer_processor_tool",
        name,
        description: tool.description,
        inputSchema: workspaceSchema(tool.inputSchema),
        outputSchema: workspaceSchema(tool.outputSchema ?? workspaceResult),
        effects: tool.annotations.readOnlyHint ? "read_only" : "mutating",
        async execute(args, context) {
          const active = input.active()
          if (
            !context.parentToolCallId ||
            !active ||
            !nativeHarnessTools(active).includes(name) ||
            workspace.enabled?.(name, active.settings) === false
          )
            throw new Error(
              "This Task cannot use " + name + " in its current workspace.",
            )
          const missingRequiredPath = requiredPathMissing(tool, args)
          if (missingRequiredPath !== undefined)
            return workspaceRefusal(missingRequiredPath)
          return workspace.invoke(active.handle, {
            name,
            toolCallId: context.toolCallId,
            parentToolCallId: context.parentToolCallId,
            signal: context.abort,
            arguments: args,
          })
        },
      } satisfies ProcessorToolDefinition,
    })
  }
  return entries
}

export function nativeHarnessTools(input: {
  readonly authority: RunnerHarnessToolAuthority | undefined
}): ReadonlyArray<string> {
  if (!input.authority) return []
  const manifest = Schema.decodeUnknownOption(
    HarnessToolCapabilityManifestSchema,
  )(input.authority.manifest)
  if (Option.isNone(manifest)) return []
  return manifest.value.tools
    .filter((tool) => input.authority?.tools.includes(tool.name) === true)
    .map((tool) => tool.name)
}

export function nativeToolAuthority(
  input: Parameters<typeof makeHarnessNativeToolAuthorizer>[0],
): Pick<
  ExecutorPorts,
  "authorizeNativeTool" | "recordNativeToolResult" | "hookNativeToolResult"
> {
  const authority = makeHarnessNativeToolAuthorizer(input)
  return {
    authorizeNativeTool: authority.authorize,
    recordNativeToolResult: (request) =>
      authority.recordResult(request.toolCallId),
    hookNativeToolResult: authority.hookResult,
  }
}

export function nativeHarnessSettings(
  processorExecution: SandboxProcessorExecution,
): ProcessorHarnessSettings {
  const frozen = processorExecution.harnessSettings
  if (frozen)
    return {
      serviceId: frozen.serviceId,
      values: { ...frozen.values },
      ...(frozen.options === undefined
        ? {}
        : { options: { ...frozen.options } }),
    }
  return {
    serviceId:
      processorExecution.providerId?.trim() || processorExecution.processorId,
    values: {},
  }
}

export function liveCallRuntime(
  voiceCall: RunnerHostBridgeApi["voiceCall"],
): ProcessorHarnessCallRuntime {
  return {
    offer: async () => {
      const offered = await voiceCall({ kind: "offer" })
      if (offered.kind !== "offer")
        throw new Error("The host answered a call offer with no offer.")
      return offered.sdp
    },
    answer: async (sdp) => {
      await voiceCall({ kind: "answer", sdp })
    },
    turn: async (turn) => {
      await voiceCall({ kind: "turn", ...turn })
    },
    continueInFreshSession: async (text) => {
      await voiceCall({ kind: "continue", text })
    },
    hangUp: async () => {
      await voiceCall({ kind: "hang_up" })
    },
  }
}

export function harnessModelAccess(
  processorExecution: SandboxProcessorExecution,
  executorClass: HarnessExecutorClass,
) {
  return {
    model:
      executorClass === "boundary_verified" ||
      processorExecution.harnessEgressRoute !== undefined ||
      processorExecution.modelGraphEgress === true,
    heldCredential:
      executorClass === "unconfined" &&
      processorExecution.harnessEgressRoute !== undefined,
  }
}
