import type { FleetOwnerRef } from "@outer/gate/contracts/fleet-fact"
import type { FleetSpaceCredentialGrantV2 } from "@outer/gate/contracts/fleet-space-credential"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Duration, Effect, Option, PubSub, type Redacted } from "effect"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { openFleetChanges } from "#outer/fleet/fleet-changes"
import {
  type CustodyCredential,
  FleetSpaceCredentialAuthority,
  type SpaceCredentialIdentity,
} from "#outer/fleet/space-credential-authority"
import { FleetSpaceCredentialRecipientKey } from "#outer/fleet/space-credential-recipient-key"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"

const RECIPIENT_KEYS_WAIT = Duration.seconds(30)

const midpoint = (issuedAt: string, expiresAt: string) =>
  new Date((Date.parse(issuedAt) + Date.parse(expiresAt)) / 2).toISOString()

export const makeSpaceCredentialUpkeep = Effect.gen(function* () {
  const custody = yield* FleetSpaceCredentialAuthority
  const keys = yield* FleetSpaceCredentialRecipientKey
  const facts = yield* FleetFactRepository
  const local = yield* LocalComputerIdentity
  const database = yield* SqliteGatewayDatabase
  const now = Clock.currentTimeMillis.pipe(
    Effect.map((at) => new Date(at).toISOString()),
  )

  const recipientKeysArrived = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      if (Option.isSome(yield* SqliteTransactionContext)) return
      const changes = yield* PubSub.subscribe(yield* openFleetChanges(database))
      while ((yield* custody.missingRecipientKeys(identity)).length > 0)
        yield* PubSub.take(changes)
    }).pipe(
      Effect.scoped,
      Effect.timeoutOption(RECIPIENT_KEYS_WAIT),
      Effect.catch(() => Effect.void),
      Effect.asVoid,
    )

  const certificateExpiry = (owner: FleetOwnerRef) =>
    Effect.gen(function* () {
      const computer = yield* local.current()
      const certified = yield* facts.resolveCurrentCertifiedComputerAuthor({
        context: owner,
        computer,
      })
      return { computer, expiresAt: certified.identity.expiresAt }
    })

  const ensureRecipientKey = (owner: FleetOwnerRef) =>
    Effect.gen(function* () {
      const certificate = yield* certificateExpiry(owner)
      const at = yield* now
      const current = yield* keys.current(
        owner,
        certificate.computer.computerId,
      )
      if (
        current !== null &&
        current.record.status === "active" &&
        current.record.expiresAt > at &&
        (at < midpoint(current.record.issuedAt, current.record.expiresAt) ||
          certificate.expiresAt <= current.record.expiresAt)
      )
        return
      yield* keys.prepare({
        owner,
        expectedGeneration: current?.record.generation ?? 0,
        expiresAt: certificate.expiresAt,
      })
    })

  const renewIfDue = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const latest = yield* custody.latest(identity)
      if (latest === null || latest.record.status !== "active") return
      const at = yield* now
      const certificate = yield* certificateExpiry(identity.owner)
      if (
        at < midpoint(latest.record.issuedAt, latest.record.expiresAt) ||
        certificate.expiresAt <= latest.record.expiresAt
      )
        return
      yield* ensureRecipientKey(identity.owner)
      yield* custody.acquire({
        ...identity,
        credentialVersion: latest.record.credentialVersion,
        expectedGeneration: latest.record.revocationGeneration,
        subject: latest.record.subject,
        expiresAt: certificate.expiresAt,
      })
    })

  const hold = (
    input: SpaceCredentialIdentity & {
      readonly subject: FleetSpaceCredentialGrantV2["subject"]
      readonly credential: Redacted.Redacted<CustodyCredential>
    },
  ) =>
    Effect.gen(function* () {
      yield* ensureRecipientKey(input.owner)
      yield* recipientKeysArrived(input)
      const latest = yield* custody.latest(input)
      const certificate = yield* certificateExpiry(input.owner)
      return yield* custody.acquire({
        owner: input.owner,
        spaceId: input.spaceId,
        credentialId: input.credentialId,
        credentialVersion: (latest?.record.credentialVersion ?? 0) + 1,
        expectedGeneration: latest?.record.revocationGeneration ?? 0,
        subject: input.subject,
        expiresAt: certificate.expiresAt,
        credential: input.credential,
      })
    })

  const release = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const latest = yield* custody.latest(identity)
      if (latest === null || latest.record.status !== "active") return false
      const certificate = yield* certificateExpiry(identity.owner)
      yield* custody.acquire({
        ...identity,
        credentialVersion: latest.record.credentialVersion,
        expectedGeneration: latest.record.revocationGeneration,
        subject: latest.record.subject,
        expiresAt: certificate.expiresAt,
        status: "revoked",
      })
      return true
    })

  return { certificateExpiry, ensureRecipientKey, renewIfDue, hold, release }
})
