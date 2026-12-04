import {
  fleetOwnerFactScope,
  FleetEd25519Verifier,
  type FleetFullComputerFactAuthor,
  type FleetHeldStream,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import { fleetOwnerPublicAdmissionAuthority } from "@outer/gate/contracts/fleet-owner-public-authority"
import type { FleetReplicaBootstrapFact } from "@outer/gate/contracts/fleet-replica-bootstrap"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, eq } from "drizzle-orm"
import { Clock, Data, Effect } from "effect"
import { outerFleetCertifiedComputerAuthorProjections } from "#outer/database/fleet-fact-schema"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { latestPeerTime } from "#outer/fleet/peer-clock"
import {
  FleetOwnerPublicAuthority,
  fleetOwnerIdentityId,
} from "#outer/fleet/owner-public-authority"

export class JournalCommandTrustError extends Data.TaggedError(
  "JournalCommandTrustError",
)<{
  readonly message: string
}> {}

export function exportJournalCommandTrust(input: {
  readonly owner: FleetOwnerRef
  readonly authors: ReadonlyArray<FleetFullComputerFactAuthor>
  readonly frontierIds?: ReadonlyArray<string>
  readonly held: ReadonlyArray<FleetHeldStream>
  readonly budgetBytes: number
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const facts = yield* FleetFactRepository
    const frontiers = yield* Effect.forEach(input.authors, (author) =>
      Effect.gen(function* () {
        if (!ownerPrincipalRefsEqual(author.owner, input.owner))
          return yield* new JournalCommandTrustError({
            message:
              "A command may export only its original owner's public trust.",
          })
        const certified = yield* facts.resolveAdmittedCertifiedComputerAuthor({
          author,
        })
        const projection = yield* database.db
          .select({
            frontierId: outerFleetCertifiedComputerAuthorProjections.frontierId,
          })
          .from(outerFleetCertifiedComputerAuthorProjections)
          .where(
            and(
              eq(
                outerFleetCertifiedComputerAuthorProjections.contextIdentityId,
                fleetOwnerIdentityId(input.owner),
              ),
              eq(
                outerFleetCertifiedComputerAuthorProjections.computerId,
                author.computer.computerId,
              ),
              eq(
                outerFleetCertifiedComputerAuthorProjections.certificateRef,
                certified.author.certificateRef,
              ),
            ),
          )
          .get()
        if (projection === undefined)
          return yield* new JournalCommandTrustError({
            message:
              "The command author has no original public certificate frontier.",
          })
        return projection.frontierId
      }),
    )
    const page = yield* facts.exportTrustClosure({
      owner: input.owner,
      frontierIds: [...new Set([...frontiers, ...(input.frontierIds ?? [])])],
      factIds: [],
      held: input.held,
      unnamedStreams: "unheld",
      budgetBytes: input.budgetBytes,
    })
    if (
      new TextEncoder().encode(canonicalJson(page.facts)).byteLength >
      input.budgetBytes
    )
      return yield* new JournalCommandTrustError({
        message: "A public trust page exceeded its own byte budget.",
      })
    return page
  })
}

export function admitJournalCommandTrust(input: {
  readonly owner: FleetOwnerRef
  readonly spaceId?: string
  readonly facts: ReadonlyArray<FleetReplicaBootstrapFact>
}) {
  return Effect.gen(function* () {
    const facts = yield* FleetFactRepository
    const verifier = yield* FleetEd25519Verifier
    const receivedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const authority = yield* (yield* FleetOwnerPublicAuthority).resolve({
      owner: input.owner,
      ...(input.spaceId === undefined ? {} : { spaceId: input.spaceId }),
      at: receivedAt,
    })
    const admissions = yield* Effect.forEach(input.facts, (entry) =>
      Effect.gen(function* () {
        if (
          entry.envelope.payload.recordFamily !== "fleet_trust" ||
          canonicalJson(entry.envelope.payload.scope) !==
            canonicalJson(fleetOwnerFactScope(input.owner)) ||
          !ownerPrincipalRefsEqual(
            entry.envelope.payload.author.owner,
            input.owner,
          ) ||
          !ownerPrincipalRefsEqual(
            entry.certifiedAuthor.author.owner,
            input.owner,
          ) ||
          entry.admittedAt > latestPeerTime(receivedAt) ||
          entry.admittedAt < entry.envelope.payload.authoredAt
        )
          return yield* new JournalCommandTrustError({
            message:
              "Command trust may contain only exact public owner records with their original admission intervals.",
          })
        const historical = yield* fleetOwnerPublicAdmissionAuthority({
          authority,
          certifyingKeyId: entry.certifiedAuthor.certifyingKeyId,
          computer: entry.certifiedAuthor.author.computer,
          admittedAt: entry.admittedAt,
        }).pipe(Effect.provideService(FleetEd25519Verifier, verifier))
        return {
          ...entry,
          expectedContext: input.owner,
          expectedComputer: entry.certifiedAuthor.author.computer,
          expectedScope: entry.envelope.payload.scope,
          ...historical,
        }
      }),
    )
    if (admissions.length > 0) yield* facts.admitBatch(admissions)
  })
}
