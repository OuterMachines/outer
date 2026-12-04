import type { FleetSpaceReplicationRule } from "@outer/gate/contracts/fleet-replication-law"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Effect } from "effect"
import { FleetFactAdmissionRegistry } from "#outer/fleet/fact-admission-registry"
import { certifiedAuthorsOfOwners } from "#outer/fleet/former-authors"
import { peerSyncPlan } from "#outer/fleet/peer-sync-plan"
import { unpairedOwnerComputers } from "#outer/fleet/owner-computer-authors"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { TASK_RECORD_GROUP } from "#outer/task/persistence/task-stream"

export const TASK_PULL_ORDER: ReadonlyArray<string> = [
  "task",
  "seat",
  TASK_RECORD_GROUP,
]

export function readableRulesHere(
  admissions: FleetFactAdmissionRegistry["Service"],
  input: {
    readonly replication: ReadonlyArray<FleetSpaceReplicationRule>
    readonly computerId: string
    readonly at: string
  },
) {
  return Effect.filter(
    input.replication.filter(
      (rule) =>
        rule.subject.computer.computerId === input.computerId &&
        rule.actions.includes("read") &&
        rule.expiresAt > input.at,
    ),
    (rule) => admissions.supportsFamily(rule),
  )
}

function pullOrder(family: string) {
  const index = TASK_PULL_ORDER.indexOf(family)
  return index === -1 ? TASK_PULL_ORDER.length : index
}

export function taskPullPlan(input: {
  readonly spaceId: string
  readonly computerId: string
  readonly fromComputerIds?: ReadonlyArray<string>
  readonly askFormerAuthors?: boolean
  readonly families?: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    const policy = yield* (yield* SpaceRepository).loadCurrentLaw(input.spaceId)
    const localRules = yield* readableRulesHere(
      yield* FleetFactAdmissionRegistry,
      {
        replication: policy.replication,
        computerId: input.computerId,
        at,
      },
    )
    const database = yield* SqliteGatewayDatabase
    const formerAuthors =
      input.askFormerAuthors === true && localRules.length > 0
        ? yield* certifiedAuthorsOfOwners(database, localRules).pipe(
            Effect.orElseSucceed((): ReadonlyArray<string> => []),
          )
        : []
    const entries =
      localRules.length === 0
        ? []
        : peerSyncPlan({
            replication: policy.replication,
            localRules,
            computerId: input.computerId,
            at,
            formerAuthors,
            unpairedAuthors: yield* unpairedOwnerComputers({
              replication: policy.replication,
              localRules,
              computerId: input.computerId,
              spaceId: input.spaceId,
            }),
          })
            .filter(
              (entry) =>
                (input.families ?? TASK_PULL_ORDER).includes(
                  entry.localRule.recordFamily,
                ) &&
                (input.fromComputerIds === undefined ||
                  input.fromComputerIds.includes(
                    entry.peerRule.subject.computer.computerId,
                  )),
            )
            .toSorted(
              (left, right) =>
                pullOrder(left.localRule.recordFamily) -
                pullOrder(right.localRule.recordFamily),
            )
    return { policy, entries }
  })
}
