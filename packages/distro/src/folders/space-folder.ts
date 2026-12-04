import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  SpaceFolderMentionHandleSchema,
  SpaceFolderSpaceIdSchema,
} from "@outer/gate/contracts/space-folders"
import { Effect, Option, Schema, Stream } from "effect"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { afterPluginsActivated } from "#outer/runtime/gateway-started"
import { NativeManagedFileTreeKindMetadata } from "#outer/folders/kind-registry"
import { SpaceFolderRepository } from "#outer/folders/repository"
import {
  type PreparedSpaceFolderRegistration,
  SpaceFolderRuntimeService,
} from "#outer/folders/service"
import { containsCredentialText } from "#outer/redaction/shared"
import {
  OuterSpacesRepository,
  type RuntimeUserSpaceWriteRecord,
  SpaceOwnerOperationError,
} from "#outer/spaces/repository"

const SPACE_FOLDER_MENTION_HANDLE = Schema.decodeUnknownSync(
  SpaceFolderMentionHandleSchema,
)("folder")

export function prepareSpaceFolder(input: {
  readonly actor: OwnerPrincipalRef
  readonly spaceId: string
}) {
  return SpaceFolderRuntimeService.use((runtime) =>
    runtime.prepareRegistration(
      input.actor,
      {
        spaceId: Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
          input.spaceId,
        ),
        displayName: "Space folder",
        mentionHandle: SPACE_FOLDER_MENTION_HANDLE,
        boundaryRequirement: null,
        family: "materializable_file_tree",
        kindId: NativeManagedFileTreeKindMetadata.kindId,
        descriptorSchemaVersion:
          NativeManagedFileTreeKindMetadata.descriptorSchemaVersion,
        descriptor: { initialState: { kind: "empty" } },
        credentialBinding: null,
      },
      { role: "space_folder" },
    ),
  )
}

export function discardSpaceFolder(
  folderPath: PreparedSpaceFolderRegistration,
) {
  return SpaceFolderRuntimeService.use((runtime) =>
    runtime.discardRegistration(folderPath),
  )
}

export function refuseSecretSlug(space: {
  readonly id: string
  readonly slug: string
}) {
  return containsCredentialText(space.slug)
    ? Effect.fail(
        new SpaceOwnerOperationError({
          code: "space_slug_looks_like_secret",
          message:
            "A Space's slug cannot look like a secret, such as an API key, because the Space's own rules carry it, so no Space was made. Choose another slug or name.",
          spaceId: space.id,
        }),
      )
    : Effect.void
}

export function createSpace(input: {
  readonly actor: OwnerPrincipalRef
  readonly space: RuntimeUserSpaceWriteRecord
  readonly folder: PreparedSpaceFolderRegistration
}) {
  return Effect.gen(function* () {
    yield* refuseSecretSlug(input.space)
    const saved = yield* (yield* OuterSpacesRepository).upsertUserSpace(
      input.actor,
      input.space,
    )
    const runtime = yield* SpaceFolderRuntimeService
    yield* (yield* SpaceFolderRepository).ensureSpaceFolderRegistration(
      input.actor,
      yield* runtime.commitRegistration(input.actor, input.folder),
    )
    return saved
  })
}

export function settleOwnerFolder(input: {
  readonly actor: OwnerPrincipalRef
  readonly spaceId: string
  readonly previous: string | null
  readonly next: string | null
}) {
  return Effect.gen(function* () {
    const runtime = yield* SpaceFolderRuntimeService
    const previous = input.previous?.trim() || null
    const next = input.next?.trim() || null
    if (previous !== next)
      yield* runtime.retireOwnerFolder(input.actor, {
        spaceId: input.spaceId,
        reason:
          next === null
            ? "The Space no longer works in a folder on this computer."
            : "The Space works in another folder on this computer.",
      })
    if (next !== null)
      yield* runtime
        .registerOwnerFolder(input.actor, {
          spaceId: input.spaceId,
          folder: next,
        })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "The Space's folder could not be registered yet; this computer tries again shortly and when a plugin comes on",
              { spaceId: input.spaceId, message: cause.message },
            ),
          ),
        )
  })
}

export const startWaitingFolderRegistration = Effect.gen(function* () {
  const runtime = yield* SpaceFolderRuntimeService
  const loaded = yield* Effect.serviceOption(LoadedPlugins)
  if (Option.isSome(loaded))
    yield* loaded.value.changes.pipe(
      Stream.runForEach(() => runtime.registerWaitingFolders),
      Effect.forkScoped,
    )
  yield* runtime.registerWaitingFolders.pipe(
    afterPluginsActivated,
    Effect.forkScoped,
  )
})
