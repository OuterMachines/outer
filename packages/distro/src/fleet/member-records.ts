import type { ContextIdentityRef } from "@outer/gate"
import type { ContextMemberRecord } from "@outer/gate/contracts/context-identity"
import { Effect } from "effect"
import {
  COMPUTERS_SUBJECT,
  memberRecordedKind,
} from "#outer/computers/computer-journal"
import { Journal } from "#outer/journal/journal"

export const memberRecordedEntry = (
  record: ContextMemberRecord,
  name: string,
) =>
  memberRecordedKind.encode({ members: [record], name }).pipe(
    Effect.map((value) => ({
      kind: memberRecordedKind,
      value,
      changes: [],
      causes: [],
      content: [],
    })),
  )

export const recordMember = (input: {
  readonly owner: ContextIdentityRef
  readonly record: ContextMemberRecord
  readonly name: string
}) =>
  Effect.gen(function* () {
    const entry = yield* memberRecordedEntry(input.record, input.name)
    yield* (yield* Journal).commit({
      owner: input.owner,
      kind: memberRecordedKind.kind,
      subject: COMPUTERS_SUBJECT,
      idempotencyKey: `member-recorded:${input.record.signature}`,
      input: entry.value,
      author: { kind: "person", personId: input.owner.contextIdentityId },
      decide: Effect.succeed([entry]),
    })
  })
