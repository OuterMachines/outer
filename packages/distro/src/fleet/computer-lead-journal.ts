import {
  ComputerLeadOrderSchema,
  ComputerLeadTermReasonSchema,
} from "@outer/gate/contracts/computer-lead"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import { Effect, Schema } from "effect"
import { journalRefusal } from "#outer/journal/entry"
import { publishRecordsChanges } from "#outer/journal/records-admitted"
import { defineJournalKind } from "#outer/journal/registry"
import { COMPUTERS_SUBJECT } from "#outer/computers/computer-journal"

export const ComputerLeadOrderValueSchema = Schema.Struct({
  order: ComputerLeadOrderSchema,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
})
export type ComputerLeadOrderValue = Schema.Schema.Type<
  typeof ComputerLeadOrderValueSchema
>

export const ComputerLeadTermValueSchema = Schema.Struct({
  term: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  lead: ComputerIdSchema,
  after: Schema.NullOr(Schema.NonEmptyString),
  orderRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  reason: ComputerLeadTermReasonSchema,
  away: Schema.NullOr(ComputerIdSchema),
})
export type ComputerLeadTermValue = Schema.Schema.Type<
  typeof ComputerLeadTermValueSchema
>

export const computerLeadOrderKind = defineJournalKind({
  kind: "fleet.computer.lead-order",
  version: 1,
  group: "configuration",
  scope: "context",
  disclosure: "private",
  consumer:
    "Every computer of the person ranks the person's computers from the newest order the person chose on the Computers page, so each of them names the same lead and the same computer to take over from it.",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's computers ranks them the same way from this entry alone, even while the computer where the person set the order is asleep.",
  },
  schema: ComputerLeadOrderValueSchema,
  subject: () => Effect.succeed(COMPUTERS_SUBJECT),
  validate: ({ entry, value }) =>
    entry.scope.kind === "context" &&
    entry.author.kind === "person" &&
    new Set(value.order).size === value.order.length
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "domain_refused",
            "The person sets the order of their own computers on their own stream, naming each computer once.",
          ),
        ),
  summary: ({ value }) =>
    `Chose ${value.order[0]} to lead, then ${value.order.length - 1} more in turn.`,
  fold: ({ database }) =>
    publishRecordsChanges(database, [{ scope: "computers" }]),
  resetFold: () => Effect.void,
})

export const computerLeadTermKind = defineJournalKind({
  kind: "fleet.computer.lead-term",
  version: 1,
  group: "configuration",
  scope: "context",
  disclosure: "private",
  consumer:
    "Every computer of the person follows the computer this entry names as their lead, until a later term replaces it; when two terms replace the same one, the one whose lead the person's order ranks higher stands.",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's computers follows the same lead from these entries alone, even while the computer that took the lead is asleep.",
  },
  schema: ComputerLeadTermValueSchema,
  subject: () => Effect.succeed(COMPUTERS_SUBJECT),
  validate: ({ entry, value }) =>
    entry.scope.kind === "context" &&
    entry.author.kind === "runtime" &&
    entry.writtenBy.computer.computerId === value.lead &&
    entry.content.length === 0
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "domain_refused",
            "Only the computer taking the lead states its term, on its person's own stream.",
          ),
        ),
  summary: ({ value }) =>
    value.away === null
      ? `${value.lead} leads from term ${value.term} (${value.reason}).`
      : `${value.lead} leads from term ${value.term} while ${value.away} is ${value.reason === "removed" ? "removed" : "away"}.`,
  fold: ({ database }) =>
    publishRecordsChanges(database, [{ scope: "computers" }]),
  resetFold: () => Effect.void,
})

export const computerLeadKinds = [
  computerLeadOrderKind,
  computerLeadTermKind,
] as const
