import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { durableIdentityBase64Url } from "#outer/crypto/hash"
import { OuterUsersRepository } from "#outer/users/repository"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { placeError } from "@outer/services/place"
import {
  decodeSecretStoreScope,
  RuntimeSecretStoreService,
  type RuntimeSecretStoreServiceApi,
  SecretStoreRefSchema,
} from "@outer/services/secret-store"
import { Effect, Option, Redacted, Schema, Semaphore } from "effect"
import { carryOverPluginAccount } from "#outer/plugins/plugin-accounts"
import {
  hostOwnerAccountSecret,
  hostOwnerPluginOptions,
  type HostAccountPluginOptions,
} from "#outer/plugins/host-owner-account"
import { activeInfrastructureHostProviders } from "#outer/fleet/installed-infrastructure-host-provider"
import { PluginContributionIndex } from "#outer/plugins/contribution-index"
import { readPluginArtifact } from "#outer/plugins/artifact-reader"
import {
  carriedLoginKey,
  dropCarriedLogin,
} from "#outer/plugins/model-account-carry"
import { FleetRosterCrypto } from "#outer/fleet/roster-crypto"
import {
  FLEET_SSH_CLIENT_KEY_SCHEMA_VERSION,
  FleetSshClientKeyRecordJson,
  makeFleetSshClientKey,
  type FleetSshClientKey,
} from "#outer/fleet/ssh-client-key"
import * as Crypto from "@outer/utils/crypto"

const FLEET_CREDENTIAL_SCOPE_PREFIX = "fleet-credential:"

const decodeSecretStoreRef = Schema.decodeUnknownSync(SecretStoreRefSchema)

function fleetProviderCredentialScope(input: { readonly personId: string }) {
  return durableIdentityBase64Url("outer.fleet-provider-credential.owner.v1", [
    input.personId,
  ]).pipe(
    Effect.map((identity) =>
      decodeSecretStoreScope(`${FLEET_CREDENTIAL_SCOPE_PREFIX}${identity}`),
    ),
  )
}

function fleetProviderCredentialNamePrefix(providerId: string) {
  return durableIdentityBase64Url(
    "outer.fleet-provider-credential.provider.v1",
    [providerId],
  ).pipe(Effect.map((identity) => `provider:${identity}:`))
}

export function fleetProviderCredentialRef(input: {
  readonly personId: string
  readonly providerId: string
}) {
  return Effect.gen(function* () {
    const scope = yield* fleetProviderCredentialScope(input)
    const prefix = yield* fleetProviderCredentialNamePrefix(input.providerId)
    const name = yield* Crypto.Crypto.use((crypto) => crypto.randomUUIDv4)
    return decodeSecretStoreRef(`${scope}/${prefix}${name}`)
  })
}

export function newestFleetProviderCredential(input: {
  readonly secretStore: RuntimeSecretStoreServiceApi
  readonly personId: string
  readonly providerId: string
}) {
  return Effect.gen(function* () {
    const scope = yield* fleetProviderCredentialScope(input)
    const prefix = yield* fleetProviderCredentialNamePrefix(input.providerId)
    const stored = (yield* input.secretStore.listRefs({
      scope,
      prefix: `${scope}/${prefix}`,
    }))
      .filter(
        (entry) =>
          entry.scope === scope && entry.ref.startsWith(`${scope}/${prefix}`),
      )
      .toSorted((left, right) =>
        compareCanonicalText(right.updatedAt, left.updatedAt),
      )
    const newest = stored[0]
    const secret =
      newest === undefined
        ? null
        : yield* input.secretStore.get({ ref: newest.ref })
    return secret === null
      ? Option.none<Redacted.Redacted>()
      : Option.some(Redacted.make(secret.value))
  })
}

function fleetProviderCredentialRefs(input: {
  readonly secretStore: RuntimeSecretStoreServiceApi
  readonly personId: string
  readonly providerId: string
}) {
  return Effect.gen(function* () {
    const scope = yield* fleetProviderCredentialScope(input)
    const prefix = yield* fleetProviderCredentialNamePrefix(input.providerId)
    return (yield* input.secretStore.listRefs({
      scope,
      prefix: `${scope}/${prefix}`,
    }))
      .filter(
        (entry) =>
          entry.scope === scope && entry.ref.startsWith(`${scope}/${prefix}`),
      )
      .map((entry) => entry.ref)
  })
}

export const hostPersonPluginAccountSecrets = Effect.gen(function* () {
  const services =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof hostOwnerAccountSecret>>
    >()
  return (pluginId: string, kindId?: string) =>
    hostOwnerAccountSecret(pluginId, kindId).pipe(
      Effect.provide(services),
      Effect.mapError((cause) =>
        placeError({
          code: "provider_unavailable",
          message: `This computer's ${pluginId} account could not be read: ${cause.message}`,
          cause,
        }),
      ),
    )
})

export const hostPersonPluginOptions: Effect.Effect<
  (pluginId: string) => Effect.Effect<Option.Option<HostAccountPluginOptions>>,
  never,
  SqliteGatewayDatabase | OuterUsersRepository
> = Effect.gen(function* () {
  const services =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof hostOwnerPluginOptions>>
    >()
  return (pluginId: string) =>
    hostOwnerPluginOptions(pluginId).pipe(Effect.provide(services))
})

const sshClientKeyProviderId = (providerId: string) =>
  `${providerId}:ssh-client-key`

const sshClientKeyCreation = Semaphore.makeUnsafe(1)

export function ensureFleetSshClientKey(input: {
  readonly secretStore: RuntimeSecretStoreServiceApi
  readonly personId: string
  readonly providerId: string
}) {
  return Effect.gen(function* () {
    const providerId = sshClientKeyProviderId(input.providerId)
    const stored = yield* newestFleetProviderCredential({
      secretStore: input.secretStore,
      personId: input.personId,
      providerId,
    })
    if (Option.isSome(stored)) {
      const record = yield* Schema.decodeUnknownEffect(
        FleetSshClientKeyRecordJson,
      )(Redacted.value(stored.value))
      const key: FleetSshClientKey = {
        privateKey: Redacted.make(record.privateKey),
        publicKey: record.publicKey,
      }
      return key
    }
    const made = yield* makeFleetSshClientKey
    yield* input.secretStore.set({
      ref: yield* fleetProviderCredentialRef({
        personId: input.personId,
        providerId,
      }),
      value: yield* Schema.encodeEffect(FleetSshClientKeyRecordJson)({
        schemaVersion: FLEET_SSH_CLIENT_KEY_SCHEMA_VERSION,
        privateKey: Redacted.value(made.privateKey),
        publicKey: made.publicKey,
      }),
    })
    return made
  }).pipe(sshClientKeyCreation.withPermits(1))
}

export const hostPersonFleetSshClientKeys = Effect.gen(function* () {
  const secretStore = yield* RuntimeSecretStoreService
  const users = yield* OuterUsersRepository
  const crypto = yield* Crypto.Crypto
  const roster = yield* FleetRosterCrypto
  return (providerId: string) =>
    Effect.gen(function* () {
      const settings = yield* users.getServerSettings(null)
      if (settings.hostOwnerPersonId === null)
        return Option.none<FleetSshClientKey>()
      return Option.some(
        yield* ensureFleetSshClientKey({
          secretStore,
          personId: settings.hostOwnerPersonId,
          providerId,
        }),
      )
    }).pipe(
      Effect.provideService(Crypto.Crypto, crypto),
      Effect.provideService(FleetRosterCrypto, roster),
      Effect.mapError((cause) =>
        placeError({
          code: "provider_unavailable",
          message:
            "This computer's secret store could not hold its SSH client key for this provider.",
          cause,
        }),
      ),
    )
})

const sharedProviderLoginId = (pluginId: string) =>
  `hosted-computers:${pluginId}`

function keptProviderKey(input: {
  readonly secretStore: RuntimeSecretStoreServiceApi
  readonly personId: string
  readonly pluginId: string
}) {
  return Effect.gen(function* () {
    const stored = yield* newestFleetProviderCredential({
      secretStore: input.secretStore,
      personId: input.personId,
      providerId: input.pluginId,
    })
    if (Option.isSome(stored)) return stored
    const carried = yield* carriedLoginKey({
      personId: input.personId,
      providerId: sharedProviderLoginId(input.pluginId),
    })
    return Option.map(carried, (login) => login.key)
  })
}

export function carryOverProviderKeys() {
  return Effect.gen(function* () {
    const secretStore = yield* RuntimeSecretStoreService
    const users = yield* OuterUsersRepository
    const providers = yield* activeInfrastructureHostProviders(
      yield* PluginContributionIndex,
    )
    const owner = (yield* users.getServerSettings(null)).hostOwnerPersonId
    const people = [
      ...new Set([
        ...(yield* users.listActivePersons()),
        ...(owner === null ? [] : [owner]),
      ]),
    ]
    let carried = 0
    for (const provider of providers) {
      const kindId = provider.declaration.account
      if (kindId === undefined) continue
      const artifact = yield* readPluginArtifact({
        artifactRoot: provider.artifact.artifactRoot,
      })
      const kind = artifact.contributions.contributes.accounts?.kinds.find(
        (candidate) => candidate.id === kindId,
      )
      if (kind === undefined) continue
      const pluginId = provider.artifact.pluginId
      for (const personId of people) {
        const key = yield* keptProviderKey({
          secretStore,
          personId,
          pluginId,
        })
        if (Option.isNone(key)) continue
        if (
          yield* carryOverPluginAccount({
            personId,
            pluginId,
            kind,
            secret: key.value,
          })
        )
          carried += 1
        for (const ref of yield* fleetProviderCredentialRefs({
          secretStore,
          personId,
          providerId: pluginId,
        }))
          yield* secretStore.remove({ ref })
        const carriedLogin = yield* carriedLoginKey({
          personId,
          providerId: sharedProviderLoginId(pluginId),
        })
        if (Option.isSome(carriedLogin))
          yield* dropCarriedLogin(carriedLogin.value.row)
      }
    }
    return carried
  })
}
