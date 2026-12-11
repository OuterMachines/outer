import type { PluginRuntimeProtocolResponse } from "@outer/gate/contracts"
import {
  type ModelGraphSnapshot,
  ModelGraphSnapshotSchema,
} from "@outer/services/model-graph"
import {
  Cause,
  Data,
  Deferred,
  Effect,
  Context as EffectContext,
  Exit,
  FileSystem,
  Layer,
  Path,
  Ref,
  Schema,
} from "effect"
import { PlatformError } from "effect/PlatformError"
import type { GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { sourceProviderCapabilityIds } from "#outer/plugins/runtime-source-schema"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { PluginArtifactHost } from "#outer/runtime/services/plugin-runtime/artifact-host"
import {
  buildArtifactServiceContext,
  callProviderOperation,
  type ServiceRuntimeScopeInput,
} from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import { OuterUsersRepository } from "#outer/users/repository"
import {
  OuterModelGraphRepository,
  type OuterModelGraphRepositoryApi,
  type ModelGraphRevisionRecord,
} from "#outer/model-graph/repository"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

type ProviderFailure = Extract<
  PluginRuntimeProtocolResponse,
  { readonly ok: false }
>["error"]

type ModelGraphRefreshFailure = ModelGraphRefreshError | PlatformError
type ModelGraphRefreshServices =
  | Crypto.Crypto
  | FileSystem.FileSystem
  | Path.Path

export class ModelGraphRefreshError extends Data.TaggedError(
  "ModelGraphRefreshError",
)<{
  readonly providerId: string
  readonly pluginId: string
  readonly message: string
  readonly data?: Pick<ProviderFailure, "code" | "data">
}> {}

export type OuterModelGraphRefreshServiceApi = {
  readonly refreshProvider: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly personId: string
    readonly spaceId?: string
    readonly providerId: string
    readonly scope?: ServiceRuntimeScopeInput
  }) => Effect.Effect<
    ModelGraphRevisionRecord,
    ModelGraphRefreshFailure,
    ModelGraphRefreshServices
  >
  readonly refreshSource: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly personId: string
    readonly spaceId?: string
    readonly scope?: ServiceRuntimeScopeInput
  }) => Effect.Effect<
    ReadonlyArray<ModelGraphRevisionRecord>,
    ModelGraphRefreshFailure,
    ModelGraphRefreshServices
  >
  readonly ensureSourceCurrent: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly personId: string
    readonly spaceId?: string
    readonly scope?: ServiceRuntimeScopeInput
  }) => Effect.Effect<
    ReadonlyArray<ModelGraphRevisionRecord>,
    ModelGraphRefreshFailure,
    ModelGraphRefreshServices
  >
}

export class OuterModelGraphRefreshService extends EffectContext.Service<
  OuterModelGraphRefreshService,
  OuterModelGraphRefreshServiceApi
>()("@outer/distro/OuterModelGraphRefreshService") {}

const decodeModelGraphSnapshot = Schema.decodeUnknownEffect(
  ModelGraphSnapshotSchema,
)

function modelGraphRefreshError(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly providerId: string
  readonly message: string
  readonly data?: Pick<ProviderFailure, "code" | "data">
}) {
  return new ModelGraphRefreshError({
    providerId: input.providerId,
    pluginId: input.source.pluginId,
    message: input.message,
    data: input.data,
  })
}

function providerScope(input: {
  readonly personId: string
  readonly spaceId?: string
  readonly scope?: ServiceRuntimeScopeInput
}): ServiceRuntimeScopeInput {
  if (input.scope) return input.scope
  return input.spaceId
    ? { scope: "space", personId: input.personId, spaceId: input.spaceId }
    : { scope: "user", personId: input.personId }
}

function decodeSnapshotResult(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly providerId: string
  readonly response: Extract<
    PluginRuntimeProtocolResponse,
    { readonly ok: true }
  >
}): Effect.Effect<ModelGraphSnapshot, ModelGraphRefreshError> {
  return decodeModelGraphSnapshot(input.response.result).pipe(
    Effect.mapError((error) =>
      modelGraphRefreshError({
        source: input.source,
        providerId: input.providerId,
        message: error.message,
      }),
    ),
    Effect.filterOrFail(
      (snapshot) => snapshot.providerId === input.providerId,
      (snapshot) =>
        modelGraphRefreshError({
          source: input.source,
          providerId: input.providerId,
          message: `Model graph provider "${input.providerId}" returned snapshot for mismatched provider "${snapshot.providerId}".`,
        }),
    ),
  )
}

type EnsureProviderInput = {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly personId: string
  readonly spaceId?: string
  readonly providerId: string
  readonly scope?: ServiceRuntimeScopeInput
}

type EnsureProviderCurrent<R> = (
  input: EnsureProviderInput,
) => Effect.Effect<ModelGraphRevisionRecord, ModelGraphRefreshFailure, R>

export function modelGraphSourceConfigurationFingerprint(
  source: GatewayPluginArtifactRuntimeSource,
) {
  return Effect.gen(function* () {
    if (source.serviceSettings === null && source.userSettings === null) {
      return undefined
    }
    const crypto = yield* Crypto.Crypto
    const bytes = new TextEncoder().encode(
      canonicalJson({
        serviceSettings: source.serviceSettings,
        userSettings: source.userSettings,
      }),
    )
    const digest = yield* crypto.digest("SHA-256", bytes)
    return `sha256:${Hex.encode(digest)}`
  })
}

function ensureProviderKey(
  input: EnsureProviderInput,
  configurationFingerprint: string | undefined,
): string {
  return [
    input.personId,
    input.source.pluginId,
    input.source.artifactFingerprint ?? "",
    configurationFingerprint ?? "",
    input.providerId,
  ].join("\0")
}

function currentRevisionForSource(input: {
  readonly revisions: ReadonlyArray<ModelGraphRevisionRecord>
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly providerId: string
}) {
  return Effect.gen(function* () {
    for (const revision of input.revisions) {
      if (
        revision.providerId === input.providerId &&
        revision.sourcePluginId === input.source.pluginId &&
        revision.sourceArtifactFingerprint ===
          input.source.artifactFingerprint &&
        revision.sourceConfigurationFingerprint ===
          (yield* modelGraphSourceConfigurationFingerprint(input.source))
      )
        return revision
    }
    return undefined
  })
}

export function makeEnsureModelGraphProviderCurrent<R>(input: {
  readonly repository: Pick<OuterModelGraphRepositoryApi, "listActiveRevisions">
  readonly refreshProvider: EnsureProviderCurrent<R>
}): Effect.Effect<EnsureProviderCurrent<R | Crypto.Crypto>> {
  return Effect.gen(function* () {
    type LeaderOutcome =
      | { readonly _tag: "result"; readonly revision: ModelGraphRevisionRecord }
      | { readonly _tag: "retry" }
    const inFlight = yield* Ref.make<
      ReadonlyMap<
        string,
        Deferred.Deferred<LeaderOutcome, ModelGraphRefreshFailure>
      >
    >(new Map())

    return (ensureInput) =>
      Effect.gen(function* () {
        const configurationFingerprint =
          yield* modelGraphSourceConfigurationFingerprint(ensureInput.source)
        const key = ensureProviderKey(ensureInput, configurationFingerprint)
        for (;;) {
          const outcome = yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const deferred = yield* Deferred.make<
                LeaderOutcome,
                ModelGraphRefreshFailure
              >()
              const action = yield* Ref.modify(
                inFlight,
                (
                  current,
                ): readonly [
                  (
                    | {
                        readonly _tag: "wait"
                        readonly deferred: typeof deferred
                      }
                    | { readonly _tag: "ensure" }
                  ),
                  ReadonlyMap<
                    string,
                    Deferred.Deferred<LeaderOutcome, ModelGraphRefreshFailure>
                  >,
                ] => {
                  const active = current.get(key)
                  if (active) {
                    return [{ _tag: "wait", deferred: active }, current]
                  }
                  const next = new Map(current)
                  next.set(key, deferred)
                  return [{ _tag: "ensure" }, next]
                },
              )
              if (action._tag === "wait") {
                return yield* restore(Deferred.await(action.deferred))
              }

              const exit = yield* Effect.exit(
                restore(
                  Effect.gen(function* () {
                    const revisions = yield* input.repository
                      .listActiveRevisions()
                      .pipe(
                        Effect.mapError((error) =>
                          modelGraphRefreshError({
                            source: ensureInput.source,
                            providerId: ensureInput.providerId,
                            message: error.message,
                          }),
                        ),
                      )
                    const current = yield* currentRevisionForSource({
                      revisions,
                      source: ensureInput.source,
                      providerId: ensureInput.providerId,
                    })
                    if (current) return current
                    return yield* input.refreshProvider(ensureInput)
                  }),
                ),
              )
              yield* Ref.update(inFlight, (current) => {
                if (current.get(key) !== deferred) return current
                const next = new Map(current)
                next.delete(key)
                return next
              })
              if (Exit.isSuccess(exit)) {
                const resolved: LeaderOutcome = {
                  _tag: "result",
                  revision: exit.value,
                }
                yield* Deferred.succeed(deferred, resolved)
                return resolved
              }
              if (Cause.hasInterruptsOnly(exit.cause)) {
                yield* Deferred.succeed(deferred, { _tag: "retry" })
                return yield* Effect.interrupt
              }
              yield* Deferred.failCause(deferred, exit.cause)
              return yield* Effect.failCause(exit.cause)
            }),
          )
          if (outcome._tag === "result") return outcome.revision
        }
      })
  })
}

export const outerModelGraphRefreshServiceLayer = Layer.effect(
  OuterModelGraphRefreshService,
  Effect.gen(function* () {
    const repository = yield* OuterModelGraphRepository
    const users = yield* OuterUsersRepository
    const pluginArtifactHost = yield* PluginArtifactHost

    const refreshProvider = (input: EnsureProviderInput) =>
      Effect.gen(function* () {
        const context = yield* buildArtifactServiceContext({
          source: input.source,
          personId: input.personId,
          spaceId: input.spaceId,
        }).pipe(
          Effect.provideService(OuterUsersRepository, users),
          Effect.mapError((error) =>
            error instanceof PlatformError
              ? error
              : modelGraphRefreshError({
                  source: input.source,
                  providerId: input.providerId,
                  message: error.message,
                }),
          ),
        )
        const response = yield* callProviderOperation({
          source: input.source,
          scope: providerScope(input),
          target: {
            kind: "modelGraphProvider",
            providerId: input.providerId,
          },
          operation: "snapshot",
          context: { ...context, executionHostControlPlane: true },
        }).pipe(
          Effect.provideService(PluginArtifactHost, pluginArtifactHost),
          Effect.mapError((error) =>
            modelGraphRefreshError({
              source: input.source,
              providerId: input.providerId,
              message: error.message,
            }),
          ),
        )
        if (!response.ok) {
          return yield* Effect.fail(
            modelGraphRefreshError({
              source: input.source,
              providerId: input.providerId,
              message: response.error.message,
              data: {
                code: response.error.code,
                data: response.error.data,
              },
            }),
          )
        }
        yield* Effect.yieldNow
        const snapshot = yield* decodeSnapshotResult({
          source: input.source,
          providerId: input.providerId,
          response,
        })
        yield* Effect.yieldNow
        return yield* repository
          .upsertActiveSnapshot({
            snapshot,
            source: {
              pluginId: input.source.pluginId,
              artifactFingerprint: input.source.artifactFingerprint,
              configurationFingerprint:
                yield* modelGraphSourceConfigurationFingerprint(input.source),
            },
          })
          .pipe(
            Effect.mapError((error) =>
              modelGraphRefreshError({
                source: input.source,
                providerId: input.providerId,
                message: error.message,
              }),
            ),
          )
      })

    const ensureProviderCurrent = yield* makeEnsureModelGraphProviderCurrent({
      repository,
      refreshProvider,
    })

    return OuterModelGraphRefreshService.of({
      refreshProvider,
      refreshSource: (input) =>
        Effect.all(
          sourceProviderCapabilityIds(
            input.source,
            "model_graph_provider",
            "providerId",
          ).map((providerId) => refreshProvider({ ...input, providerId })),
          { concurrency: 4 },
        ),
      ensureSourceCurrent: (input) =>
        Effect.all(
          sourceProviderCapabilityIds(
            input.source,
            "model_graph_provider",
            "providerId",
          ).map((providerId) =>
            ensureProviderCurrent({ ...input, providerId }),
          ),
          { concurrency: 4 },
        ),
    })
  }),
)
