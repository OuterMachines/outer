const SHOWN_EDIT_HELD_MS = 10 * 60_000

type ShownEdit = {
  readonly placeId: string
  readonly patterns: ReadonlyArray<string>
  readonly at: number
}

type ShownEditCheck = {
  readonly taskId: string
  readonly approvedBy: string | undefined
  readonly placeId: string
  readonly folder: string
  readonly permission: string
  readonly patterns: ReadonlyArray<string>
  readonly creatingFolder: boolean
  readonly now: number
}

const keyOf = (taskId: string, toolCallId: string) =>
  `${taskId}\u0000${toolCallId}`

export function makeShownEdits(
  resolve: (folder: string, path: string) => string,
) {
  const held = new Map<string, ShownEdit>()
  const forgetStale = (now: number) => {
    for (const [key, edit] of held)
      if (now - edit.at > SHOWN_EDIT_HELD_MS) held.delete(key)
  }
  const shownPath = (
    shown: ReadonlyArray<string>,
    folder: string,
    asked: string,
    creatingFolder: boolean,
  ) =>
    shown.some((pattern) => {
      const path = resolve(folder, pattern)
      return path === asked || (creatingFolder && path.startsWith(`${asked}/`))
    })
  return {
    admit: (input: {
      readonly taskId: string
      readonly toolCallId: string
      readonly placeId: string
      readonly patterns: ReadonlyArray<string>
      readonly now: number
    }) => {
      forgetStale(input.now)
      held.set(keyOf(input.taskId, input.toolCallId), {
        placeId: input.placeId,
        patterns: input.patterns,
        at: input.now,
      })
    },
    forget: (taskId: string, toolCallId: string) => {
      held.delete(keyOf(taskId, toolCallId))
    },
    covers: (check: ShownEditCheck) => {
      if (check.approvedBy === undefined) return false
      if (check.permission !== "read" && check.permission !== "edit")
        return false
      const edit = held.get(keyOf(check.taskId, check.approvedBy))
      if (
        edit === undefined ||
        edit.placeId !== check.placeId ||
        check.now - edit.at > SHOWN_EDIT_HELD_MS ||
        check.patterns.length === 0
      )
        return false
      return check.patterns.every((asked) =>
        shownPath(edit.patterns, check.folder, asked, check.creatingFolder),
      )
    },
  }
}
