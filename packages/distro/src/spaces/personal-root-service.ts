import {
  SPACE_REFS_SCHEMA_VERSION,
  PersonalRootRefSchema,
  type PersonalRootRef,
  type SpaceBotLook,
  SpaceBotLookSchema,
} from "@outer/gate/contracts/space-refs"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import { Context, Effect, Layer, Schema } from "effect"
import {
  type PersonalRootRecord,
  SpaceMountRepository,
  type SpaceMountRepositoryError,
} from "#outer/spaces/space-mount-repository"

const EnsurePersonalRootInputSchema = Schema.Struct({
  rootRef: PersonalRootRefSchema,
  createdAt: SpaceTimestampSchema,
  look: Schema.optional(SpaceBotLookSchema),
})
type EnsurePersonalRootInput = Schema.Schema.Type<
  typeof EnsurePersonalRootInputSchema
>

type PersonalRootServiceApi = {
  readonly ensure: (
    input: EnsurePersonalRootInput,
  ) => Effect.Effect<PersonalRootRecord, SpaceMountRepositoryError>
  readonly load: (
    contextIdentityId: string,
  ) => Effect.Effect<PersonalRootRecord, SpaceMountRepositoryError>
}

export class PersonalRootService extends Context.Service<
  PersonalRootService,
  PersonalRootServiceApi
>()("@outer/distro/PersonalRootService") {}

function rootMountFor(
  rootRef: PersonalRootRef,
  createdAt: string,
  look: SpaceBotLook | undefined,
) {
  return {
    mount: {
      schemaVersion: SPACE_REFS_SCHEMA_VERSION,
      mountRef: rootRef.rootMountRef,
      spaceRef: rootRef.rootSpaceRef,
      parentMountRef: null,
      createdAt,
    },
    position: 0,
    presentation: {
      label: null,
      icon: null,
      color: null,
      collapsed: false,
      ...(look === undefined ? {} : { bot: look }),
    },
  }
}

export const personalRootServiceLayer = Layer.effect(
  PersonalRootService,
  Effect.gen(function* () {
    const mounts = yield* SpaceMountRepository

    return PersonalRootService.of({
      ensure: (input) =>
        Effect.gen(function* () {
          const decoded = Schema.decodeUnknownSync(
            EnsurePersonalRootInputSchema,
            {
              onExcessProperty: "error",
            },
          )(input)
          return yield* mounts.createPersonalRoot({
            rootRef: decoded.rootRef,
            rootMount: rootMountFor(
              decoded.rootRef,
              decoded.createdAt,
              decoded.look,
            ),
          })
        }),
      load: (contextIdentityId) => mounts.loadPersonalRoot(contextIdentityId),
    })
  }),
)
