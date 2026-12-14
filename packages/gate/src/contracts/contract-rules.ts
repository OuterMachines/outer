import { Predicate, Schema } from "effect"
import { TreePatchSchema } from "@outer/gate/contracts/app-socket-rpc"
import {
  type ContractRule,
  contractRule,
} from "@outer/gate/contracts/contract-rule"

const TASK_CREATE_NODE_DEPTHS = 31

const taskCreateTakesNoDue = Array.from(
  { length: TASK_CREATE_NODE_DEPTHS },
  (_, depth) =>
    contractRule({
      id: `task-create-takes-no-due-at-depth-${depth}`,
      message: "http:task.create",
      direction: "request",
      pointer: `/trees/*${"/children/*".repeat(depth)}/due`,
      change: { kind: "remove" },
    }),
)

const ATTEMPT_WAITING_REASONS: ReadonlyArray<readonly [string, string]> = [
  ["http:apps.appTask.command", "/task/attempts/*/waiting/reason"],
  ["http:apps.appTask.get", "/data/task/attempts/*/waiting/reason"],
  ["http:apps.spaces.tasks", "/task/*/attempts/*/waiting/reason"],
  ["http:task.attempts", "/attempts/*/waiting/reason"],
  ["http:task.cancel", "/task/attempts/*/waiting/reason"],
  ["http:task.command", "/task/attempts/*/waiting/reason"],
  ["http:task.endWait", "/task/attempts/*/waiting/reason"],
  ["http:task.export", "/bundle/attempts/*/attempt/waiting/reason"],
  ["http:task.fork", "/task/attempts/*/waiting/reason"],
  ["http:task.get", "/task/attempts/*/waiting/reason"],
  ["http:task.list", "/task/*/attempts/*/waiting/reason"],
  ["http:task.listTree", "/task/*/attempts/*/waiting/reason"],
  ["http:task.rewind", "/task/attempts/*/waiting/reason"],
  ["http:task.settle", "/task/attempts/*/waiting/reason"],
  ["http:task.stop", "/task/attempts/*/waiting/reason"],
  ["http:task.turn", "/task/attempts/*/waiting/reason"],
  ["http:users.me.latency.get", "/waits/*/reason"],
  ["runtime:commands.execute", "/task/*/attempts/*/waiting/reason"],
  ["runtime:commands.execute", "/task/attempts/*/waiting/reason"],
  ["runtime:space.view", "/tasks/*/attempt/waiting/reason"],
  ["runtime:turns.submit", "/task/attempts/*/waiting/reason"],
]

const attemptWaitingSummaryReadsAsHost = ATTEMPT_WAITING_REASONS.map(
  ([message, pointer], index) =>
    contractRule({
      id: `attempt-waiting-summary-reads-as-host-${index}`,
      message,
      direction: "response",
      pointer,
      change: {
        kind: "transform",
        upgrade: (value) => value,
        downgrade: (value) => (value === "summary" ? "host" : value),
      },
    }),
)

const inspectionPagesReadAsAuthoredTime = contractRule({
  id: "inspection-feed-order-pages-read-as-authored-time",
  message: "http:task.inspection.history",
  direction: "response",
  pointer: "/consistency",
  change: {
    kind: "transform",
    upgrade: (value) => value,
    downgrade: (value) =>
      value === "feed_order_pages" ? "authored_time_pages" : value,
  },
})

const startupSyncingReadsAsDefaultRoot = contractRule({
  id: "space-startup-syncing-reads-as-default-root",
  message: "event:space.startup",
  direction: "response",
  pointer: "/properties/reason",
  change: {
    kind: "transform",
    upgrade: (value) => value,
    downgrade: (value) => (value === "syncing" ? "default_root" : value),
  },
})

const taskCreateTakesNoOutwardEffects = Array.from(
  { length: TASK_CREATE_NODE_DEPTHS },
  (_, depth) =>
    contractRule({
      id: `task-create-takes-no-outward-effects-at-depth-${depth}`,
      message: "http:task.create",
      direction: "request",
      pointer: `/trees/*${"/children/*".repeat(depth)}/outwardEffects`,
      change: { kind: "remove" },
    }),
)

const taskCreateTakesNoReach = Array.from(
  { length: TASK_CREATE_NODE_DEPTHS },
  (_, depth) =>
    contractRule({
      id: `task-create-takes-no-reach-at-depth-${depth}`,
      message: "http:task.create",
      direction: "request",
      pointer: `/trees/*${"/children/*".repeat(depth)}/reach`,
      change: { kind: "remove" },
    }),
)

const spaceRulesTakeNoEffectsOrReach = [
  contractRule({
    id: "space-make-takes-no-declaration-effects",
    message: "http:apps.spaces.make",
    direction: "request",
    pointer: "/rules/declarations/*/effects",
    change: { kind: "remove" },
  }),
  contractRule({
    id: "space-make-takes-no-declaration-reach",
    message: "http:apps.spaces.make",
    direction: "request",
    pointer: "/rules/declarations/*/reach",
    change: { kind: "remove" },
  }),
  contractRule({
    id: "space-rules-update-takes-no-declaration-effects",
    message: "http:apps.spaces.rules.update",
    direction: "request",
    pointer: "/rules/declarations/*/effects",
    change: { kind: "remove" },
  }),
  contractRule({
    id: "space-rules-update-takes-no-declaration-reach",
    message: "http:apps.spaces.rules.update",
    direction: "request",
    pointer: "/rules/declarations/*/reach",
    change: { kind: "remove" },
  }),
]

const passwordAwsSigV4ReadsAsToken = [
  ["http:apps.passwords.save", "/kind"],
  ["http:gateway.internal.passwords.list", "/places/*/passwords/*/kind"],
  ["http:gateway.internal.passwords.save", "/kind"],
].map(([message, pointer], index) =>
  contractRule({
    id: `password-aws-sigv4-reads-as-token-${index}`,
    message: message!,
    direction: "response",
    pointer: pointer!,
    change: {
      kind: "transform",
      upgrade: (value) => value,
      downgrade: (value) => (value === "aws_sigv4" ? "token" : value),
    },
  }),
)

const passwordExternalReadsAsKeychain = [
  ["http:apps.passwords.save", "/holder"],
  ["http:gateway.internal.passwords.answer", "/holder"],
  ["http:gateway.internal.passwords.list", "/places/*/kind"],
  ["http:gateway.internal.passwords.list", "/places/*/passwords/*/holder"],
  ["http:gateway.internal.passwords.save", "/holder"],
].map(([message, pointer], index) =>
  contractRule({
    id: `password-external-reads-as-keychain-${index}`,
    message: message!,
    direction: "response",
    pointer: pointer!,
    change: {
      kind: "transform",
      upgrade: (value) => value,
      downgrade: (value) => (value === "external" ? "keychain" : value),
    },
  }),
)

const isBoundedPatch = Schema.is(TreePatchSchema)

const reloadUnboundedTaskViewPatch = contractRule({
  id: "task-view-reload-unbounded-patch",
  message: "runtime:task.view.change",
  direction: "response",
  pointer: "/patch",
  change: {
    kind: "transform",
    upgrade: (patch) => (isBoundedPatch(patch) ? patch : undefined),
    downgrade: (patch) => patch,
  },
})

const volumeFilesWithoutDatesReadAsEpoch = contractRule({
  id: "folder-files-without-dates-read-as-epoch",
  message: "http:spaceFolders.files.list",
  direction: "response",
  pointer: "/data/entries/*",
  change: {
    kind: "transform",
    upgrade: (entry) => entry,
    downgrade: (entry) =>
      Predicate.isObject(entry) && !("modifiedAt" in entry)
        ? { ...entry, modifiedAt: "1970-01-01T00:00:00.000Z" }
        : entry,
  },
})

const spaceTakesNoManagerComputers = [
  contractRule({
    id: "space-make-takes-no-manager-computers",
    message: "http:apps.spaces.make",
    direction: "request",
    pointer: "/rules/managerComputers",
    change: { kind: "remove" },
  }),
  contractRule({
    id: "space-rules-update-takes-no-manager-computers",
    message: "http:apps.spaces.rules.update",
    direction: "request",
    pointer: "/rules/managerComputers",
    change: { kind: "remove" },
  }),
  contractRule({
    id: "space-module-mutations-takes-no-manager-computers",
    message: "http:users.me.spaces.moduleMutations.apply",
    direction: "request",
    pointer: "/mutations",
    change: {
      kind: "transform",
      upgrade: (mutations) =>
        Array.isArray(mutations)
          ? mutations.filter(
              (mutation) =>
                !(
                  Predicate.isObject(mutation) &&
                  "type" in mutation &&
                  mutation.type === "runtime.managerComputers.set"
                ),
            )
          : mutations,
      downgrade: (mutations) => mutations,
    },
  }),
  contractRule({
    id: "space-execution-settings-takes-no-manager-computers",
    message: "http:users.me.spaces.executionSettings.configure",
    direction: "request",
    pointer: "/kind",
    change: {
      kind: "transform",
      upgrade: (kind) => kind,
      downgrade: (kind) => kind,
    },
  }),
  contractRule({
    id: "app-space-execution-settings-takes-no-manager-computers",
    message: "http:apps.spaces.executionSettings.update",
    direction: "request",
    pointer: "/kind",
    change: {
      kind: "transform",
      upgrade: (kind) => kind,
      downgrade: (kind) => kind,
    },
  }),
]

export const CONTRACT_RULES: ReadonlyArray<ContractRule> = [
  ...taskCreateTakesNoDue,
  ...attemptWaitingSummaryReadsAsHost,
  inspectionPagesReadAsAuthoredTime,
  startupSyncingReadsAsDefaultRoot,
  ...taskCreateTakesNoOutwardEffects,
  ...taskCreateTakesNoReach,
  ...spaceRulesTakeNoEffectsOrReach,
  ...passwordAwsSigV4ReadsAsToken,
  ...passwordExternalReadsAsKeychain,
  reloadUnboundedTaskViewPatch,
  ...spaceTakesNoManagerComputers,
  volumeFilesWithoutDatesReadAsEpoch,
]
