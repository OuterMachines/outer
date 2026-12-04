import { FLEET_FRONTIER_CONTENT_OBSERVATION_VERSION } from "@outer/gate/contracts/fleet-frontier-content"
import type { FleetFactRecordFamily } from "@outer/gate/contracts/fleet-fact"
import type { FleetSpaceReplicationRule } from "@outer/gate/contracts/fleet-replication-law"
import {
  SPACE_CREDENTIAL_ENVELOPE_VERSION,
  SPACE_CREDENTIAL_GRANT_VERSION,
  SPACE_CREDENTIAL_RECEIPT_VERSION,
} from "@outer/gate/contracts/fleet-space-credential"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { SpaceLawRecord } from "@outer/gate/contracts/space-rules"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, gt, inArray, isNull, lte } from "drizzle-orm"
import { Clock, Effect } from "effect"
import { readCollectiveHomes } from "#outer/collectives/collective-homes"
import { outerCollectiveMemberships } from "#outer/database/collective-context-schema"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import { outerPairedComputers } from "#outer/database/identity-auth-schema"
import { outerFleetCertifiedComputerAuthorProjections } from "#outer/database/fleet-fact-schema"
import {
  outerSpaceCurrentMemberships,
  outerSpaceMembershipRevisions,
} from "#outer/database/space-schema"
import { outerSpaceMounts } from "#outer/database/space-mount-schema"
import { standsInSpace } from "#outer/spaces/space-standing"
import { readDependsOnTime } from "#outer/database/table-read-cache"
import {
  FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
  FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
  FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
} from "@outer/gate/contracts/fleet-seat"
import { FLEET_SPACE_REPLICATION_RULE_SCHEMA_VERSION } from "@outer/gate/contracts/fleet-replication-law"
import {
  FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION,
  FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
} from "@outer/gate/contracts/fleet-roster"
import { FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION } from "@outer/gate/contracts/fleet-computer-author-law-binding"

export const SEAT_CANDIDATE_RULE_EXPIRES_AT = "9999-12-31T23:59:59.999Z"

const fleetFamilies: ReadonlyArray<readonly [FleetFactRecordFamily, string]> = [
  ["seat", FLEET_SEAT_ENVELOPE_SCHEMA_VERSION],
  ["seat", FLEET_SEAT_TRANSITION_SCHEMA_VERSION],
  ["seat", FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION],
  ["retention", FLEET_FRONTIER_CONTENT_OBSERVATION_VERSION],
  ["fleet_trust", FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION],
  ["fleet_trust", FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION],
  ["fleet_trust", FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION],
  ["space_law", SPACE_CREDENTIAL_GRANT_VERSION],
  ["space_law", SPACE_CREDENTIAL_ENVELOPE_VERSION],
  ["space_law", SPACE_CREDENTIAL_RECEIPT_VERSION],
]

export function spaceLawDigestBody(law: SpaceLawRecord) {
  const { replication: _derivedFromFleet, ...body } = law
  return body
}

export function fleetRuleId(computerId: string, recordSchemaVersion: string) {
  return `rule:${computerId.toLowerCase().replaceAll("_", "-")}:${recordSchemaVersion}`
}

const readerFamilies = fleetFamilies.filter(
  ([recordFamily]) => recordFamily !== "space_law",
)

type SpaceFleetComputers = {
  readonly authors: ReadonlyArray<string>
  readonly draining: ReadonlyArray<{
    readonly computerId: string
    readonly until: string
  }>
  readonly readers: ReadonlyArray<string>
}

function computerRules(
  owner: OwnerPrincipalRef,
  computerId: string,
  families: typeof fleetFamilies,
  actions: FleetSpaceReplicationRule["actions"],
  expiresAt = SEAT_CANDIDATE_RULE_EXPIRES_AT,
) {
  return families.map(([recordFamily, recordSchemaVersion]) => ({
    schemaVersion: FLEET_SPACE_REPLICATION_RULE_SCHEMA_VERSION,
    ruleId: fleetRuleId(computerId, recordSchemaVersion),
    subject: { owner, computer: { computerId } },
    recordFamily,
    recordSchemaVersion,
    actions,
    assurance: "domain_verified" as const,
    retention: {
      class: "standard" as const,
      requiredDurableCopies: 1,
      retainForMillis: null,
    },
    expiresAt,
  }))
}

export function fleetComputerRules(input: {
  readonly owner: OwnerPrincipalRef
  readonly computers: SpaceFleetComputers
}): ReadonlyArray<FleetSpaceReplicationRule> {
  return [
    ...input.computers.authors.flatMap((computerId) =>
      computerRules(input.owner, computerId, fleetFamilies, ["author", "read"]),
    ),
    ...input.computers.draining.flatMap(({ computerId, until }) =>
      computerRules(
        input.owner,
        computerId,
        fleetFamilies,
        ["author", "read"],
        until,
      ),
    ),
    ...input.computers.readers.flatMap((computerId) =>
      computerRules(input.owner, computerId, readerFamilies, ["read"]),
    ),
  ]
}

export function spaceFleetComputers(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly localComputerId: string
  readonly spaceId: string
  readonly owner: OwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const viewers = (yield* input.database.db
      .select({ viewer: outerSpaceMounts.viewerPrincipalId })
      .from(outerSpaceMounts)
      .where(
        and(
          eq(outerSpaceMounts.spaceId, input.spaceId),
          eq(outerSpaceMounts.viewerPrincipalKind, "context_identity"),
        ),
      )).map((row) => row.viewer)
    const collective =
      input.owner.kind === "context_identity"
        ? null
        : yield* input.database.db
            .select({
              member: outerCollectiveMemberships.memberContextIdentityId,
              status: outerCollectiveMemberships.status,
            })
            .from(outerCollectiveMemberships)
            .where(
              eq(
                outerCollectiveMemberships.collectiveContextId,
                input.owner.collectiveContextId,
              ),
            )
    const members =
      input.owner.kind === "context_identity"
        ? [input.owner.contextIdentityId]
        : (collective ?? [])
            .filter((row) => row.status === "joined")
            .map((row) => row.member)
    const membershipHeldElsewhere = collective?.length === 0
    const spaceMembers = (yield* input.database.db
      .select({ member: outerSpaceMembershipRevisions.principalId })
      .from(outerSpaceCurrentMemberships)
      .innerJoin(
        outerSpaceMembershipRevisions,
        eq(
          outerSpaceMembershipRevisions.membershipRevisionId,
          outerSpaceCurrentMemberships.membershipRevisionId,
        ),
      )
      .where(
        and(
          eq(outerSpaceCurrentMemberships.spaceId, input.spaceId),
          eq(outerSpaceMembershipRevisions.status, "active"),
        ),
      )).map((row) => row.member)
    const standing = new Set([...members, ...spaceMembers])
    const mounting: Array<string> = []
    for (const viewer of viewers)
      if (
        !standing.has(viewer) &&
        (membershipHeldElsewhere ||
          (yield* standsInSpace(input.database, {
            spaceId: input.spaceId,
            contextIdentityId: viewer,
          })))
      )
        mounting.push(viewer)
    const none: SpaceFleetComputers = { authors: [], draining: [], readers: [] }
    const people = [...standing, ...mounting]
    if (people.length === 0) return none
    const accounts = yield* input.database.db
      .select({ person: outerLocalAuthContextBindings.contextIdentityId })
      .from(outerLocalAuthContextBindings)
      .where(
        and(
          inArray(outerLocalAuthContextBindings.contextIdentityId, people),
          eq(outerLocalAuthContextBindings.status, "active"),
        ),
      )
    if (accounts.length === 0) return none
    const peers = yield* input.database.db
      .select({
        computerId: outerPairedComputers.peerComputerId,
        personId: outerPairedComputers.personId,
      })
      .from(outerPairedComputers)
      .where(
        and(
          inArray(outerPairedComputers.personId, people),
          eq(outerPairedComputers.status, "active"),
        ),
      )
    const computerIds = [
      ...new Set([
        input.localComputerId,
        ...peers.map((row) => row.computerId),
      ]),
    ].toSorted()
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    if (input.owner.kind !== "context_identity") {
      yield* readDependsOnTime
      const held = yield* readCollectiveHomes({
        database: input.database,
        collectiveContextId: input.owner.collectiveContextId,
        at,
      })
      if (held === null)
        return { authors: computerIds, draining: [], readers: [] }
      const handingOver = new Set(held.draining.map((row) => row.computerId))
      return {
        authors: held.homes,
        draining: held.draining,
        readers: computerIds.filter(
          (computerId) =>
            !held.homes.includes(computerId) && !handingOver.has(computerId),
        ),
      }
    }
    const ownerId = input.owner.contextIdentityId
    const ownerHere = accounts.some((row) => row.person === ownerId)
    if (!ownerHere) yield* readDependsOnTime
    const certified = new Set(
      ownerHere
        ? []
        : (yield* input.database.db
            .selectDistinct({
              computerId:
                outerFleetCertifiedComputerAuthorProjections.computerId,
            })
            .from(outerFleetCertifiedComputerAuthorProjections)
            .where(
              and(
                eq(
                  outerFleetCertifiedComputerAuthorProjections.contextIdentityId,
                  ownerId,
                ),
                inArray(
                  outerFleetCertifiedComputerAuthorProjections.computerId,
                  computerIds,
                ),
                isNull(outerFleetCertifiedComputerAuthorProjections.revokedAt),
                lte(outerFleetCertifiedComputerAuthorProjections.issuedAt, at),
                gt(outerFleetCertifiedComputerAuthorProjections.expiresAt, at),
              ),
            )).map((row) => row.computerId),
    )
    const ownersComputer = ownerHere
      ? (computerId: string) =>
          computerId === input.localComputerId ||
          peers.some(
            (row) => row.computerId === computerId && row.personId === ownerId,
          )
      : (computerId: string) => certified.has(computerId)
    return {
      authors: computerIds.filter(ownersComputer),
      draining: [],
      readers: computerIds.filter((computerId) => !ownersComputer(computerId)),
    }
  })
}
