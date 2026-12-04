import {
  FLEET_OWN_STREAMS_MAX_HEADS,
  type FleetOwnStreamHead,
} from "@outer/gate/contracts/fleet-fact-sync"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, asc, desc, eq, gt, gte, max } from "drizzle-orm"
import { Effect } from "effect"
import {
  outerFleetFactAuthorSequences,
  outerFleetFacts,
} from "#outer/database/fleet-fact-schema"
import { decodeStoredEnvelope } from "#outer/journal/stored-envelope"

export const readNewestOwnSignature = (
  database: SqliteGatewayDatabaseService,
  authorComputerId: string,
) =>
  Effect.map(
    database.db
      .select({ newest: max(outerFleetFactAuthorSequences.updatedAt) })
      .from(outerFleetFactAuthorSequences)
      .where(
        and(
          eq(outerFleetFactAuthorSequences.authorComputerId, authorComputerId),
        ),
      )
      .get(),
    (row) => row?.newest ?? null,
  )

export const readLocalOwnStreamHead = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly contextIdentityId: string
    readonly authorComputerId: string
    readonly streamId: string
  },
) =>
  Effect.map(
    database.db
      .select({
        principalId: outerFleetFactAuthorSequences.authorPrincipalId,
        sequence: outerFleetFactAuthorSequences.contiguousSequence,
        updatedAt: outerFleetFactAuthorSequences.updatedAt,
      })
      .from(outerFleetFactAuthorSequences)
      .where(
        and(
          eq(
            outerFleetFactAuthorSequences.contextIdentityId,
            input.contextIdentityId,
          ),
          eq(
            outerFleetFactAuthorSequences.authorComputerId,
            input.authorComputerId,
          ),
          eq(outerFleetFactAuthorSequences.streamId, input.streamId),
        ),
      )
      .orderBy(desc(outerFleetFactAuthorSequences.contiguousSequence))
      .limit(1)
      .get(),
    (row) => row ?? null,
  )

export const readLocalOwnFactAt = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly contextIdentityId: string
    readonly authorComputerId: string
    readonly principalId: string
    readonly streamId: string
    readonly sequence: number
  },
) =>
  Effect.map(
    database.db
      .select({ factId: outerFleetFacts.factId })
      .from(outerFleetFacts)
      .where(
        and(
          eq(outerFleetFacts.contextIdentityId, input.contextIdentityId),
          eq(outerFleetFacts.authorPrincipalId, input.principalId),
          eq(outerFleetFacts.authorComputerId, input.authorComputerId),
          eq(outerFleetFacts.streamId, input.streamId),
          eq(outerFleetFacts.streamSequence, input.sequence),
        ),
      )
      .get(),
    (row) => row?.factId ?? null,
  )

export const readOwnStreamHeads = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly authorComputerId: string
    readonly since: string
    readonly afterStreamId: string | null
  },
) =>
  Effect.gen(function* () {
    const rows = yield* database.db
      .select()
      .from(outerFleetFactAuthorSequences)
      .where(
        and(
          eq(
            outerFleetFactAuthorSequences.authorComputerId,
            input.authorComputerId,
          ),
          gte(outerFleetFactAuthorSequences.updatedAt, input.since),
          input.afterStreamId === null
            ? undefined
            : gt(outerFleetFactAuthorSequences.streamId, input.afterStreamId),
        ),
      )
      .orderBy(
        asc(outerFleetFactAuthorSequences.streamId),
        asc(outerFleetFactAuthorSequences.contextIdentityId),
      )
      .limit(FLEET_OWN_STREAMS_MAX_HEADS + 1)
    const full = rows.length > FLEET_OWN_STREAMS_MAX_HEADS
    const page = rows.slice(0, FLEET_OWN_STREAMS_MAX_HEADS)
    const cut = full ? page.at(-1)?.streamId : undefined
    const whole = page.filter((row) => row.streamId !== cut)
    const kept = whole.length === 0 ? page : whole
    const heads: Array<FleetOwnStreamHead> = []
    for (const row of kept) {
      const head = yield* database.db
        .select({
          streamSequence: outerFleetFacts.streamSequence,
          envelopeJson: outerFleetFacts.envelopeJson,
          factId: outerFleetFacts.factId,
        })
        .from(outerFleetFacts)
        .where(
          and(
            eq(outerFleetFacts.contextIdentityId, row.contextIdentityId),
            eq(outerFleetFacts.authorPrincipalId, row.authorPrincipalId),
            eq(outerFleetFacts.authorComputerId, row.authorComputerId),
            eq(outerFleetFacts.streamId, row.streamId),
          ),
        )
        .orderBy(desc(outerFleetFacts.streamSequence))
        .limit(1)
        .get()
      if (head === undefined) continue
      const envelope = yield* decodeStoredEnvelope(head.envelopeJson)
      heads.push({
        owner: envelope.payload.author.owner,
        scope: envelope.payload.scope,
        recordFamily: envelope.payload.recordFamily,
        streamId: row.streamId,
        sequence: head.streamSequence,
        factId: head.factId,
      })
    }
    return {
      heads,
      nextAfterStreamId: full ? (kept.at(-1)?.streamId ?? null) : null,
    }
  })
