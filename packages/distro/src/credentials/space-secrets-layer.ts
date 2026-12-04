import type { FleetOwnerRef } from "@outer/gate/contracts/fleet-fact"
import type { SecretName } from "@outer/gate/contracts/account-settings"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Layer, Option, Redacted } from "effect"
import {
  SpaceSecretRefused,
  SpaceSecrets,
  type SpaceSecretsApi,
} from "#outer/credentials/space-secrets"
import { sha256Hex } from "#outer/crypto/hash"
import {
  FleetSpaceCredentialAuthority,
  type SpaceCredentialIdentity,
} from "#outer/fleet/space-credential-authority"
import { makeSpaceCredentialUpkeep } from "#outer/fleet/space-credential-upkeep"
import { resolveSpaceOwner } from "#outer/spaces/task-space-access"
import * as Crypto from "@outer/utils/crypto"

const makeSpaceSecrets = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const custody = yield* FleetSpaceCredentialAuthority
  const upkeep = yield* makeSpaceCredentialUpkeep
  const crypto = yield* Crypto.Crypto

  const unavailable = (name: string) =>
    new SpaceSecretRefused({
      code: "custody_unavailable",
      name,
      message: `The secret ${name} could not be reached in custody on this computer.`,
    })

  const ownerOf = (spaceId: string, name: string) =>
    resolveSpaceOwner(spaceId).pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.map((space): FleetOwnerRef => space.owner),
      Effect.mapError(() => unavailable(name)),
    )

  const identityOf = (input: {
    readonly spaceId: string
    readonly name: SecretName
  }) =>
    Effect.gen(function* () {
      const owner = yield* ownerOf(input.spaceId, input.name)
      const digest = yield* sha256Hex([
        canonicalJson({ secret: input.name }),
      ]).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError(() => unavailable(input.name)),
      )
      return {
        owner,
        spaceId: input.spaceId,
        credentialId: `secret-${digest}`,
      } satisfies SpaceCredentialIdentity
    })

  const hold = (input: {
    readonly spaceId: string
    readonly name: SecretName
    readonly value: Redacted.Redacted
  }) =>
    Effect.gen(function* () {
      const identity = yield* identityOf(input)
      yield* upkeep
        .hold({
          ...identity,
          subject: { kind: "secret", name: input.name },
          credential: Redacted.make({
            type: "secret" as const,
            value: Redacted.value(input.value),
          }),
        })
        .pipe(Effect.mapError(() => unavailable(input.name)))
    })

  const release = (input: {
    readonly spaceId: string
    readonly name: SecretName
  }) =>
    identityOf(input).pipe(
      Effect.flatMap((identity) => upkeep.release(identity)),
      Effect.mapError(() => unavailable(input.name)),
    )

  const names = (spaceId: string) =>
    Effect.gen(function* () {
      const owner = yield* ownerOf(spaceId, "")
      const credentialIds = yield* custody
        .activeCredentialIds({ owner, spaceId })
        .pipe(Effect.mapError(() => unavailable("")))
      const found: Array<SecretName> = []
      for (const credentialId of credentialIds) {
        if (!credentialId.startsWith("secret-")) continue
        const current = yield* custody
          .current({ owner, spaceId, credentialId })
          .pipe(Effect.option)
        if (
          Option.isSome(current) &&
          current.value.record.status === "active" &&
          current.value.record.subject.kind === "secret"
        )
          found.push(current.value.record.subject.name)
      }
      return found.toSorted()
    })

  const use = <A, E, R>(input: {
    readonly spaceId: string
    readonly name: SecretName
    readonly use: (secret: Redacted.Redacted) => Effect.Effect<A, E, R>
  }) =>
    Effect.gen(function* () {
      const identity = yield* identityOf(input)
      yield* upkeep
        .renewIfDue(identity)
        .pipe(
          Effect.catch(() =>
            Effect.logWarning(
              "A held secret's custody could not be renewed on this computer; it stays usable until its current grant expires.",
              { name: input.name },
            ),
          ),
        )
      const current = yield* custody.current(identity).pipe(
        Effect.mapError(
          () =>
            new SpaceSecretRefused({
              code: "not_found",
              name: input.name,
              message: `No secret named ${input.name} is held in custody for this Space.`,
            }),
        ),
      )
      if (current.record.status !== "active")
        return yield* new SpaceSecretRefused({
          code: "not_found",
          name: input.name,
          message: `The secret ${input.name} was removed from custody.`,
        })
      yield* custody
        .install(identity)
        .pipe(Effect.mapError(() => unavailable(input.name)))
      return yield* custody
        .withSecret({
          ...identity,
          grantFactId: current.factId,
          use: input.use,
        })
        .pipe(
          Effect.catchTag("FleetCredentialCustodyError", () =>
            Effect.fail(unavailable(input.name)),
          ),
        )
    })

  return { hold, release, names, use } satisfies SpaceSecretsApi
})

export const spaceSecretsLayer = Layer.effect(SpaceSecrets, makeSpaceSecrets)
