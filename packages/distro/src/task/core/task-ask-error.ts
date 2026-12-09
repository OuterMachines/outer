import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { TaskPlacePin } from "@outer/gate/contracts/place"
import type { TaskAsk } from "@outer/gate/contracts/journal-command-kinds"
import { Context, Data, Option, Predicate } from "effect"

type TaskAskPlace = {
  readonly rootId: string
  readonly spaceId: string
  readonly person: ContextIdentityRef
  readonly askingTaskId: string
  readonly attemptId: string | null
  readonly anchorTurnId?: string | undefined
}

export class AskHeldElsewhere extends Data.TaggedError("AskHeldElsewhere")<
  TaskAskPlace & {
    readonly ask: TaskAsk
    readonly message: string
  }
> {}

export class AskRefused extends Data.TaggedError("AskRefused")<{
  readonly message: string
}> {}

export function askHeldElsewhereIn(
  cause: unknown,
): Option.Option<AskHeldElsewhere> {
  let current = cause
  for (let depth = 0; depth < 12; depth += 1) {
    if (current instanceof AskHeldElsewhere) return Option.some(current)
    if (!Predicate.hasProperty(current, "cause")) return Option.none()
    current = current.cause
  }
  return Option.none()
}

type AnsweredTaskAsk = {
  readonly created: ReadonlyArray<{
    readonly label: string
    readonly taskId: string
  }>
}

export const AnsweredAsks = Context.Reference<
  ReadonlyMap<string, AnsweredTaskAsk>
>("@outer/distro/AnsweredAsks", { defaultValue: () => new Map() })

type AskFromElsewhere = {
  readonly askingTaskId: string | null
  readonly anchorTurnId?: string | undefined
  readonly placements: Readonly<Record<string, TaskPlacePin>>
  readonly waits: Set<string>
}

export const AskedFromElsewhere = Context.Reference<AskFromElsewhere | null>(
  "@outer/distro/AskedFromElsewhere",
  { defaultValue: () => null },
)
