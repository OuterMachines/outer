import { FleetFactJsonValueSchema } from "@outer/gate/contracts/fleet-fact"
import { ResourceMeterDebit } from "@outer/services/resource-accounting"
import { Effect, Schema } from "effect"
import { Journal } from "#outer/journal/journal-service"
import { redactBoundaryRecord } from "#outer/redaction/shared"
import { SpaceRepository } from "#outer/spaces/space-repository"
import {
  USAGE_DEBIT_RECORDED,
  usageDebitRecordedKind,
} from "#outer/task/resources/usage-debit"

export function commitUsageDebitEntry(
  debit: Schema.Schema.Type<typeof ResourceMeterDebit>,
  spaceId: string,
) {
  return Effect.gen(function* () {
    const owner = yield* (yield* SpaceRepository).loadSpaceOwner(spaceId)
    const redacted = yield* redactBoundaryRecord({
      value: yield* Schema.decodeEffect(
        Schema.fromJsonString(FleetFactJsonValueSchema),
      )(JSON.stringify(yield* Schema.encodeEffect(ResourceMeterDebit)(debit))),
    })
    const value = yield* usageDebitRecordedKind.encode({
      debit: yield* Schema.decodeUnknownEffect(FleetFactJsonValueSchema)(
        redacted.value,
      ),
    })
    yield* (yield* Journal).commit({
      owner,
      spaceId,
      kind: USAGE_DEBIT_RECORDED,
      subject: debit.debitId,
      idempotencyKey: `usage-debit:${debit.debitId}`,
      input: value,
      author: { kind: "runtime", personId: debit.subject.personId },
      decide: Effect.succeed([
        {
          kind: usageDebitRecordedKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
  })
}
