import { leadTaskOfHolderKey, type LeadOwner } from "@outer/gate/contracts/lead"
import { leadTaskOfCarryKey } from "@outer/gate/contracts/task-carry"
import { Context, Effect } from "effect"

type RefusedTailWrite = {
  readonly owner: LeadOwner
  readonly writeId: string
  readonly key: string
  readonly value: unknown
  readonly base: string | null
  readonly author: string
  readonly reason: string
}

type RefusedTailWriteHandler = {
  readonly owns: (key: string) => boolean
  readonly handle: (refused: RefusedTailWrite) => Effect.Effect<void>
}

export const RefusedTailWriteHandlers = Context.Reference<
  ReadonlyArray<RefusedTailWriteHandler>
>("@outer/distro/RefusedTailWriteHandlers", { defaultValue: () => [] })

export const refusedTaskHolderWrite: RefusedTailWriteHandler = {
  owns: (key) => leadTaskOfHolderKey(key) !== undefined,
  handle: () => Effect.void,
}

export const refusedTaskCarryWrite: RefusedTailWriteHandler = {
  owns: (key) => leadTaskOfCarryKey(key) !== undefined,
  handle: (refused) =>
    refused.reason === "not_permitted"
      ? Effect.logInfo(
          "A Task's carry written while this computer led alone was set aside with the losing side's work: its author no longer holds the Task at the lead, so its content is not needed there.",
          {
            code: "tail_carry_set_aside",
            taskId: leadTaskOfCarryKey(refused.key),
            write: refused.writeId,
            author: refused.author,
          },
        )
      : Effect.logInfo(
          "A Task's carry written while this computer led alone did not reach the new lead, so the computer holding the Task puts its pieces again with its next carry.",
          {
            code: "tail_carry_refused",
            taskId: leadTaskOfCarryKey(refused.key),
            reason: refused.reason,
            write: refused.writeId,
            author: refused.author,
          },
        ),
}

export const handRefusedTailWrite = (refused: RefusedTailWrite) =>
  Effect.gen(function* () {
    const handlers = yield* RefusedTailWriteHandlers
    const handler = handlers.find((one) => one.owns(refused.key))
    if (handler !== undefined) {
      yield* handler.handle(refused)
      return
    }
    yield* Effect.logWarning(
      "An object write of a term the new lead does not hold was refused there; nothing here takes it up yet, so it is only logged.",
      {
        code: "tail_write_refused",
        key: refused.key,
        reason: refused.reason,
        write: refused.writeId,
        author: refused.author,
        base: refused.base,
      },
    )
  })
