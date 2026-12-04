import { personRef } from "@outer/gate/contracts/context-identity"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import {
  FLEET_MEMBER_REFUSAL_KEPT_MILLIS,
  FLEET_MEMBER_REFUSAL_MAX_STATEMENTS,
  FLEET_MEMBER_REFUSAL_SIGNATURE_DOMAIN,
  type FleetMemberRefusalStatement,
  FleetMemberRefusalStatementSchema,
} from "@outer/gate/contracts/fleet-fact-sync"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, eq, inArray, ne } from "drizzle-orm"
import { Cause, Clock, Effect, Option, PubSub, Schema } from "effect"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { CertifiedComputerAuthorLifecycle } from "#outer/fleet/certified-computer-author-lifecycle"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  feedConnectionAnnounced,
  hearMemberRefusalsWith,
  liveFeedConnection,
  type MemberRefusalFrame,
  tellPersonsComputers,
} from "#outer/fleet/feed-socket"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import {
  clearCarriedRefusal,
  listenToMemberRefusals,
  markCarriedRefusal,
  memberAccessRevokedMarks,
  memberSpacesOfOthers,
} from "#outer/spaces/member-refusal"
import { ownerComputerSaidIt } from "#outer/spaces/space-gone"
import { spaceStanders } from "#outer/spaces/space-standing"

const statementDigest = (statement: FleetMemberRefusalStatement["body"]) =>
  Effect.gen(function* () {
    const verifier = yield* FleetEd25519Verifier
    return yield* verifier.sha256(
      new TextEncoder().encode(canonicalJson(statement)),
    )
  })

const localPeople = (database: SqliteGatewayDatabaseService) =>
  database.db
    .select({ person: outerLocalAuthContextBindings.contextIdentityId })
    .from(outerLocalAuthContextBindings)
    .where(eq(outerLocalAuthContextBindings.status, "active"))
    .all()
    .pipe(Effect.map((rows) => new Set(rows.map((row) => row.person))))

const ownersRefusing = (
  database: SqliteGatewayDatabaseService,
  refusedPersonId: string,
) =>
  Effect.gen(function* () {
    const people = yield* localPeople(database)
    people.delete(refusedPersonId)
    if (people.size === 0) return []
    const spaces = yield* database.db
      .select({
        spaceId: outerUserSpaces.id,
        ownerId: outerUserSpaces.ownerPrincipalId,
      })
      .from(outerUserSpaces)
      .where(
        and(
          eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
          inArray(outerUserSpaces.ownerPrincipalId, [...people]),
          ne(outerUserSpaces.ownerPrincipalId, refusedPersonId),
        ),
      )
      .all()
    const owners = new Set<string>()
    for (const space of spaces) {
      if (owners.has(space.ownerId)) continue
      if (owners.size >= FLEET_MEMBER_REFUSAL_MAX_STATEMENTS) break
      const standers = yield* spaceStanders(database, space.spaceId)
      if (
        standers.some(
          (stander) => stander.contextIdentityId === refusedPersonId,
        )
      )
        owners.add(space.ownerId)
    }
    return [...owners]
  })

export function signMemberRefusals(refusedPersonId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const facts = yield* FleetFactRepository
    const authors = yield* CertifiedComputerAuthorLifecycle
    const computer = {
      computerId: (yield* (yield* LocalComputerIdentity).current()).computerId,
    }
    const statements: Array<FleetMemberRefusalStatement> = []
    for (const ownerId of yield* ownersRefusing(database, refusedPersonId)) {
      const signed = yield* Effect.gen(function* () {
        const current = yield* facts.resolveCurrentCertifiedComputerAuthor({
          context: personRef(ownerId),
          computer,
        })
        const at = yield* Clock.currentTimeMillis
        const signedAt = new Date(at).toISOString()
        const signer = yield* authors.resolveLocalAuthor({
          computer,
          lawFrontierDigest: current.lawFrontierDigest,
          signatureDomain: FLEET_MEMBER_REFUSAL_SIGNATURE_DOMAIN,
          issuedAt: signedAt,
          expiresAt: current.identity.expiresAt,
        })
        const body: FleetMemberRefusalStatement["body"] = {
          schemaVersion: 1,
          domain: FLEET_MEMBER_REFUSAL_SIGNATURE_DOMAIN,
          code: "member_access_revoked",
          ownerId,
          refusedPersonId,
          author: signer.identity.author,
          signedAt,
          expiresAt: new Date(
            at + FLEET_MEMBER_REFUSAL_KEPT_MILLIS,
          ).toISOString(),
        }
        const digest = yield* statementDigest(body)
        return yield* Schema.decodeUnknownEffect(
          FleetMemberRefusalStatementSchema,
        )({
          body,
          signature: {
            algorithm: "Ed25519",
            keyId: signer.identity.signingKey.keyId,
            signedPayloadSha256: digest,
            signatureMultibase: yield* signer.signPayloadSha256(digest),
          },
        })
      }).pipe(Effect.option)
      if (Option.isSome(signed)) statements.push(signed.value)
    }
    return statements
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "This computer could not sign its word that a person's access is turned off; it answers without it.",
        { refusedPersonId, cause: Cause.pretty(cause) },
      ).pipe(Effect.as(Array<FleetMemberRefusalStatement>())),
    ),
  )
}

const verifiedStatement = (
  database: SqliteGatewayDatabaseService,
  statement: FleetMemberRefusalStatement,
) =>
  Effect.gen(function* () {
    const facts = yield* FleetFactRepository
    const verifier = yield* FleetEd25519Verifier
    const { body, signature } = statement
    const now = yield* Clock.currentTimeMillis
    if (Date.parse(body.expiresAt) <= now) return false
    if (
      body.author.owner.kind !== "context_identity" ||
      body.author.owner.contextIdentityId !== body.ownerId
    )
      return false
    if (!(yield* localPeople(database)).has(body.refusedPersonId)) return false
    const certified = yield* facts.resolveAdmittedCertifiedComputerAuthor({
      author: body.author,
    })
    const digest = yield* statementDigest(body)
    if (
      body.signedAt < certified.issuedAt ||
      body.signedAt >= certified.expiresAt ||
      (certified.revokedAt !== null && body.signedAt >= certified.revokedAt) ||
      signature.keyId !== certified.signingKey.keyId ||
      signature.signedPayloadSha256 !== digest ||
      !(yield* verifier.verifyEd25519({
        payload: new TextEncoder().encode(digest),
        publicKeyMultibase: certified.signingKey.publicKeyMultibase,
        signature: signature.signatureMultibase,
      }))
    )
      return false
    for (const space of yield* memberSpacesOfOthers(database))
      if (
        space.ownerId === body.ownerId &&
        (yield* ownerComputerSaidIt({
          ownerId: body.ownerId,
          spaceId: space.spaceId,
          answeringComputerId: body.author.computer.computerId,
        }))
      )
        return true
    return false
  }).pipe(Effect.orElseSucceed(() => false))

export function carryMemberRefusals() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const pairings = yield* OuterComputerPairingRepository
    const context = yield* Effect.context<
      FleetFactRepository | FleetEd25519Verifier | SqliteGatewayDatabase
    >()
    const forwarded = new Map<string, string>()
    const tellAll = (input: {
      readonly personId: string
      readonly frame: MemberRefusalFrame
      readonly exceptComputerId?: string
    }) =>
      tellPersonsComputers(database, input).pipe(
        Effect.tap((told) =>
          told === 0
            ? Effect.void
            : Effect.logInfo(
                input.frame.kind === "member-refusal"
                  ? "This computer passed a Space owner's computer's signed word that this person's access is off to the person's other computers."
                  : "This computer told the person's other computers that a Space owner's computer answers this person again.",
                { personId: input.personId, told },
              ),
        ),
      )
    const carry = (statement: FleetMemberRefusalStatement, except?: string) =>
      Effect.gen(function* () {
        const { body } = statement
        const key = `${body.ownerId}\u0000${body.refusedPersonId}`
        const last = forwarded.get(key)
        if (
          last !== undefined &&
          Date.parse(body.signedAt) - Date.parse(last) <
            FLEET_MEMBER_REFUSAL_KEPT_MILLIS / 2
        )
          return
        forwarded.set(key, body.signedAt)
        yield* tellAll({
          personId: body.refusedPersonId,
          frame: { kind: "member-refusal", statement },
          ...(except === undefined ? {} : { exceptComputerId: except }),
        })
      })
    yield* listenToMemberRefusals(database, (change) =>
      Effect.gen(function* () {
        if (change.kind === "marked") {
          if (change.mark.statement !== undefined)
            yield* carry(change.mark.statement)
          return
        }
        for (const key of forwarded.keys())
          if (key.startsWith(`${change.ownerId}\u0000`)) forwarded.delete(key)
        for (const personId of yield* localPeople(database))
          yield* tellAll({
            personId,
            frame: {
              kind: "member-refusal-cleared",
              ownerId: change.ownerId,
              ownerComputerId: change.computerId,
            },
          })
      }).pipe(
        Effect.provide(context),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "A change in a person's access could not be passed to their other computers.",
            Cause.pretty(cause),
          ),
        ),
      ),
    )
    yield* hearMemberRefusalsWith(
      database,
      ({ fromComputerId, personId, frame }) =>
        Effect.gen(function* () {
          if (frame.kind === "member-refusal-cleared") {
            if (
              yield* clearCarriedRefusal({
                database,
                ownerId: frame.ownerId,
                computerId: frame.ownerComputerId,
              })
            ) {
              yield* Effect.logInfo(
                "Another of this person's computers heard a Space owner's computer answer this person again, so this computer stops showing that person's Tasks there as waiting on it.",
                { ownerId: frame.ownerId, computerId: frame.ownerComputerId },
              )
              yield* tellAll({
                personId,
                frame,
                exceptComputerId: fromComputerId,
              })
            }
            return
          }
          if (frame.statement.body.refusedPersonId !== personId) return
          if (!(yield* verifiedStatement(database, frame.statement))) return
          if (
            yield* markCarriedRefusal({ database, statement: frame.statement })
          )
            yield* carry(frame.statement, fromComputerId)
        }).pipe(
          Effect.provide(context),
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "What another of this person's computers passed on about their access could not be taken here.",
              Cause.pretty(cause),
            ),
          ),
        ),
    )
    const announced = yield* feedConnectionAnnounced(database)
    yield* PubSub.take(announced).pipe(
      Effect.flatMap((pairId) =>
        Effect.gen(function* () {
          const marks = memberAccessRevokedMarks(database)
          if (marks.length === 0) return
          if (Option.isNone(yield* liveFeedConnection(database, pairId))) return
          const pair = yield* pairings.getPairedComputerByPairId(pairId)
          if (pair === null) return
          for (const mark of marks)
            if (
              mark.statement !== undefined &&
              mark.statement.body.refusedPersonId === pair.personId
            )
              yield* tellPersonsComputers(database, {
                personId: pair.personId,
                pairId,
                frame: { kind: "member-refusal", statement: mark.statement },
              })
        }),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "This computer could not pass a person's access to a computer that connected.",
          Cause.pretty(cause),
        ),
      ),
      Effect.forever,
      Effect.forkScoped,
    )
  })
}
