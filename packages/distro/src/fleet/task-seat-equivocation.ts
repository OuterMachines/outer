import {
  FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
  FleetFactScopeSchema,
  FleetOwnerRefSchema,
  FleetSeatTransitionSchema,
} from "@outer/gate/contracts"
import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import { fleetOwnerRefId } from "@outer/gate/contracts/fleet-fact"
import { isFleetSeatRecoveryTransition } from "@outer/gate/contracts/fleet-seat"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { Data, Effect, Schema } from "effect"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { type ValidatedFleetEquivocation } from "#outer/fleet/fact-equivocation-evidence"

const TaskSeatRecoveryEquivocationQuerySchema = Schema.Struct({
  evidenceId: GatewayContentAddressSchema,
  taskId: Schema.NonEmptyString,
  owner: FleetOwnerRefSchema,
  scope: FleetFactScopeSchema,
})

export class TaskSeatRecoveryEquivocationError extends Data.TaggedError(
  "TaskSeatRecoveryEquivocationError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

const refuse = (message: string) =>
  Effect.fail(new TaskSeatRecoveryEquivocationError({ message }))

export const validateTaskSeatRecoveryEquivocation = (
  row: ValidatedFleetEquivocation,
  input: Schema.Schema.Type<typeof TaskSeatRecoveryEquivocationQuerySchema>,
) =>
  Effect.gen(function* () {
    const claims = row.claims
    const evidenceId = row.evidenceId
    if (
      evidenceId !== input.evidenceId ||
      row.contextIdentityId !== fleetOwnerRefId(input.owner) ||
      row.fromSequence < 2
    )
      return yield* refuse(
        "Recovery equivocation must preserve the exact ordered validated claim bytes and owner identity.",
      )
    const recoveries = yield* Effect.forEach(claims, (envelope) =>
      Effect.gen(function* () {
        const payload = envelope.payload
        if (
          !ownerPrincipalRefsEqual(payload.author.owner, input.owner) ||
          payload.author.principalId !== row.authorPrincipalId ||
          payload.author.computer.computerId !== row.authorComputerId ||
          payload.stream.streamId !== row.streamId ||
          payload.stream.sequence !== row.fromSequence ||
          payload.recordFamily !== "seat" ||
          payload.recordSchemaVersion !==
            FLEET_SEAT_TRANSITION_SCHEMA_VERSION ||
          payload.recordRef !== input.taskId ||
          canonicalJson(payload.scope) !== canonicalJson(input.scope) ||
          payload.payload.kind !== "inline" ||
          payload.stream.previousFact === null
        )
          return yield* refuse(
            "Both validated recovery claims must name the exact Task, scope, owner, author and fork position.",
          )
        const transition = yield* Schema.decodeUnknownEffect(
          FleetSeatTransitionSchema,
          { onExcessProperty: "error" },
        )(payload.payload.value)
        if (
          !isFleetSeatRecoveryTransition(transition) ||
          transition.object.family !== "task" ||
          transition.object.objectId !== input.taskId ||
          canonicalJson(transition.object.scope) !==
            canonicalJson(input.scope) ||
          !ownerPrincipalRefsEqual(transition.authority.owner, input.owner)
        )
          return yield* refuse(
            "Only exact privileged Task recovery claims can enter recovery adjudication.",
          )
        return {
          envelope,
          transition,
          previousFact: payload.stream.previousFact,
        }
      }),
    )
    const left = recoveries[0]
    const right = recoveries[1]
    if (
      !left ||
      !right ||
      canonicalJson(left.previousFact) !== canonicalJson(right.previousFact) ||
      left.transition.expectedRecoveryGeneration !==
        right.transition.expectedRecoveryGeneration ||
      left.transition.expectedEpoch !== right.transition.expectedEpoch ||
      left.transition.expectedSeatTransitionId !==
        right.transition.expectedSeatTransitionId ||
      canonicalJson(left.transition.authority) !==
        canonicalJson(right.transition.authority) ||
      left.transition.lawFrontierDigest !==
        right.transition.lawFrontierDigest ||
      left.transition.entitlementFrontierDigest !==
        right.transition.entitlementFrontierDigest ||
      left.transition.controlFrontierDigest !==
        right.transition.controlFrontierDigest ||
      canonicalJson(left.transition) === canonicalJson(right.transition)
    )
      return yield* refuse(
        "Recovery adjudication requires distinct assertions over one exact prior seat and declared authority.",
      )
    return {
      evidenceId,
      detectedAt: row.detectedAt,
      streamId: row.streamId,
      fromSequence: row.fromSequence,
      previousFact: left.previousFact,
      claims: [left, right] as const,
    }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof TaskSeatRecoveryEquivocationError
        ? cause
        : new TaskSeatRecoveryEquivocationError({
            message:
              "The original validated recovery equivocation could not be read.",
            cause,
          }),
    ),
  )
