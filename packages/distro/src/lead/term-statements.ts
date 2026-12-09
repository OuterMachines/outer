import {
  LEAD_CONNECTION_KEY_PREFIX,
  LeadConnectionStatementSchema,
  leadConnectionKey,
  type LeadConnectionStatement,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import { Clock, Effect, Option, Schema } from "effect"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { LeadClients } from "#outer/lead/lead-client"
import { writeStatement } from "#outer/lead/connection-statements"
import { LeadConnections } from "#outer/lead/lead-connections"

const decodeStatement = Schema.decodeUnknownOption(
  LeadConnectionStatementSchema,
)

export const restateConnectionsForTerm = (input: {
  readonly owner: LeadOwner
  readonly previous: string | null
  readonly heardAt: number
  readonly answered: ReadonlyArray<string>
  readonly cannotLead: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const clients = yield* LeadClients
    const connections = yield* LeadConnections
    const self = yield* clients.computer
    const read = yield* clients
      .of(input.owner)
      .read({ prefix: LEAD_CONNECTION_KEY_PREFIX })
    if (read.outcome !== "read") return
    const present = new Set(
      (yield* connections.present(input.owner)).map((one) => one.computer),
    )
    const startedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const stated = new Map<string, LeadConnectionStatement>()
    const versions = new Map<string, string | null>()
    for (const object of read.objects) {
      const statement = decodeStatement(object.value)
      if (Option.isSome(statement)) {
        stated.set(statement.value.computer, statement.value)
        versions.set(statement.value.computer, object.version)
      }
    }
    const availability = yield* Effect.serviceOption(ComputerAvailability)
    const unable = new Set(input.cannotLead)
    const reaching = new Set(
      [
        ...input.answered,
        ...(Option.isSome(availability)
          ? yield* availability.value.reachable([...stated.keys()])
          : []),
      ].filter((computer) => !unable.has(computer)),
    )
    if (unable.size > 0)
      yield* Effect.logInfo(
        "A new lead counts as away the computers that answered that their store takes no write.",
        { code: "connection_cannot_lead", computers: [...unable] },
      )
    const ending = new Map<string, string>()
    for (const [computer, statement] of stated)
      if (
        statement.state === "connected" &&
        computer !== self &&
        !present.has(computer)
      )
        ending.set(computer, startedAt)
    const previousStated =
      input.previous === null ? undefined : stated.get(input.previous)
    if (
      input.previous !== null &&
      input.previous !== self &&
      !present.has(input.previous) &&
      (previousStated?.state !== "ended" ||
        Date.parse(previousStated.at) < input.heardAt)
    )
      ending.set(input.previous, new Date(input.heardAt).toISOString())
    const kept = [...ending.keys()].filter((computer) => reaching.has(computer))
    for (const computer of kept) ending.delete(computer)
    if (kept.length > 0)
      yield* Effect.logInfo(
        "A new lead did not state ended the computers it reached itself; each is stated ended once it goes away while not connected here.",
        { code: "connection_kept_reached", computers: kept },
      )
    for (const [computer, at] of ending) {
      const outcome = yield* writeStatement({
        owner: input.owner,
        statement: { computer, state: "ended", at },
        judged: versions.get(computer) ?? null,
      })
      yield* Effect.logInfo(
        "A new lead stated a computer's connection to the lead before it as ended.",
        {
          code: "connection_restated",
          key: leadConnectionKey(computer),
          computer,
          at,
          outcome,
        },
      )
    }
  })
