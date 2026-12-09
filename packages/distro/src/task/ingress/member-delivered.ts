import {
  MEMBER_DELIVERED_COMMAND,
  MemberDeliveredPayloadSchema,
  type MemberDelivered,
  MEMBER_DELIVERED_SCHEMA_VERSION,
} from "@outer/gate/contracts/journal-command-kinds"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Schema } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import {
  deliverPersonCommands,
  queuePersonCommand,
} from "#outer/journal/person-command"
import {
  MemberTurnError,
  memberTurnHolder,
} from "#outer/task/ingress/member-turn"

export function memberDeliveredCommandId(input: {
  readonly person: ContextIdentityRef
  readonly spaceId: string
  readonly taskId: string
  readonly toolCallId: string
}) {
  return durableIdentityDigest("outer.member-delivered.v1", [
    canonicalJson({
      person: input.person,
      spaceId: input.spaceId,
      taskId: input.taskId,
      toolCallId: input.toolCallId,
    }),
  ]).pipe(Effect.map((digest) => `member-delivered:sha256:${digest}`))
}

export function queueMemberDelivered(input: {
  readonly person: ContextIdentityRef
  readonly delivered: MemberDelivered
}) {
  return Effect.gen(function* () {
    const commandId = yield* memberDeliveredCommandId({
      person: input.person,
      spaceId: input.delivered.spaceId,
      taskId: input.delivered.taskId,
      toolCallId: input.delivered.toolCallId,
    })
    const payload = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.JsonObject),
    )(
      JSON.stringify(
        yield* Schema.encodeEffect(MemberDeliveredPayloadSchema)({
          schemaVersion: MEMBER_DELIVERED_SCHEMA_VERSION,
          commandId,
          person: input.person,
          ...input.delivered,
        }),
      ),
    )
    yield* queuePersonCommand({
      person: input.person,
      kind: MEMBER_DELIVERED_COMMAND,
      commandId,
      target: input.delivered.spaceId,
      payload,
    })
    return commandId
  })
}

export function deliverMemberDelivered(commandId?: string) {
  return deliverPersonCommands({
    kind: MEMBER_DELIVERED_COMMAND,
    ...(commandId === undefined ? {} : { commandId }),
    address: (command) =>
      Effect.gen(function* () {
        const payload = yield* Schema.decodeUnknownEffect(
          MemberDeliveredPayloadSchema,
        )(command.payload, { onExcessProperty: "error" })
        if (
          payload.commandId !== command.commandId ||
          payload.spaceId !== command.target
        )
          return yield* new MemberTurnError({
            code: "unavailable",
            message:
              "The queued delivery record changed its committed address.",
          })
        return {
          person: payload.person,
          spaceId: payload.spaceId,
          holder: yield* memberTurnHolder({
            spaceId: payload.spaceId,
            addressedTaskId: payload.taskId,
          }),
        }
      }),
  })
}
