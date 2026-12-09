import type { ContextIdentityOwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, isNull } from "drizzle-orm"
import { Effect, Option } from "effect"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import {
  toInteractionRecord,
  type RuntimeInteractionRecord,
} from "#outer/runtime/interaction-repository"
import {
  authorizeInteractionAddressee,
  authorizeInteractionAnswerer,
} from "#outer/runtime/person-addressed-interaction-authority"

type InteractionRead = {
  readonly viewer: ContextIdentityOwnerPrincipalRef
  readonly requestId: string
}

function readInteractionAs<A, E, R>(
  input: InteractionRead,
  authorize: (check: {
    readonly addressing: RuntimeInteractionRecord["addressing"]
    readonly payload: RuntimeInteractionRecord["payload"]
    readonly taskId: string
    readonly viewer: ContextIdentityOwnerPrincipalRef
  }) => Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const row = yield* db
      .select()
      .from(outerRequestTaskProjection)
      .where(eq(outerRequestTaskProjection.interactionId, input.requestId))
      .get()
    if (!row) return null
    const interaction = toInteractionRecord(row)
    yield* authorize({
      addressing: interaction.addressing,
      payload: interaction.payload,
      taskId: interaction.taskId,
      viewer: input.viewer,
    })
    return interaction
  })
}

export function readAddressedInteraction(input: InteractionRead) {
  return readInteractionAs(input, authorizeInteractionAddressee)
}

export function readInteractionToAnswer(input: InteractionRead) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const row = yield* db
      .select()
      .from(outerRequestTaskProjection)
      .where(eq(outerRequestTaskProjection.interactionId, input.requestId))
      .get()
    if (!row) return null
    const interaction = toInteractionRecord(row)
    const answerer = yield* authorizeInteractionAnswerer({
      addressing: interaction.addressing,
      payload: interaction.payload,
      taskId: interaction.taskId,
      viewer: input.viewer,
    })
    return {
      interaction,
      view: { taskId: row.taskId, spaceId: row.spaceId },
      askingSpaceId: answerer.spaceId,
    }
  })
}

export function listAddressedInteractions(input: {
  readonly viewer: ContextIdentityOwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const rows = yield* db
      .select()
      .from(outerRequestTaskProjection)
      .where(
        and(
          eq(outerRequestTaskProjection.status, "pending"),
          isNull(outerRequestTaskProjection.heldByTaskId),
        ),
      )
      .orderBy(
        asc(outerRequestTaskProjection.createdAt),
        asc(outerRequestTaskProjection.interactionId),
      )
      .all()
    const visible = yield* Effect.forEach(rows, (row) =>
      Effect.gen(function* () {
        const interaction = toInteractionRecord(row)
        const authorized = yield* authorizeInteractionAddressee({
          addressing: interaction.addressing,
          payload: interaction.payload,
          taskId: interaction.taskId,
          viewer: input.viewer,
        }).pipe(Effect.option)
        return Option.isSome(authorized)
          ? Option.some(interaction)
          : Option.none()
      }),
    )
    return visible.flatMap((interaction) =>
      Option.isSome(interaction) ? [interaction.value] : [],
    )
  })
}
