import type { PlaceDeclaration } from "@outer/gate/contracts/place"
import type { ContextIdentityOwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { placeRunsNothing } from "@outer/gate/contracts/space-places"
import type { TaskRecord } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Effect, Option } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { OuterInteractionRepository } from "#outer/runtime/interaction-repository"
import { type DeclaredRoot, declaredRootOf } from "#outer/spaces/default-root"
import { spaceStanders } from "#outer/spaces/space-standing"
import { readRulesSpace } from "#outer/spaces/space-rules-read"
import { answerApproves } from "#outer/task/authority/request-approval"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"

const MACHINE_APPROVAL_REQUESTER = "declared-task-machine"

type MachineTarget = {
  readonly placeId: string
  readonly owner: ContextIdentityOwnerPrincipalRef
  readonly declaration: Pick<PlaceDeclaration, "cannot">
}

export function spaceAuthoredRoot(
  task: Pick<
    TaskRecord,
    "taskId" | "rootRef" | "outwardEffects" | "declaration"
  >,
) {
  return Effect.gen(function* () {
    if (task.declaration === undefined && task.outwardEffects === undefined)
      return Option.none<DeclaredRoot>()
    return yield* declaredRootOf(task.rootRef.taskId)
  })
}

function machineApprovalRequestId(input: {
  readonly root: Pick<
    DeclaredRoot,
    "spaceId" | "declaration" | "outwardEffects"
  >
  readonly target: MachineTarget
}) {
  return sha256Hex([
    "outer.declared-task-machine-approval.v1\0",
    canonicalJson({
      spaceId: input.root.spaceId,
      plugin: input.root.declaration.plugin ?? null,
      key: input.root.declaration.key,
      member: input.root.declaration.member ?? null,
      placeId: input.target.placeId,
      owner: input.target.owner.contextIdentityId,
      effects: input.root.outwardEffects ?? [],
    }),
  ]).pipe(Effect.map((digest) => `declared-task-machine:${digest}`))
}

export function machineApproved(input: {
  readonly root: DeclaredRoot
  readonly target: MachineTarget
}) {
  return Effect.gen(function* () {
    if (placeRunsNothing(input.target.declaration)) return true
    const database = yield* SqliteGatewayDatabase
    const space = yield* readRulesSpace(database, input.root.spaceId)
    const standers = yield* spaceStanders(database, input.root.spaceId)
    if (
      space.owner.kind === "context_identity" &&
      space.owner.contextIdentityId === input.target.owner.contextIdentityId &&
      standers.length === 1
    )
      return true
    const answered = yield* (yield* OuterInteractionRepository).getInteraction({
      personId: input.root.identity.personId,
      requestId: yield* machineApprovalRequestId(input),
    })
    return (
      answered !== null &&
      answered.status === "resolved" &&
      answerApproves(answered.response)
    )
  })
}

export function askMachineApproval(input: {
  readonly root: DeclaredRoot
  readonly target: MachineTarget
}) {
  return Effect.gen(function* () {
    if (yield* machineApproved(input)) return false
    const requestId = yield* machineApprovalRequestId(input)
    const existing = yield* (yield* OuterInteractionRepository).getInteraction({
      personId: input.root.identity.personId,
      requestId,
    })
    if (existing !== null) return true
    const createdAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const title = input.root.title ?? input.root.declaration.key
    yield* (yield* TaskInteractionService).request({
      requester: MACHINE_APPROVAL_REQUESTER,
      forTask: input.root.taskId,
      review: false,
      interaction: {
        personId: input.root.identity.personId,
        id: requestId,
        kind: "choice",
        status: "pending",
        response: null,
        createdAt,
        updatedAt: createdAt,
        payload: {
          addressee: {
            kind: "person",
            principals: [input.target.owner],
          },
          declaredTaskMachine: {
            spaceId: input.root.spaceId,
            declaration: input.root.declaration,
            placeId: input.target.placeId,
            effects: input.root.outwardEffects ?? [],
          },
          presentation: {
            title: `Let ${title} run on your computer?`,
            message: `${title} runs for this Space on the ${input.target.placeId} place you attached, and may take these outward effects: ${canonicalJson(input.root.outwardEffects ?? [])}. Approve to let it run there; it asks again if what it may do widens.`,
            options: [
              { id: "approve", label: "Approve" },
              { id: "deny", label: "Don't approve" },
            ],
          },
        },
      },
    })
    return true
  })
}
