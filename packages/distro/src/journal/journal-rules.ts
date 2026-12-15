import { Option, Schema, Struct } from "effect"
import {
  GatewayRecordSchema,
  type GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import {
  type ContractRule,
  contractRule,
} from "@outer/gate/contracts/contract-rule"

const TaskChangesJson = Schema.fromJsonString(GatewayRecordSchema)
const decodeTaskChanges = Schema.decodeUnknownOption(TaskChangesJson)
const encodeTaskChanges = Schema.encodeSync(TaskChangesJson)
const decodeExternal = Schema.decodeUnknownOption(
  Schema.Struct({ kind: Schema.String }),
)

const changesWithoutEventTask = (
  value: GatewayUnknownValue,
): GatewayUnknownValue =>
  Option.match(decodeTaskChanges(value), {
    onNone: () => value,
    onSome: (changed) =>
      Option.exists(
        decodeExternal(changed["external"]),
        (external) => external.kind === "event",
      )
        ? encodeTaskChanges(Struct.omit(changed, ["external"]))
        : value,
  })

const changesWithoutOutwardEffects = (
  value: GatewayUnknownValue,
): GatewayUnknownValue =>
  Option.match(decodeTaskChanges(value), {
    onNone: () => value,
    onSome: (changed) =>
      "outwardEffects" in changed || "reach" in changed
        ? encodeTaskChanges(Struct.omit(changed, ["outwardEffects", "reach"]))
        : value,
  })

const removedWithoutOutwardEffects = (
  value: GatewayUnknownValue,
): GatewayUnknownValue =>
  Array.isArray(value)
    ? value.filter((field) => field !== "outwardEffects" && field !== "reach")
    : value

const decodeBudgets = Schema.decodeUnknownOption(GatewayRecordSchema)

const changesWithoutUsdBudget = (
  value: GatewayUnknownValue,
): GatewayUnknownValue =>
  Option.match(decodeTaskChanges(value), {
    onNone: () => value,
    onSome: (changed) =>
      Option.match(decodeBudgets(changed["budgets"]), {
        onNone: () => value,
        onSome: (budgets) =>
          "usd" in budgets
            ? encodeTaskChanges({
                ...changed,
                budgets: Struct.omit(budgets, ["usd"]),
              })
            : value,
      }),
  })

const unchanged = (value: GatewayUnknownValue): GatewayUnknownValue => value

export const JOURNAL_RULES: ReadonlyArray<ContractRule> = [
  contractRule({
    id: "task-updated-v3-triggers-on-any-task-and-no-event-tasks",
    message: "journal:task.updated.v3",
    direction: "request",
    pointer: "/changed",
    change: {
      kind: "transform",
      upgrade: changesWithoutEventTask,
      downgrade: unchanged,
    },
  }),
  contractRule({
    id: "task-webhook-configured-v2-trigger-may-expire-or-name-an-mcp-event",
    message: "journal:task.webhook.configured.v2",
    direction: "request",
    pointer: "/trigger",
    change: { kind: "transform", upgrade: unchanged, downgrade: unchanged },
  }),
  contractRule({
    id: "task-updated-v4-a-task-settled-trigger-may-name-the-states-it-hears",
    message: "journal:task.updated.v4",
    direction: "request",
    pointer: "/changed",
    change: { kind: "transform", upgrade: unchanged, downgrade: unchanged },
  }),
  contractRule({
    id: "task-webhook-configured-v3-a-task-settled-trigger-may-name-the-states-it-hears",
    message: "journal:task.webhook.configured.v3",
    direction: "request",
    pointer: "/trigger",
    change: { kind: "transform", upgrade: unchanged, downgrade: unchanged },
  }),
  contractRule({
    id: "task-triggered-v2-may-carry-the-trigger-it-closed",
    message: "journal:task.triggered.v2",
    direction: "request",
    pointer: "/closed",
    change: { kind: "transform", upgrade: unchanged, downgrade: unchanged },
  }),
  contractRule({
    id: "task-updated-v5-drops-outward-effects-and-reach-from-changed",
    message: "journal:task.updated.v5",
    direction: "request",
    pointer: "/changed",
    change: {
      kind: "transform",
      upgrade: changesWithoutOutwardEffects,
      downgrade: unchanged,
    },
  }),
  contractRule({
    id: "task-updated-v5-drops-outward-effects-and-reach-from-removed",
    message: "journal:task.updated.v5",
    direction: "request",
    pointer: "/removed",
    change: {
      kind: "transform",
      upgrade: removedWithoutOutwardEffects,
      downgrade: unchanged,
    },
  }),
  contractRule({
    id: "task-updated-v6-budgets-take-a-usd-limit",
    message: "journal:task.updated.v6",
    direction: "request",
    pointer: "/changed",
    change: {
      kind: "transform",
      upgrade: unchanged,
      downgrade: changesWithoutUsdBudget,
    },
  }),
]
