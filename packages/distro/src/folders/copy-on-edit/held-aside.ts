import {
  heldFromCopy,
  KEPT_DAYS_AFTER_COPY,
  type LeftBehind,
  leftBehindTold,
  leftOutRecordedOn,
  untoldOfCopy,
} from "@outer/services/folder-kind/copy-tree"
import { hostname } from "node:os"
import { Context, Effect, FileSystem, Option, Path } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  copiesNamed,
  type EditCopy,
  recordCopyLeftOut,
} from "#outer/folders/copy-on-edit/copies"
import { withUnfinishedPullSettled } from "#outer/folders/copy-on-edit/pull-journal"

export type LeftBehindNews = {
  readonly leftBehind: ReadonlyArray<LeftBehind>
  readonly told: Effect.Effect<{
    readonly claimed: ReadonlyArray<LeftBehind>
    readonly release: Effect.Effect<void>
  }>
}

function within(folder: string, outer: string) {
  return folder === outer || folder.startsWith(`${outer}/`)
}

function leftOutWith(
  leftOut: ReadonlyArray<string>,
  added: ReadonlyArray<string>,
) {
  const all = [...new Set([...leftOut, ...added])]
  return all
    .filter(
      (folder) =>
        !all.some((outer) => outer !== folder && within(folder, outer)),
    )
    .sort()
}

export const computerName = Effect.gen(function* () {
  const identity = yield* Effect.serviceOption(LocalComputerIdentity)
  const named = Option.isNone(identity)
    ? Option.none<{ readonly name: string }>()
    : yield* identity.value.named().pipe(Effect.option)
  return Option.match(named, {
    onNone: () => hostname(),
    onSome: (computer) => computer.name,
  })
})

export function leftBehindSaid(input: {
  readonly computer: string
  readonly folder: string
  readonly leftBehind: ReadonlyArray<LeftBehind>
  readonly broughtIn?: ReadonlyArray<string>
}) {
  return input.leftBehind
    .map((each) => {
      const kept = `They are kept on ${input.computer} under ${each.relative} in Outer's workspaces folder for ${KEPT_DAYS_AFTER_COPY} days after this Task's copy is removed, and then Outer deletes them; this Task cannot read them there.`
      return (input.broughtIn ?? []).some((folder) => within(each.at, folder))
        ? `Outer could not put ${each.at} back into this Task's copy of ${input.folder} earlier, so this Task's own changes inside ${each.at} were not merged; ${each.at} is in the copy again now as the Space's folder has it, without those changes. ${kept}`
        : `Outer could not put ${each.at} back into this Task's copy of ${input.folder}, so the copy leaves ${each.at} out from now on and the Space's folder keeps ${each.at} as it is: this Task's own changes inside ${each.at} were not merged. ${kept}`
    })
    .join(" ")
}

export function untoldLeftBehind(input: {
  readonly heldAside: string
  readonly copy: EditCopy
}) {
  return Effect.gen(function* () {
    const leftBehind = yield* untoldOfCopy({
      heldAside: input.heldAside,
      copyId: input.copy.copyId,
    })
    const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
    return leftBehind.length === 0
      ? null
      : ({
          leftBehind,
          told: toldWith(leftBehind, services),
        } satisfies LeftBehindNews)
  })
}

function toldWith(
  leftBehind: ReadonlyArray<LeftBehind>,
  services: Context.Context<FileSystem.FileSystem | Path.Path>,
) {
  return leftBehindTold(leftBehind).pipe(
    Effect.map(({ claimed, release }) => ({
      claimed,
      release: release.pipe(Effect.provide(services)),
    })),
    Effect.provide(services),
  )
}

function leftOutAfter(
  leftOut: ReadonlyArray<string>,
  leftBehind: ReadonlyArray<LeftBehind>,
) {
  return leftOutWith(
    leftOut,
    leftBehind.flatMap((each) => (each.leftOutRecorded ? [] : [each.at])),
  )
}

export function heldAsideOfCopy(input: {
  readonly heldAside: string
  readonly copy: EditCopy
}) {
  return Effect.gen(function* () {
    const unfinished = yield* withUnfinishedPullSettled({
      heldAside: input.heldAside,
      copyId: input.copy.copyId,
    })
    const [settled] =
      unfinished === "settled" ? yield* copiesNamed([input.copy.copyId]) : []
    const opened = settled ?? input.copy
    const found = yield* heldFromCopy({
      heldAside: input.heldAside,
      copyId: opened.copyId,
    })
    const leftOut = [...(opened.base.leftOut ?? [])].sort()
    const widened = leftOutAfter(leftOut, found.leftBehind)
    const changed = widened.join("\u0000") !== leftOut.join("\u0000")
    const copy = changed
      ? {
          ...opened,
          base: { ...opened.base, leftOut: widened },
        }
      : opened
    if (changed) {
      yield* recordCopyLeftOut({ copyId: copy.copyId, base: copy.base })
      yield* Effect.logWarning(
        "Outer could not put folders of a Task's copy back, so it kept them aside and the copy leaves them out from now on; the Space's folder keeps them as the copy's base had them.",
        {
          copyId: copy.copyId,
          folders: found.leftBehind.map((each) => each.at),
          keptAt: found.leftBehind.map((each) => each.keptAt),
        },
      )
    }
    yield* leftOutRecordedOn(
      found.leftBehind.filter((each) => !each.leftOutRecorded),
    )
    const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
    const leftBehind: LeftBehindNews | null =
      found.leftBehind.length === 0
        ? null
        : {
            leftBehind: found.leftBehind,
            told: toldWith(found.leftBehind, services),
          }
    const why =
      unfinished === "undone"
        ? "A pull into the Task's copy stopped part way, and Outer could not put the copy back as it was just now"
        : found.unread.length > 0
          ? `Outer could not read its record of an earlier change to the Task's copy, so it cannot tell which of the copy's folders that change held aside; what it held is kept at ${found.unread.join(", ")} until a person looks there and removes it`
          : found.held.length > 0
            ? `Part of the Task's copy is still held aside from changing ${found.held.join(", ")}, and Outer could not put it back just now`
            : null
    return { copy, why, leftBehind }
  })
}
