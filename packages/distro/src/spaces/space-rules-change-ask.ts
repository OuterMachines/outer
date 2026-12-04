import {
  isProtectedSpaceFolderPath,
  protectedSpaceFolderSpelling,
  SPACE_INSTRUCTIONS_PATH,
  SPACE_PLUGIN_FILES_DIRECTORY,
  SPACE_RULES_DIRECTORY,
  SPACE_RULES_PATH,
  spaceFolderNamesFoldOn,
} from "@outer/gate/contracts/space-rules"
import { platform } from "node:os"
import {
  SpaceFolderSpaceIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { Data, Effect, FileSystem, Option, Path, Schema } from "effect"
import { sealedCopiesOf } from "#outer/folders/copy-on-edit/copies"
import { SpaceFolderRepository } from "#outer/folders/repository"
import {
  type SealedTaskCopy,
  SpaceFolderRuntimeService,
} from "#outer/folders/service"
import { requestSpaceRulesChangeFor } from "#outer/spaces/space-rules-request"
import { SpaceRulesError } from "#outer/spaces/space-rules-read"
import { readTaskSpaceId } from "#outer/roots/root-space"
import { findRequestTask } from "#outer/task/core/request-review"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import { TaskQueryService } from "#outer/task/queries/service"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import type { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import type { PlaceRegistry } from "#outer/execution-host/registry"
import type { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { askPluginVersionMoves } from "#outer/plugins/plugin-version-pins"
import * as Crypto from "@outer/utils/crypto"

type AskedCopies = "every_copy" | "these_copies"

type ChangedCopy = {
  readonly folderId: string
  readonly baseVersionId: string
  readonly sealedVersionId: string
}

function changedCopiesOf(
  taskId: string,
  sealed: ReadonlyArray<SealedTaskCopy>,
  which: AskedCopies,
) {
  return Effect.gen(function* () {
    const fresh = new Set(sealed.map((copy) => copy.copyId))
    const held = which === "every_copy" ? yield* sealedCopiesOf(taskId) : []
    const recorded = held.flatMap((copy) =>
      fresh.has(copy.copyId)
        ? []
        : [
            {
              copyId: copy.copyId,
              folderId: copy.folderId,
              baseVersionId: copy.base.version.versionId,
              sealedVersionId: copy.sealedVersionId,
            },
          ],
    )
    return [...sealed, ...recorded].flatMap(
      (copy): ReadonlyArray<ChangedCopy> =>
        copy.sealedVersionId === null
          ? []
          : [
              {
                folderId: copy.folderId,
                baseVersionId: copy.baseVersionId,
                sealedVersionId: copy.sealedVersionId,
              },
            ],
    )
  })
}

const decodeVersionId = Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)

export class SpaceRulesChangeAskError extends Data.TaggedError(
  "SpaceRulesChangeAskError",
)<{
  readonly message: string
  readonly refused?: boolean
  readonly cause?: unknown
}> {}

function askFailed(message: string) {
  return (cause: unknown) =>
    cause instanceof SpaceRulesChangeAskError
      ? cause
      : new SpaceRulesChangeAskError({ message, cause })
}

const GUARDED_PATHS = [
  SPACE_RULES_PATH,
  SPACE_INSTRUCTIONS_PATH,
  SPACE_RULES_DIRECTORY,
  SPACE_PLUGIN_FILES_DIRECTORY,
]

const SPACE_FOLDER_NAMES_FOLD = spaceFolderNamesFoldOn(platform())

function spelledHere(path: string) {
  return SPACE_FOLDER_NAMES_FOLD ? protectedSpaceFolderSpelling(path) : path
}

export function touchesGuardedPath(path: string) {
  const spelled = spelledHere(path)
  return (
    isProtectedSpaceFolderPath(spelled) ||
    GUARDED_PATHS.some((guarded) => guarded.startsWith(`${spelled}/`))
  )
}

function askRulesFileChange(
  taskId: string,
  sealed: ReadonlyArray<SealedTaskCopy>,
  which: AskedCopies,
) {
  return Effect.gen(function* () {
    const folders = yield* SpaceFolderRepository
    const runtime = yield* SpaceFolderRuntimeService
    const queries = yield* TaskQueryService
    const space = yield* readTaskSpaceId({ taskId })
    if (space === undefined) return false
    const folderPath = yield* folders.spaceFolder(
      Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(space.spaceId),
    )
    if (folderPath === null) return false
    const copy = (yield* changedCopiesOf(taskId, sealed, which)).find(
      (held) => held.folderId === folderPath.folderId,
    )
    if (copy === undefined) return false
    const sealedPaths = runtime.sealedChangedPaths(copy.sealedVersionId)
    if (sealedPaths !== undefined && !sealedPaths.some(touchesGuardedPath))
      return false
    const task = yield* folders.getTaskRecord(taskId)
    const owner = yield* queries.getTaskOwnerBinding(taskId)
    if (owner === null)
      return yield* new SpaceRulesChangeAskError({
        message: "The Task's root Task has no owner binding.",
      })
    const [base, result] = yield* Effect.all([
      folders.getVersion(
        owner.ownerPrincipal,
        decodeVersionId(copy.baseVersionId),
      ),
      folders.getVersion(
        owner.ownerPrincipal,
        decodeVersionId(copy.sealedVersionId),
      ),
    ])
    const filesOf = (version: typeof base) =>
      runtime
        .spaceFolderManifest(version)
        .pipe(
          Effect.map(
            (manifest) =>
              new Map(
                manifest.entries.flatMap((entry) =>
                  entry.kind === "file"
                    ? [
                        [
                          spelledHere(entry.path),
                          { path: entry.path, blobAddress: entry.blobAddress },
                        ] as const,
                      ]
                    : [],
                ),
              ),
          ),
        )
    const [baseFiles, resultFiles] = yield* Effect.all([
      filesOf(base),
      filesOf(result),
    ])
    const fileOf = (
      version: typeof base,
      files: typeof baseFiles,
      file: string,
    ) => {
      const held = files.get(file)
      return held === undefined
        ? Effect.succeed(null)
        : runtime.spaceFolderFile({ version, path: held.path })
    }
    const before = yield* fileOf(base, baseFiles, SPACE_RULES_PATH)
    const after =
      (yield* fileOf(result, resultFiles, SPACE_RULES_PATH))?.content ?? null
    const instructionsBefore = yield* fileOf(
      base,
      baseFiles,
      SPACE_INSTRUCTIONS_PATH,
    )
    const instructionsAfter =
      (yield* fileOf(result, resultFiles, SPACE_INSTRUCTIONS_PATH))?.content ??
      null
    const rulesChanged = after !== null && after !== before?.content
    const instructionsChanged =
      instructionsAfter !== (instructionsBefore?.content ?? null)
    const guardedFiles = (files: typeof baseFiles) =>
      new Map(
        [...files].flatMap(([path, held]) =>
          path.startsWith(SPACE_RULES_DIRECTORY) ||
          path.startsWith(SPACE_PLUGIN_FILES_DIRECTORY)
            ? [[path, held.blobAddress] as const]
            : [],
        ),
      )
    const guardedBefore = guardedFiles(baseFiles)
    const guardedAfter = guardedFiles(resultFiles)
    const guardedChanges = yield* Effect.forEach(
      [...new Set([...guardedBefore.keys(), ...guardedAfter.keys()])]
        .filter((path) => guardedBefore.get(path) !== guardedAfter.get(path))
        .toSorted(compareCanonicalText),
      (path) =>
        Effect.all({
          content: guardedAfter.has(path)
            ? fileOf(result, resultFiles, path).pipe(
                Effect.map((file) => file?.content ?? null),
              )
            : Effect.succeed(null),
          before: guardedBefore.has(path)
            ? fileOf(base, baseFiles, path).pipe(
                Effect.map((file) => file?.content ?? null),
              )
            : Effect.succeed(null),
        }).pipe(Effect.map((file) => ({ path, ...file }))),
    )
    if (!rulesChanged && !instructionsChanged && guardedChanges.length === 0)
      return false
    const text = rulesChanged ? after : before?.content
    if (text === undefined)
      return yield* new SpaceRulesChangeAskError({
        message:
          "The Space's instructions changed in a folder copy that holds no rules file.",
      })
    const asking = task.attempts.at(-1)
    if (asking === undefined)
      return yield* new SpaceRulesChangeAskError({
        message:
          "Only an Attempt asks for a rules change; this Task changed its rules file without one.",
      })
    const interactions = yield* Effect.serviceOption(TaskInteractionService)
    if (Option.isNone(interactions))
      return yield* new SpaceRulesChangeAskError({
        message:
          "A Task's change to its Space rules needs the request service to ask the Space owner.",
      })
    const requestId = yield* requestSpaceRulesChangeFor({
      spaceId: space.spaceId,
      text,
      base: { digest: before?.contentDigest ?? null },
      files: [
        ...(instructionsChanged
          ? [
              {
                path: SPACE_INSTRUCTIONS_PATH,
                content: instructionsAfter,
                before: instructionsBefore?.content ?? null,
              },
            ]
          : []),
        ...guardedChanges,
      ],
      taskId,
      attemptId: asking.execution.attemptRef.attemptId,
      askedOncePerTask: true,
    }).pipe(
      Effect.provideService(TaskInteractionService, interactions.value),
      Effect.mapError((cause) =>
        cause instanceof SpaceRulesError
          ? new SpaceRulesChangeAskError({
              message: cause.message,
              refused: true,
              cause,
            })
          : askFailed(
              "The Task's change to its Space rules could not be asked of the Space owner.",
            )(cause),
      ),
    )
    const request = yield* findRequestTask({
      rootId: task.rootRef.taskId,
      requestId,
    })
    return (
      Option.isSome(request) &&
      request.value.settlement?.lifecycle !== "terminal"
    )
  }).pipe(
    Effect.mapError(
      askFailed("Whether the Task changed its Space rules could not be read."),
    ),
  )
}

export type SpaceRulesChangeAskRequirements =
  | SpaceFolderRepository
  | SpaceFolderRuntimeService
  | TaskQueryService
  | SqliteGatewayDatabase
  | Crypto.Crypto
  | SpaceRulesStore
  | ContextIdentityPersistenceRepository
  | LocalComputerIdentity
  | PlaceRegistry

function askPluginEdits(
  taskId: string,
  sealed: ReadonlyArray<SealedTaskCopy>,
  which: AskedCopies,
) {
  return Effect.gen(function* () {
    const space = yield* readTaskSpaceId({ taskId })
    const interactions = yield* Effect.serviceOption(TaskInteractionService)
    const rulesStore = yield* Effect.serviceOption(SpaceRulesStore)
    const spaces = yield* Effect.serviceOption(OuterSpacesRepository)
    const platform = Option.all({
      fileSystem: yield* Effect.serviceOption(FileSystem.FileSystem),
      path: yield* Effect.serviceOption(Path.Path),
    })
    if (
      space === undefined ||
      Option.isNone(interactions) ||
      Option.isNone(rulesStore) ||
      Option.isNone(spaces) ||
      Option.isNone(platform)
    )
      return false
    return yield* askPluginVersionMoves({
      taskId,
      spaceId: space.spaceId,
      copies: yield* changedCopiesOf(taskId, sealed, which),
    }).pipe(
      Effect.provideService(TaskInteractionService, interactions.value),
      Effect.provideService(SpaceRulesStore, rulesStore.value),
      Effect.provideService(OuterSpacesRepository, spaces.value),
      Effect.provideService(FileSystem.FileSystem, platform.value.fileSystem),
      Effect.provideService(Path.Path, platform.value.path),
    )
  }).pipe(
    Effect.mapError(
      askFailed(
        "The Task's edit to a plugin could not be asked of the Space owner.",
      ),
    ),
  )
}

export function askSpaceRulesChange(
  taskId: string,
  sealed: ReadonlyArray<SealedTaskCopy>,
  which: AskedCopies = "every_copy",
) {
  return Effect.all([
    askRulesFileChange(taskId, sealed, which),
    askPluginEdits(taskId, sealed, which),
  ]).pipe(Effect.map(([rules, plugins]) => rules || plugins))
}
