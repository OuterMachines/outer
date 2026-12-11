import { compareCanonicalText } from "@outer/utils/canonical-json"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { Cause, Effect, Exit, Match, Option, Predicate, Schema } from "effect"
import type { GatewayProviderAuthRecord } from "#outer/gateway/http/types"
import {
  metadataString,
  providerCapabilities,
  recordArrayField,
} from "#outer/plugins/runtime-source-schema"
import {
  type GatewayPluginRuntimeSource,
  sourceProviderCapabilityIds,
} from "#outer/plugins/runtime-source-schema"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import {
  buildArtifactServiceContext,
  callProviderLifecycle,
  type ProviderRuntimeTarget,
} from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import { PluginLoadRefused } from "#outer/runtime/services/plugin-runtime/artifact-host"
import { OuterUsersRepository } from "#outer/users/repository"
import { OuterRuntimeProviderAvailabilityRepository } from "#outer/spaces/provider-state-repository"
import { sha256Hex } from "#outer/crypto/hash"

const ProviderAvailabilitySchema = Schema.Struct({
  available: Schema.Boolean,
  reason: Schema.optional(Schema.String),
})

type ProviderAvailability = Schema.Schema.Type<
  typeof ProviderAvailabilitySchema
>

const RuntimeProviderKindSchema = Schema.Literals([
  "evidence_search",
  "execution_surface",
  "sandbox",
  "transcription",
  "image",
  "classifier",
])
type RuntimeProviderKind = Schema.Schema.Type<typeof RuntimeProviderKindSchema>

const RuntimeProviderAvailabilityInputSchema = Schema.Struct({
  kind: RuntimeProviderKindSchema,
  personId: Schema.String,
  spaceId: Schema.String,
  spaceSlug: Schema.String,
  id: Schema.String,
  cache: Schema.optional(Schema.Boolean),
})

function sourceHasProvider(input: {
  readonly source: GatewayPluginRuntimeSource
  readonly kind: RuntimeProviderKind
  readonly id: string
}) {
  const providedFacet = (type: string, fields: ReadonlyArray<string>) =>
    providerCapabilities(input.source.providers, type).some((provide) =>
      fields.some((field) => metadataString(provide[field]) === input.id),
    )
  return Match.value(input.kind).pipe(
    Match.when("sandbox", () => {
      return providedFacet("workspace_provider", ["providerId", "id"])
    }),
    Match.when("evidence_search", () => {
      return providedFacet("evidence_search_provider", ["providerId", "id"])
    }),
    Match.when("execution_surface", () => {
      return providedFacet("execution_surface", ["surfaceId", "id"])
    }),
    Match.when("transcription", () => {
      return providedFacet("transcription_service", [
        "transcriptionServiceId",
        "id",
      ])
    }),
    Match.when("image", () => {
      return providedFacet("image_service", ["imageServiceId", "id"])
    }),
    Match.when("classifier", () => {
      return providedFacet("classifier_service", ["classifierServiceId", "id"])
    }),
    Match.exhaustive,
  )
}

function sourceCredentialProviderIds(source: GatewayPluginRuntimeSource) {
  return [
    ...sourceProviderCapabilityIds(
      source,
      "model_access_provider",
      "providerId",
    ),
    ...source.providers.flatMap((provider) =>
      recordArrayField(provider.capabilities).flatMap((capability) =>
        Array.isArray(capability.credentialProviderIds)
          ? capability.credentialProviderIds.filter(Predicate.isString)
          : [],
      ),
    ),
  ]
}

function serviceFacetServiceId(input: {
  readonly source: GatewayPluginRuntimeSource
  readonly type: string
  readonly field: string
  readonly id: string
}) {
  for (const service of input.source.providers) {
    for (const provide of recordArrayField(service.capabilities)) {
      if (
        provide.type === input.type &&
        metadataString(provide[input.field]) === input.id
      ) {
        return (
          metadataString(provide.serviceId) ??
          metadataString(service.providerId) ??
          metadataString(service.serviceId) ??
          metadataString(service.id)
        )
      }
    }
  }
  return null
}

function providerAvailabilityCacheKey(input: {
  readonly kind: RuntimeProviderKind
  readonly personId: string
  readonly spaceId: string
  readonly spaceSlug: string
  readonly id: string
  readonly settingsFingerprint?: string
}) {
  return [
    input.kind,
    input.personId,
    input.spaceId,
    input.id.trim().toLowerCase(),
    input.settingsFingerprint ?? "settings:null",
  ].join("\u0000")
}

const stableJson = sharedCanonicalJson

function providerSettingsFingerprint(
  source: Pick<GatewayPluginRuntimeSource, "serviceSettings" | "userSettings">,
) {
  return sha256Hex([
    stableJson({
      serviceSettings: source.serviceSettings,
      userSettings: source.userSettings,
    }),
  ]).pipe(Effect.map((digest) => `sha256:${digest}`))
}

function providerAuthFingerprint(
  profiles: ReadonlyArray<GatewayProviderAuthRecord>,
) {
  return stableJson(
    profiles
      .map((profile) => ({
        providerId: profile.providerId,
        connected: profile.connected,
        credentialType: profile.credentialType,
        updatedAt: profile.updatedAt,
      }))
      .sort((left, right) =>
        compareCanonicalText(left.providerId, right.providerId),
      ),
  )
}

function providerSourceFingerprint(input: {
  readonly source: GatewayPluginRuntimeSource
  readonly profiles: ReadonlyArray<GatewayProviderAuthRecord>
}) {
  return providerSettingsFingerprint(input.source).pipe(
    Effect.map((settings) =>
      stableJson({
        artifact: input.source.artifactFingerprint ?? null,
        settings,
        providerAuth: providerAuthFingerprint(input.profiles),
      }),
    ),
  )
}

export const AVAILABILITY_KEPT_ACROSS_RUNTIME_STARTS: ReadonlyArray<RuntimeProviderKind> =
  ["transcription", "image", "classifier"]

function cacheProviderAvailability(input: {
  readonly kind: RuntimeProviderKind
  readonly personId: string
  readonly spaceId: string
  readonly spaceSlug: string
  readonly id: string
  readonly settingsFingerprint: string
  readonly availability: ProviderAvailability
}) {
  return Effect.gen(function* () {
    const cache = yield* OuterRuntimeProviderAvailabilityRepository
    return yield* cache.upsertProviderAvailability({
      cacheKey: providerAvailabilityCacheKey(input),
      personId: input.personId,
      spaceId: input.spaceId,
      kind: input.kind,
      providerId: input.id,
      available: input.availability.available,
      reason: input.availability.reason ?? null,
    })
  })
}

function cachedProviderAvailability(input: {
  readonly kind: RuntimeProviderKind
  readonly personId: string
  readonly spaceId: string
  readonly spaceSlug: string
  readonly id: string
  readonly settingsFingerprint: string
}) {
  return Effect.gen(function* () {
    const cache = yield* OuterRuntimeProviderAvailabilityRepository
    const record = yield* cache.getProviderAvailability({
      cacheKey: providerAvailabilityCacheKey(input),
      personId: input.personId,
      spaceId: input.spaceId,
    })
    if (!record) return null
    return yield* Schema.decodeUnknownEffect(ProviderAvailabilitySchema)({
      available: record.available,
      reason: record.reason ?? undefined,
    })
  })
}

function resolveSourceAvailability(input: {
  readonly source: GatewayPluginRuntimeSource
  readonly kind: RuntimeProviderKind
  readonly personId: string
  readonly spaceId: string
  readonly spaceSlug: string
  readonly id: string
  readonly profiles: ReadonlyArray<GatewayProviderAuthRecord>
}) {
  return Effect.gen(function* () {
    const target = runtimeProviderServiceTarget(input)
    const response = yield* callProviderLifecycle({
      source: input.source,
      scope: {
        scope: "user",
        personId: input.personId,
      },
      target: {
        kind: target.kind,
        providerId: target.providerId,
      },
      operation: "resolveState",
      serviceInput: {
        kind: input.kind,
        id: input.id,
        spaceSlug: input.spaceSlug,
      },
      context: yield* buildArtifactServiceContext({
        source: input.source,
        personId: input.personId,
        spaceId: input.spaceId,
        profiles: input.profiles,
      }),
    })
    if (!response.ok) {
      return yield* Effect.fail(new Error(response.error.message))
    }
    return yield* Schema.decodeUnknownEffect(ProviderAvailabilitySchema)(
      response.result ?? { available: true },
    )
  })
}

function runtimeProviderServiceTarget(input: {
  readonly source: GatewayPluginRuntimeSource
  readonly kind: RuntimeProviderKind
  readonly id: string
}): ProviderRuntimeTarget {
  return Match.value(input.kind).pipe(
    Match.when("evidence_search", (): ProviderRuntimeTarget => {
      return { kind: "evidenceSearchProvider", providerId: input.id }
    }),
    Match.when("execution_surface", (): ProviderRuntimeTarget => {
      return {
        kind: "provider",
        providerId:
          serviceFacetServiceId({
            source: input.source,
            type: "execution_surface",
            field: "surfaceId",
            id: input.id,
          }) ?? input.id,
      }
    }),
    Match.when("sandbox", (): ProviderRuntimeTarget => {
      return { kind: "workspace", providerId: input.id }
    }),
    Match.when("transcription", (): ProviderRuntimeTarget => {
      return { kind: "transcription", providerId: input.id }
    }),
    Match.when("image", (): ProviderRuntimeTarget => {
      return { kind: "image", providerId: input.id }
    }),
    Match.when("classifier", (): ProviderRuntimeTarget => {
      return { kind: "classifier", providerId: input.id }
    }),
    Match.exhaustive,
  )
}

function resolveRuntimeProviderAvailabilityCached(input: {
  readonly kind: RuntimeProviderKind
  readonly personId: string
  readonly spaceId: string
  readonly spaceSlug: string
  readonly id: string
  readonly cache?: boolean
  readonly sources?: ReadonlyArray<GatewayPluginRuntimeSource>
}) {
  return Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(
      RuntimeProviderAvailabilityInputSchema,
    )(input)
    const sources =
      input.sources ??
      (yield* listActiveGatewayPluginRuntimeSourcesForUser(decoded.personId))
    for (const source of sources) {
      if (
        !sourceHasProvider({
          source,
          kind: decoded.kind,
          id: decoded.id,
        })
      ) {
        continue
      }
      const users = yield* OuterUsersRepository
      const providerIds = sourceCredentialProviderIds(source)
      const profiles = (yield* users.listProviderAuth(decoded.personId)).filter(
        (profile) => providerIds.includes(profile.providerId),
      )
      const settingsFingerprint = yield* providerSourceFingerprint({
        source,
        profiles,
      })
      if (decoded.cache === false) return null
      return yield* cachedProviderAvailability({
        kind: decoded.kind,
        personId: decoded.personId,
        spaceId: decoded.spaceId,
        spaceSlug: decoded.spaceSlug,
        id: decoded.id,
        settingsFingerprint,
      })
    }
    return null
  })
}

type RuntimeProviderAvailabilityRead = {
  readonly kind: RuntimeProviderKind
  readonly personId: string
  readonly spaceId: string
  readonly spaceSlug: string
  readonly id: string
  readonly cache?: boolean
  readonly sources?: ReadonlyArray<GatewayPluginRuntimeSource>
}

export function refreshRuntimeProviderAvailability(
  input: RuntimeProviderAvailabilityRead,
) {
  return readRuntimeProviderAvailability({ ...input, reuseKept: false })
}

export function keptRuntimeProviderAvailability(
  input: Omit<RuntimeProviderAvailabilityRead, "cache">,
) {
  return readRuntimeProviderAvailability({ ...input, reuseKept: true })
}

function readRuntimeProviderAvailability(
  input: RuntimeProviderAvailabilityRead & { readonly reuseKept: boolean },
) {
  return Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(
      RuntimeProviderAvailabilityInputSchema,
    )({
      kind: input.kind,
      personId: input.personId,
      spaceId: input.spaceId,
      spaceSlug: input.spaceSlug,
      id: input.id,
      cache: input.cache,
    })
    const sources =
      input.sources ??
      (yield* listActiveGatewayPluginRuntimeSourcesForUser(decoded.personId))
    for (const source of sources) {
      if (
        !sourceHasProvider({
          source,
          kind: decoded.kind,
          id: decoded.id,
        })
      ) {
        continue
      }
      const users = yield* OuterUsersRepository
      const providerIds = sourceCredentialProviderIds(source)
      const profiles = (yield* users.listProviderAuth(decoded.personId)).filter(
        (profile) => providerIds.includes(profile.providerId),
      )
      const settingsFingerprint = yield* providerSourceFingerprint({
        source,
        profiles,
      })
      const kept = input.reuseKept
        ? yield* cachedProviderAvailability({
            kind: decoded.kind,
            personId: decoded.personId,
            spaceId: decoded.spaceId,
            spaceSlug: decoded.spaceSlug,
            id: decoded.id,
            settingsFingerprint,
          })
        : null
      if (kept !== null) return kept
      const refreshed = yield* Effect.exit(
        resolveSourceAvailability({
          source,
          kind: decoded.kind,
          personId: decoded.personId,
          spaceId: decoded.spaceId,
          spaceSlug: decoded.spaceSlug,
          id: decoded.id,
          profiles,
        }),
      )
      if (Exit.isSuccess(refreshed)) {
        if (decoded.cache !== false) {
          yield* cacheProviderAvailability({
            kind: decoded.kind,
            personId: decoded.personId,
            spaceId: decoded.spaceId,
            spaceSlug: decoded.spaceSlug,
            id: decoded.id,
            settingsFingerprint,
            availability: refreshed.value,
          })
        }
        return refreshed.value
      }
      const refusal = Cause.findErrorOption(refreshed.cause).pipe(
        Option.filter((error) => error instanceof PluginLoadRefused),
      )
      if (Option.isSome(refusal))
        return yield* Schema.decodeUnknownEffect(ProviderAvailabilitySchema)({
          available: false,
          reason: refusal.value.message,
        })
      const cached =
        decoded.cache === false
          ? null
          : yield* cachedProviderAvailability({
              kind: decoded.kind,
              personId: decoded.personId,
              spaceId: decoded.spaceId,
              spaceSlug: decoded.spaceSlug,
              id: decoded.id,
              settingsFingerprint,
            })
      if (cached) return cached
      const unavailable = yield* Schema.decodeUnknownEffect(
        ProviderAvailabilitySchema,
      )({
        available: false,
        reason: `Failed to refresh runtime provider "${decoded.id}" availability.`,
      })
      return unavailable
    }
    return null
  })
}

export function resolveRuntimeProviderAvailability(input: {
  readonly kind: RuntimeProviderKind
  readonly personId: string
  readonly spaceId: string
  readonly spaceSlug: string
  readonly id: string
  readonly cache?: boolean
  readonly sources?: ReadonlyArray<GatewayPluginRuntimeSource>
}) {
  return resolveRuntimeProviderAvailabilityCached(input)
}
