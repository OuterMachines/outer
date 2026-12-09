import {
  type GatewaySecretRef,
  GatewaySecretRefSchema,
} from "@outer/gate/contracts"
import { Data, Effect, Context as EffectContext, Layer, Schema } from "effect"
import type { TaskAuthorityContext } from "#outer/task/authority/context"

export const SECRET_MATERIALIZATION_SCOPE = "secret_access" as const

export type SecretMaterializationResolver = (input: {
  readonly secretRef: GatewaySecretRef
  readonly authorityContext: TaskAuthorityContext
  readonly providerId: string
}) => Effect.Effect<string, import("../errors.js").TaskShellError>

export type MaterializedSecret = {
  readonly secretRef: GatewaySecretRef
  readonly value: string
  readonly providerId: string
  readonly attemptId: string
}

export class SecretMaterializationError extends Data.TaggedError(
  "SecretMaterializationError",
)<{
  readonly reason: string
  readonly secretRef?: string
}> {}

export type SecretMaterializationServiceApi = {
  readonly materialize: (input: {
    readonly secretRef: unknown
    readonly authorityContext: TaskAuthorityContext
    readonly providerId: string
    readonly grantedScopes: ReadonlyArray<string>
    readonly resolver: SecretMaterializationResolver
  }) => Effect.Effect<MaterializedSecret, import("../errors.js").TaskShellError>
}

export class SecretMaterializationService extends EffectContext.Service<
  SecretMaterializationService,
  SecretMaterializationServiceApi
>()("@outer/distro/SecretMaterializationService") {}

function secretScopedGrant(secretRef: string) {
  return `${SECRET_MATERIALIZATION_SCOPE}:${secretRef}`
}

function hasAttemptSubject(context: TaskAuthorityContext) {
  return context.subjects.some(
    (subject) =>
      subject.kind === "attempt" &&
      subject.taskId === context.taskId &&
      subject.attemptId === context.attemptId,
  )
}

function hasProviderSubject(context: TaskAuthorityContext, providerId: string) {
  return context.subjects.some(
    (subject) =>
      subject.kind === "provider_code" && subject.providerId === providerId,
  )
}

function matchingSecretScopes(
  scopes: ReadonlyArray<string>,
  secretRef: string,
) {
  return scopes.filter(
    (scope) =>
      scope === SECRET_MATERIALIZATION_SCOPE ||
      scope === secretScopedGrant(secretRef),
  )
}

function decodeSecretRef(secretRef: unknown) {
  return Schema.decodeUnknownEffect(GatewaySecretRefSchema)(
    Schema.is(Schema.String)(secretRef) ? { secretRef } : secretRef,
  )
}

export const secretMaterializationServiceLayer = Layer.effect(
  SecretMaterializationService,
  Effect.gen(function* () {
    return SecretMaterializationService.of({
      materialize: (input) =>
        Effect.gen(function* () {
          const secretRef = yield* decodeSecretRef(input.secretRef).pipe(
            Effect.mapError(
              () =>
                new SecretMaterializationError({
                  reason: "SecretRef failed contract validation.",
                }),
            ),
          )
          if (!input.authorityContext.attemptId) {
            return yield* Effect.fail(
              new SecretMaterializationError({
                reason: "Secret materialization requires an invocation scope.",
                secretRef: secretRef.secretRef,
              }),
            )
          }
          if (!hasAttemptSubject(input.authorityContext)) {
            return yield* Effect.fail(
              new SecretMaterializationError({
                reason:
                  "Secret materialization requires an invocation authority subject.",
                secretRef: secretRef.secretRef,
              }),
            )
          }
          if (!hasProviderSubject(input.authorityContext, input.providerId)) {
            return yield* Effect.fail(
              new SecretMaterializationError({
                reason:
                  "Secret materialization requires a matching provider authority subject.",
                secretRef: secretRef.secretRef,
              }),
            )
          }
          const matchedScopes = matchingSecretScopes(
            input.grantedScopes,
            secretRef.secretRef,
          )
          if (matchedScopes.length === 0) {
            return yield* Effect.fail(
              new SecretMaterializationError({
                reason:
                  "Secret materialization requires an approved secret_access grant.",
                secretRef: secretRef.secretRef,
              }),
            )
          }
          const value = yield* input.resolver({
            secretRef,
            authorityContext: input.authorityContext,
            providerId: input.providerId,
          })
          return {
            secretRef,
            value,
            providerId: input.providerId,
            attemptId: input.authorityContext.attemptId,
          }
        }),
    })
  }),
)
