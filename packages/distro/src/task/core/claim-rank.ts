import {
  LEAD_CONNECTION_KEY_PREFIX,
  LeadConnectionStatementSchema,
  leadOwnerId,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import {
  spaceManagerComputers,
  type ManagerComputers,
} from "@outer/gate/contracts/manager-computers"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, like } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { LeadConnections, ownerLeadOrder } from "#outer/lead/lead-connections"
import { outerLeadObjects } from "#outer/lead/lead-schema"
import { SpaceRulesStore } from "#outer/spaces/space-rules"

export const CLAIM_RANK_WAIT_MS = 2_000

const decodeStatement = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadConnectionStatementSchema),
)

function rankedComputers(input: {
  readonly managers: ManagerComputers
  readonly leadOrder: ReadonlyArray<string>
  readonly lead: string | null
  readonly connected: ReadonlySet<string>
  readonly here: string
}) {
  const named = [
    ...new Set([
      ...input.managers.flatMap((entry) =>
        entry.kind === "lead"
          ? input.lead === null
            ? []
            : [input.lead]
          : [entry.computer],
      ),
      ...input.leadOrder,
    ]),
  ].filter(
    (computer) =>
      computer === input.lead ||
      computer === input.here ||
      input.connected.has(computer),
  )
  return named.includes(input.here) ? named : [...named, input.here]
}

const othersOf = (owner: LeadOwner) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const connections = yield* LeadConnections
    const here = (yield* (yield* LocalComputerIdentity).current()).computerId
    const lead = (yield* connections.leads(owner))
      ? here
      : yield* connections.followed(owner)
    const rows = yield* database.db
      .select({ valueJson: outerLeadObjects.valueJson })
      .from(outerLeadObjects)
      .where(
        and(
          eq(outerLeadObjects.owner, leadOwnerId(owner)),
          like(outerLeadObjects.key, `${LEAD_CONNECTION_KEY_PREFIX}%`),
        ),
      )
      .all()
    const connected = new Set(
      rows.flatMap((row) =>
        Option.match(decodeStatement(row.valueJson), {
          onNone: () => [],
          onSome: (statement) =>
            statement.state === "connected" ? [statement.computer] : [],
        }),
      ),
    )
    return { here, lead, connected }
  })

const managersOf = (input: {
  readonly owner: LeadOwner
  readonly spaceId: string
}) =>
  Effect.gen(function* () {
    const rules = yield* (yield* SpaceRulesStore).current(input.spaceId)
    const { here, lead, connected } = yield* othersOf(input.owner)
    return {
      here,
      live: rankedComputers({
        managers: spaceManagerComputers(rules.rules),
        leadOrder: yield* ownerLeadOrder(input.owner),
        lead,
        connected,
        here,
      }),
    }
  })

export const waitBehindOthers = (owner: LeadOwner) =>
  othersOf(owner).pipe(
    Effect.map(({ here, lead, connected }) => {
      const others = new Set(
        [...connected, ...(lead === null ? [] : [lead])].filter(
          (computer) => computer !== here,
        ),
      ).size
      return { others, waitMs: others * CLAIM_RANK_WAIT_MS }
    }),
  )

export const rankHere = (input: {
  readonly owner: LeadOwner
  readonly spaceId: string
}) =>
  managersOf(input).pipe(
    Effect.map(({ here, live }) => {
      const rank = live.indexOf(here)
      return { rank, first: live[0] ?? here, waitMs: rank * CLAIM_RANK_WAIT_MS }
    }),
  )

export const anotherRanked = (input: {
  readonly owner: LeadOwner
  readonly spaceId: string
}) =>
  managersOf(input).pipe(
    Effect.map(({ here, live }) => live.some((computer) => computer !== here)),
  )
