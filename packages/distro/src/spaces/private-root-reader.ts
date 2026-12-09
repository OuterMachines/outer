import { personRef } from "@outer/gate/contracts/context-identity"
import type { TaskRecord } from "@outer/gate/contracts/task"
import { Effect, Option } from "effect"
import { resolveSharedSpaceTaskReadability } from "#outer/roots/shared-space-visibility"
import { declaredRootOf } from "#outer/spaces/declared-root"

export function privateRootMember(rootId: string) {
  return declaredRootOf(rootId).pipe(
    Effect.map((root) =>
      Option.flatMap(root, (declared) =>
        Option.fromUndefinedOr(declared.declaration.member),
      ),
    ),
  )
}

function privateRootReader(task: Pick<TaskRecord, "identity" | "rootRef">) {
  return Effect.gen(function* () {
    const member = yield* privateRootMember(task.rootRef.taskId)
    if (Option.isSome(member)) return member
    return Option.some(task.identity.personId)
  })
}

export function privateRootHiddenFrom(input: {
  readonly reader: Pick<TaskRecord, "identity" | "rootRef">
  readonly rootId: string
}) {
  return Effect.gen(function* () {
    const member = yield* privateRootMember(input.rootId)
    if (Option.isNone(member)) return false
    const reader = yield* privateRootReader(input.reader)
    if (Option.isNone(reader)) return true
    if (reader.value === member.value) return false
    return Option.isNone(
      yield* resolveSharedSpaceTaskReadability({
        rootId: input.rootId,
        viewer: personRef(reader.value),
      }),
    )
  })
}

export function privateRootHiddenFromPerson(input: {
  readonly personId: string
  readonly rootId: string
}) {
  return Effect.gen(function* () {
    const member = yield* privateRootMember(input.rootId)
    if (Option.isNone(member) || member.value === input.personId) return false
    return Option.isNone(
      yield* resolveSharedSpaceTaskReadability({
        rootId: input.rootId,
        viewer: personRef(input.personId),
      }),
    )
  })
}
