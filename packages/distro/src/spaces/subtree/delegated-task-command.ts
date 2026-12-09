import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  flattenTaskCreateTrees,
  type TaskCreateNode,
  taskCreateHasCycle,
  taskCreateWithRefusal,
} from "@outer/gate/contracts/task-graph"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import { Data, Effect, Option } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { LeadMembers } from "#outer/lead/lead-members"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { SpaceRepository } from "#outer/spaces/space-repository"

export function delegatedRootId(commandId: string) {
  return durableIdentityDigest("outer.delegated-task.v1", [commandId]).pipe(
    Effect.map((digest) => `task:delegated:${digest}`),
  )
}

export function delegatedTreeKeys(
  trees: ReadonlyArray<TaskCreateNode> | undefined,
): ReadonlyArray<string | undefined> {
  return trees === undefined || trees.length === 0
    ? [undefined]
    : trees.map((tree, index) => (index === 0 ? undefined : tree.key))
}

function delegatedTreeRootId(input: {
  readonly commandId: string
  readonly treeKey?: string | undefined
}) {
  return delegatedRootId(
    input.treeKey === undefined
      ? input.commandId
      : `${input.commandId}:${input.treeKey}`,
  )
}

export function delegatedRootIds(input: {
  readonly commandId: string
  readonly trees: ReadonlyArray<TaskCreateNode> | undefined
}) {
  return Effect.forEach(delegatedTreeKeys(input.trees), (treeKey) =>
    delegatedTreeRootId({ commandId: input.commandId, treeKey }),
  )
}

type DelegatedForestIssue = {
  readonly code: "cycle" | "with_removed"
  readonly message: string
}

export function delegatedForestIssue(
  trees: ReadonlyArray<TaskCreateNode>,
): DelegatedForestIssue | undefined {
  for (const { node } of flattenTaskCreateTrees(trees)) {
    const withRefusal = taskCreateWithRefusal(node)
    if (withRefusal !== undefined)
      return {
        code: "with_removed",
        message: withRefusal,
      }
  }
  if (taskCreateHasCycle(trees))
    return {
      code: "cycle",
      message:
        "The create call's dependencies form a cycle across its trees, so nothing was created.",
    }
  return undefined
}

export function delegatedJoinsAfterAdmission(
  trees: ReadonlyArray<TaskCreateNode>,
) {
  const treeOf = new Map<string, number>()
  trees.forEach((tree, index) => {
    for (const { node } of flattenTaskCreateTrees([tree]))
      treeOf.set(node.key, index)
  })
  const rootKeys = new Set(trees.map((tree) => tree.key))
  return flattenTaskCreateTrees(trees).flatMap(({ node, parentKey }) => {
    const dependsOn = (node.dependsOn ?? []).flatMap((dependency) =>
      "key" in dependency &&
      (parentKey === null ||
        rootKeys.has(dependency.key) ||
        treeOf.get(dependency.key) !== treeOf.get(node.key))
        ? [
            {
              key: dependency.key,
            },
          ]
        : [],
    )
    return dependsOn.length === 0 ? [] : [{ key: node.key, dependsOn }]
  })
}

export type DelegationRoute =
  | { readonly kind: "local" }
  | {
      readonly kind: "remote"
      readonly computer: ComputerIdentityRef
      readonly owner: OwnerPrincipalRef
    }

export class DelegationHeldElsewhere extends Data.TaggedError(
  "DelegationHeldElsewhere",
)<{
  readonly message: string
}> {}

export function resolveDelegationRoute(spaceId: string) {
  return Effect.gen(function* () {
    const owner = yield* (yield* SpaceRepository).loadSpaceOwner(spaceId)
    const members = yield* Effect.serviceOption(LeadMembers)
    const here = Effect.succeed<DelegationRoute>({ kind: "local" })
    if (Option.isNone(members)) return yield* here
    const local = yield* (yield* LocalComputerIdentity).current()
    if (
      Option.isSome(
        yield* members.value.keyOf({ computer: local.computerId, owner }),
      )
    )
      return yield* here
    return yield* new DelegationHeldElsewhere({
      message: `Space ${spaceId} is held by another computer, which this computer reaches only once the connection to its lead comes.`,
    })
  })
}
