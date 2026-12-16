import { personRef } from "@outer/gate/contracts/context-identity"
import {
  leadConnectionKey,
  LeadConnectionStatementSchema,
  leadOwnerId,
} from "@outer/gate/contracts/lead"
import { leadComputerStatusKey } from "@outer/gate/contracts/lead-computer-status"
import {
  leadComputerServicesKey,
  LeadComputerServicesValueSchema,
  TOOL_JOB_SERVICE,
  GATEWAY_HANDLE_SERVICE,
  type ComputerServiceName,
} from "@outer/gate/contracts/lead-computer-services"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray } from "drizzle-orm"
import { Effect, Layer, Option, Schema } from "effect"
import {
  PlacesChannelFailure,
  PlacesChannels,
} from "#outer/execution-host/places-channel"
import type { ComputerServiceCallName } from "#outer/fleet/computer-services-host"
import {
  type ComputerServiceAsk,
  ComputerServiceCalls,
  ComputerServiceUnavailable,
} from "#outer/fleet/computer-services"
import { LeadConnections } from "#outer/lead/lead-connections"
import { outerLeadObjects } from "#outer/lead/lead-schema"

const decodeServices = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadComputerServicesValueSchema),
)
const decodeOffers = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ offers: Schema.Array(Schema.String) })),
)
const decodeStatement = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadConnectionStatementSchema),
)

const needsAdvertisement = (service: ComputerServiceName) =>
  service === TOOL_JOB_SERVICE || service === GATEWAY_HANDLE_SERVICE

const olderSentence = (input: {
  readonly computerName: string
  readonly cannot: string
}) =>
  `Update Outer on ${input.computerName}: it cannot ${input.cannot} for your other computers yet.`

export const computerServiceCallsLayer = Layer.effect(
  ComputerServiceCalls,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const channels = yield* PlacesChannels
    const connections = yield* Effect.serviceOption(LeadConnections)

    const leadSays = (input: {
      readonly personId: string
      readonly computerId: string
      readonly service: ComputerServiceName
    }) =>
      Effect.gen(function* () {
        const servicesKey = leadComputerServicesKey(input.computerId)
        const statusKey = leadComputerStatusKey(input.computerId)
        const connectionKey = leadConnectionKey(input.computerId)
        const rows = yield* database.db
          .select({
            key: outerLeadObjects.key,
            valueJson: outerLeadObjects.valueJson,
          })
          .from(outerLeadObjects)
          .where(
            and(
              eq(
                outerLeadObjects.owner,
                leadOwnerId(personRef(input.personId)),
              ),
              inArray(outerLeadObjects.key, [
                servicesKey,
                statusKey,
                connectionKey,
              ]),
            ),
          )
          .all()
        const valueOf = (key: string) =>
          Option.fromUndefinedOr(rows.find((row) => row.key === key))
        const ended = Option.match(
          Option.flatMap(valueOf(connectionKey), (row) =>
            decodeStatement(row.valueJson),
          ),
          {
            onNone: () => false,
            onSome: (statement) => statement.state === "ended",
          },
        )
        const services = Option.flatMap(valueOf(servicesKey), (row) =>
          decodeServices(row.valueJson),
        )
        if (Option.isSome(services))
          return {
            offered: services.value.services.includes(input.service),
            ended,
          }
        if (needsAdvertisement(input.service)) return { offered: false, ended }
        const offers = Option.flatMap(valueOf(statusKey), (row) =>
          decodeOffers(row.valueJson),
        )
        return {
          offered:
            Option.isNone(offers) || offers.value.offers.includes("services"),
          ended,
        }
      }).pipe(
        Effect.orElseSucceed(() => ({
          offered: !needsAdvertisement(input.service),
          ended: false,
        })),
      )

    const statementCounts = (input: {
      readonly personId: string
      readonly computerId: string
    }) =>
      Effect.gen(function* () {
        if (Option.isNone(connections)) return false
        const standing = yield* connections.value.standingOf(
          personRef(input.personId),
        )
        return (
          (standing.state === "leading" || standing.state === "following") &&
          standing.lead !== input.computerId
        )
      })

    const unavailable = <N extends ComputerServiceCallName>(
      input: ComputerServiceAsk<N>,
      failure: PlacesChannelFailure,
    ) =>
      Effect.gen(function* () {
        const name = input.computerName
        if (failure.callUnknown === true)
          return new ComputerServiceUnavailable({
            message: olderSentence(input),
            reached: "no",
            older: true,
          })
        if (failure.away === true)
          return new ComputerServiceUnavailable({
            message: `${input.what} needs ${name}, which is asleep or off. Try again when ${name} is on.`,
            reached: "no",
          })
        if (failure.reached === "no") {
          const standing = Option.isSome(connections)
            ? (yield* connections.value.standingOf(personRef(input.personId)))
                .state
            : "leading"
          const ownLeadAway = standing !== "leading" && standing !== "following"
          return new ComputerServiceUnavailable({
            message: ownLeadAway
              ? `${input.what} needs ${name}, and this computer cannot reach your lead now. Try again when this computer is connected.`
              : `${input.what} needs ${name}, which is not connected to your lead now. Try again when ${name} is on and connected.`,
            reached: "no",
            reconnecting: true,
          })
        }
        return new ComputerServiceUnavailable({
          message: input.changes
            ? `${name} did not answer in time, so whether it was done there is not known. Look again in a moment.`
            : `${name} did not answer in time. Try again in a moment.`,
          reached: "unknown",
        })
      })

    return ComputerServiceCalls.of({
      offers: (input) => Effect.map(leadSays(input), (said) => said.offered),
      ask: (input) =>
        Effect.gen(function* () {
          const said = yield* leadSays(input)
          if (!said.offered)
            return yield* new ComputerServiceUnavailable({
              message: olderSentence(input),
              reached: "no",
              older: true,
            })
          if (
            said.ended &&
            !channels.direct({
              ...input,
              offer: "services",
              lane: input.lane ?? "calls",
            }) &&
            (yield* statementCounts(input))
          ) {
            const message = `${input.computerId} is not connected to the lead`
            const failure = (yield* channels.away(input.computerId))
              ? new PlacesChannelFailure({ message, reached: "no", away: true })
              : new PlacesChannelFailure({ message, reached: "no" })
            return yield* Effect.flatMap(
              unavailable(input, failure),
              Effect.fail,
            )
          }
          return yield* channels
            .ask({
              personId: input.personId,
              computerId: input.computerId,
              offer: "services",
              lane: input.lane ?? "calls",
              name: input.name,
              value: input.value,
              within: input.within,
              label: input.service,
            })
            .pipe(
              Effect.catchTag("PlacesChannelFailure", (failure) =>
                Effect.flatMap(unavailable(input, failure), Effect.fail),
              ),
            )
        }),
    })
  }),
)
