import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Clock, Effect, Option, Result } from "effect"
import { outerSpaceFolders } from "#outer/database/space-folder-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { leadDecisionForPerson } from "#outer/fleet/computer-lead"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { resolveCurrentTaskFleetSeatDecision } from "#outer/fleet/task-seat-authority"
import { journalSpaceScope } from "#outer/journal/entry"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import type { FolderHeadSeatInput } from "#outer/folders/folder-head-seat"

export type SeatDecision =
  | { readonly kind: "decides"; readonly personId: string | null }
  | {
      readonly kind: "follows"
      readonly lead: string
      readonly personId: string | null
    }
  | { readonly kind: "undecided" }

export const spaceHeadSeatsOf = (
  database: SqliteGatewayDatabaseService,
  spaceId?: string,
) =>
  database.db
    .select({
      spaceId: outerSpaceFolders.spaceId,
      folderId: outerSpaceFolders.folderId,
      ownerKind: outerUserSpaces.ownerPrincipalKind,
      ownerId: outerUserSpaces.ownerPrincipalId,
    })
    .from(outerSpaceFolders)
    .innerJoin(
      outerUserSpaces,
      eq(outerUserSpaces.id, outerSpaceFolders.spaceId),
    )
    .where(
      and(
        eq(outerSpaceFolders.role, "space_folder"),
        eq(outerSpaceFolders.status, "active"),
        spaceId === undefined
          ? undefined
          : eq(outerSpaceFolders.spaceId, spaceId),
      ),
    )
    .pipe(
      Effect.map((rows) =>
        rows.map(
          (row): FolderHeadSeatInput => ({
            folderId: row.folderId,
            spaceId: row.spaceId,
            ownerPrincipal: (row.ownerKind === "collective"
              ? { kind: "collective", collectiveContextId: row.ownerId }
              : {
                  kind: "context_identity",
                  contextIdentityId: row.ownerId,
                }) satisfies OwnerPrincipalRef,
          }),
        ),
      ),
    )

export const headSeatOf = (
  facts: FleetFactRepository["Service"],
  seat: FolderHeadSeatInput,
) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      resolveCurrentTaskFleetSeatDecision(facts, {
        taskId: seat.folderId,
        objectFamily: "folder",
        scope: journalSpaceScope(seat.spaceId),
        at: new Date(now).toISOString(),
        inspectLifecycle: true,
      }),
    ),
    Effect.map((decision) => decision.seat),
  )

const spaceHeadHolder = (spaceId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const facts = yield* FleetFactRepository
    const [seat] = yield* spaceHeadSeatsOf(database, spaceId)
    if (seat === undefined) return Option.none<string>()
    const current = yield* Effect.result(headSeatOf(facts, seat))
    if (Result.isFailure(current) || current.success.status !== "active")
      return Option.none<string>()
    return Option.some(current.success.holderComputer.computerId)
  })

export const seatDecisionFor = (input: {
  readonly owner: OwnerPrincipalRef
  readonly spaceId: string | undefined
  readonly family: "task" | "folder"
}) =>
  Effect.gen(function* () {
    if (input.owner.kind === "context_identity") {
      const personId = input.owner.contextIdentityId
      const decision = yield* leadDecisionForPerson(personId)
      switch (decision.kind) {
        case "lead":
          return { kind: "decides", personId } satisfies SeatDecision
        case "follower":
          return {
            kind: "follows",
            lead: decision.lead,
            personId,
          } satisfies SeatDecision
        case "undecided":
          return { kind: "undecided" } satisfies SeatDecision
      }
    }
    if (input.family === "folder")
      return { kind: "decides", personId: null } satisfies SeatDecision
    if (input.spaceId === undefined)
      return { kind: "undecided" } satisfies SeatDecision
    const holder = yield* spaceHeadHolder(input.spaceId)
    if (Option.isNone(holder))
      return { kind: "undecided" } satisfies SeatDecision
    const me = (yield* (yield* LocalComputerIdentity).current()).computerId
    if (holder.value !== me)
      return {
        kind: "follows",
        lead: holder.value,
        personId: null,
      } satisfies SeatDecision
    return { kind: "decides", personId: null } satisfies SeatDecision
  })
