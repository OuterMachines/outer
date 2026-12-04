import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  flattenTaskCreateTrees,
  type TaskCreateNode,
  taskCreateHasCycle,
  taskCreateWithRefusal,
} from "@outer/gate/contracts/task-graph"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import { Clock, Effect, Option } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { SpaceRulesSeatResolver } from "#outer/spaces/space-law"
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

export function resolveDelegationRoute(spaceId: string) {
  return Effect.gen(function* () {
    const spaceRepository = yield* SpaceRepository
    const local = yield* (yield* LocalComputerIdentity).current()
    const law = yield* spaceRepository.loadCurrentLaw(spaceId).pipe(
      Effect.map(Option.some),
      Effect.catchIf(
        (error) => error.code === "not_found",
        () => Effect.succeed(Option.none()),
      ),
    )
    if (Option.isNone(law) || law.value.replication.length === 0)
      return { kind: "local" } satisfies DelegationRoute
    const seat = yield* (yield* SpaceRulesSeatResolver)
      .resolve({
        spaceId,
        at: new Date(yield* Clock.currentTimeMillis).toISOString(),
      })
      .pipe(
        Effect.map(Option.some),
        Effect.catchIf(
          (error) => error.code === "seat_absent",
          () => Effect.succeed(Option.none()),
        ),
      )
    if (
      Option.isNone(seat) ||
      seat.value.seat.holderComputer.computerId === local.computerId
    )
      return { kind: "local" } satisfies DelegationRoute
    return {
      kind: "remote",
      computer: { computerId: seat.value.seat.holderComputer.computerId },
      owner: yield* spaceRepository.loadSpaceOwner(spaceId),
    } satisfies DelegationRoute
  })
}
