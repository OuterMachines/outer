import {
  type GatewaySecretRef,
  GatewaySecretRefSchema,
} from "@outer/gate/contracts"
import {
  RuntimeSecretStoreService,
  type SecretStoreListInput,
  type SecretStoreListOutput,
} from "@outer/services/secret-store"
import { Data, Effect, Context as EffectContext, Layer, Schema } from "effect"
import type { TaskAuthorityContext } from "#outer/task/authority/context"
import type { TaskShellError } from "../errors.js"
import {
  SecretMaterializationError,
  SecretMaterializationService,
} from "./secret-materialization.js"

export class SecretWireError extends Data.TaggedError("SecretWireError")<{
  readonly reason: string
  readonly secretRef?: string
}> {}

type SecretWireGetInput = {
  readonly secretRef: unknown
  readonly authorityContext: TaskAuthorityContext
  readonly providerId: string
  readonly grantedScopes: ReadonlyArray<string>
}

type SecretWireServiceApi = {
  readonly get: (
    input: SecretWireGetInput,
  ) => Effect.Effect<string, SecretWireError>
  readonly listRefs: (
    input?: SecretStoreListInput,
  ) => Effect.Effect<SecretStoreListOutput, SecretWireError>
}

export class SecretWireService extends EffectContext.Service<
  SecretWireService,
  SecretWireServiceApi
>()("@outer/distro/SecretWireService") {}

function decodeSecretRef(secretRef: unknown) {
  return Schema.decodeUnknownEffect(GatewaySecretRefSchema)(
    Schema.is(Schema.String)(secretRef) ? { secretRef } : secretRef,
  ).pipe(
    Effect.mapError(
      () =>
        new SecretWireError({
          reason: "SecretRef failed contract validation.",
        }),
    ),
  )
}

function secretWireErrorFromUnknown(
  error: TaskShellError,
  secretRef: GatewaySecretRef,
): SecretWireError {
  if (error instanceof SecretWireError) return error
  if (error instanceof SecretMaterializationError) {
    return new SecretWireError({
      reason: error.reason,
      secretRef: error.secretRef ?? secretRef.secretRef,
    })
  }
  return new SecretWireError({
    reason: Schema.is(Schema.Struct({ message: Schema.String }))(error)
      ? error.message
      : "Secret materialization failed.",
    secretRef: secretRef.secretRef,
  })
}

export const secretWireServiceLayer = Layer.effect(
  SecretWireService,
  Effect.gen(function* () {
    const secretStore = yield* RuntimeSecretStoreService
    const secretMaterialization = yield* SecretMaterializationService

    return SecretWireService.of({
      get: (input) =>
        Effect.gen(function* () {
          const secretRef = yield* decodeSecretRef(input.secretRef)
          return yield* secretMaterialization
            .materialize({
              secretRef,
              authorityContext: input.authorityContext,
              providerId: input.providerId,
              grantedScopes: input.grantedScopes,
              resolver: ({ secretRef, authorityContext }) =>
                Effect.gen(function* () {
                  const result = yield* secretStore
                    .get({
                      ref: secretRef.secretRef,
                      readerContext: {
                        principal: "remote-secret-wire",
                        taskId: authorityContext.taskId,
                        ...(authorityContext.attemptId
                          ? { attemptId: authorityContext.attemptId }
                          : {}),
                      },
                    })
                    .pipe(
                      Effect.mapError(
                        (error) =>
                          new SecretWireError({
                            reason: error.message,
                            secretRef: secretRef.secretRef,
                          }),
                      ),
                    )
                  if (!result) {
                    return yield* Effect.fail(
                      new SecretWireError({
                        reason: "SecretRef is missing.",
                        secretRef: secretRef.secretRef,
                      }),
                    )
                  }
                  return result.value
                }),
            })
            .pipe(
              Effect.map((materialized) => materialized.value),
              Effect.catch((error) =>
                Effect.fail(secretWireErrorFromUnknown(error, secretRef)),
              ),
            )
        }),
      listRefs: (input) =>
        secretStore.listRefs(input).pipe(
          Effect.mapError(
            (error) =>
              new SecretWireError({
                reason: error.message,
              }),
          ),
        ),
    })
  }),
)
