import { PlacePreparationInputSchema } from "@outer/services/place"
import { hostProcessFingerprint } from "@outer/services/host-process"
import {
  RUNTIME_EXECUTABLE_PRELOADED_EXECUTORS_ENVIRONMENT,
  RUNTIME_EXECUTABLE_PRELOADED_EXECUTORS_LIMIT,
} from "@outer/services/runtime-executable/types"
import { Effect, FileSystem, Option, Path, Schema } from "effect"
import { HostConfinementSchema } from "#outer/place/host-session"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"

const {
  taskId: _workerTaskId,
  identity: _workerIdentity,
  expiresAtEpochMs: _workerExpiry,
  ...workerPreparationFields
} = PlacePreparationInputSchema.fields

const SpaceWorkerPreloadSchema = Schema.Struct({
  entryPath: Schema.NonEmptyString,
  providerId: Schema.optional(Schema.NonEmptyString),
  localProcessorId: Schema.NonEmptyString,
})
type SpaceWorkerPreload = typeof SpaceWorkerPreloadSchema.Type

const SpaceWorkerTemplateSchema = Schema.Struct({
  key: Schema.NonEmptyString,
  lineage: Schema.NonEmptyString,
  personId: Schema.NonEmptyString,
  computerId: Schema.NonEmptyString,
  pluginId: Schema.NullOr(Schema.NonEmptyString),
  warmMinutes: Schema.Number,
  capacity: Schema.Struct({
    host: Schema.NonEmptyString,
    limit: Schema.Number,
    units: Schema.Number,
    source: Schema.optional(Schema.NonEmptyString),
  }),
  preparation: Schema.Struct(workerPreparationFields),
  artifactContentAddress: Schema.NonEmptyString,
  instanceFolder: Schema.NonEmptyString,
  confinement: HostConfinementSchema,
  sessionPorts: Schema.Int,
  preloads: Schema.Array(SpaceWorkerPreloadSchema),
})
export type SpaceWorkerTemplate = typeof SpaceWorkerTemplateSchema.Type

const SpaceWorkerTemplateFileSchema = Schema.fromJsonString(
  SpaceWorkerTemplateSchema,
)

export const preloadedExecutorsEnvironment = (
  preloads: ReadonlyArray<SpaceWorkerPreload>,
): Readonly<Record<string, string>> =>
  preloads.length === 0
    ? {}
    : {
        [RUNTIME_EXECUTABLE_PRELOADED_EXECUTORS_ENVIRONMENT]: JSON.stringify(
          preloads.slice(0, RUNTIME_EXECUTABLE_PRELOADED_EXECUTORS_LIMIT),
        ),
      }

const inside = (child: string, parent: string) =>
  child === parent || child.startsWith(`${parent}/`)

type RememberingTaskFolders = {
  readonly own: string
  readonly tasks: string | undefined
}

const namesTaskFolder = (
  confinement: SpaceWorkerTemplate["confinement"],
  folders: RememberingTaskFolders,
) =>
  [
    ...confinement.allowedReadPaths,
    ...confinement.allowedWritePaths,
    ...confinement.allowedExecutablePaths,
    ...confinement.mcpServerReadPaths,
    confinement.folderSandbox.taskFolder,
    ...(confinement.folderSandbox.laidOutFolders ?? []),
    ...(confinement.folderSandbox.laidOutBelow ?? []).map(
      (below) => below.folder,
    ),
    ...confinement.folderSandbox.readViews,
    ...(confinement.folderSandbox.unwritableNamesBelow ?? []).map(
      (below) => below.folder,
    ),
    ...confinement.folderSandbox.sharedWritePaths,
    ...(confinement.folderSandbox.readOnly?.writablePaths ?? []),
    ...(confinement.folderSandbox.unlistedFolders ?? []),
  ].some(
    (entry) =>
      inside(entry, folders.own) ||
      (folders.tasks !== undefined &&
        entry !== folders.tasks &&
        inside(entry, folders.tasks)),
  )

export const makeSpaceWorkerTemplates = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.join(outerRuntimeRoots(path).dataRoot, "space-workers")
  const known = new Map<string, SpaceWorkerTemplate>()
  const read = new Set<string>()
  const fileOf = (lineage: string) =>
    hostProcessFingerprint(lineage).pipe(
      Effect.map((digest) => path.join(root, `${digest.slice(7)}.json`)),
    )
  const remember = (template: SpaceWorkerTemplate) =>
    Effect.gen(function* () {
      const encoded = yield* Schema.encodeEffect(SpaceWorkerTemplateFileSchema)(
        template,
      )
      const before = known.get(template.lineage)
      known.set(template.lineage, template)
      if (
        before !== undefined &&
        (yield* Schema.encodeEffect(SpaceWorkerTemplateFileSchema)(before)) ===
          encoded
      )
        return
      yield* fs.makeDirectory(root, { recursive: true, mode: 0o700 })
      yield* fs.writeFileString(yield* fileOf(template.lineage), encoded, {
        mode: 0o600,
      })
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "A Space's worker could not be remembered, so after a restart its first message here starts the worker.",
          {
            code: "space_worker_template_unsaved",
            spaceId: template.preparation.spaceId,
            cause: String(cause),
          },
        ),
      ),
    )
  const saved = (spaceId: string) =>
    Effect.gen(function* () {
      if (read.has(spaceId)) return
      read.add(spaceId)
      const names = yield* fs
        .readDirectory(root)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
      for (const name of names) {
        if (!name.endsWith(".json")) continue
        const template = yield* fs
          .readFileString(path.join(root, name))
          .pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(SpaceWorkerTemplateFileSchema),
            ),
            Effect.option,
          )
        if (
          Option.isSome(template) &&
          template.value.preparation.spaceId === spaceId &&
          !known.has(template.value.lineage)
        )
          known.set(template.value.lineage, template.value)
      }
    })
  const forSpace = (spaceId: string) =>
    saved(spaceId).pipe(
      Effect.map(() =>
        [...known.values()].filter(
          (template) => template.preparation.spaceId === spaceId,
        ),
      ),
    )
  const forget = (lineage: string) =>
    Effect.gen(function* () {
      known.delete(lineage)
      yield* fs.remove(yield* fileOf(lineage), { force: true })
    }).pipe(Effect.ignore)
  const rememberApartFrom =
    (taskFolders: RememberingTaskFolders) => (template: SpaceWorkerTemplate) =>
      namesTaskFolder(template.confinement, taskFolders)
        ? forget(template.lineage)
        : remember(template)
  return { remember: rememberApartFrom, forSpace, forget }
})
