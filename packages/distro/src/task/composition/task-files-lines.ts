import { Effect } from "effect"
import { type BranchLine, lineSaid } from "#outer/folders/branches/start"
import type { TaskBranchesApi } from "#outer/folders/branches/task-branches-api"
import type { CheckoutStart } from "#outer/task/invocation/runtime/checkout-start"
import { refused } from "#outer/task/composition/task-files"
import { branchVersionNumber } from "#outer/folders/branch-versions"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"

export type TaskFilesLines = {
  readonly start: TaskBranchesApi["start"]
  readonly deleteLine: TaskBranchesApi["deleteLine"]
  readonly approve: (input: {
    readonly invocation: TaskPublishedToolInvocationInput
    readonly folder: string
    readonly line: BranchLine
    readonly revision: string
    readonly into: string
    readonly commitCount: number
    readonly commits: ReadonlyArray<string>
  }) => Effect.Effect<
    { readonly allowed: boolean; readonly message?: string },
    Error
  >
}

type Options = Readonly<Record<string, string>> | undefined

const COMMITS_SAID = 5

const RETIRED_OPTIONS = {
  bookmark:
    'name the line as {"branch": <name>}, which a Jujutsu folder takes as its bookmark',
  description:
    'give the text as {"message": <text>}, which a Jujutsu folder keeps as the change\'s description and a Git folder as the commit message',
} as const

export function retiredOptionsRefused(
  action: string,
  options: Options,
): Effect.Effect<void, Error> {
  const retired = Object.entries(RETIRED_OPTIONS).flatMap(([key, instead]) =>
    options?.[key] === undefined ? [] : [`${key}: ${instead}`],
  )
  return retired.length === 0
    ? Effect.void
    : refused(
        `task_files ${action} does not take ${retired.join("; nor ")}. Nothing was done.`,
      )
}

function linesOf(
  options: Options,
  action: string,
): Effect.Effect<ReadonlyArray<BranchLine>, Error> {
  const other = Object.keys(options ?? {}).filter((key) => key !== "branch")
  if (other.length > 0)
    return refused(
      `task_files ${action} takes options {"branch": <name>}, a Git branch or a Jujutsu bookmark; it does not take ${other.join(", ")}.`,
    )
  const branch = options?.["branch"]
  return Effect.succeed(
    branch === undefined ? [] : [{ key: "branch" as const, name: branch }],
  )
}

export function checkoutStartOf(input: {
  readonly options: Options
  readonly taskId: string | undefined
  readonly version: string | undefined
  readonly resolveTaskId: (text: string) => Effect.Effect<string, Error>
}): Effect.Effect<CheckoutStart | undefined, Error> {
  return Effect.gen(function* () {
    const lines = yield* linesOf(input.options, "checkout")
    if (input.version !== undefined && input.taskId === undefined)
      return yield* refused(
        "task_files checkout takes version only with taskId, the Task whose version to start from, so nothing was checked out.",
      )
    if (input.taskId === undefined)
      return lines.length === 0 ? undefined : { kind: "lines" as const, lines }
    if (lines.length > 0)
      return yield* refused(
        "task_files checkout starts from a named line with options or from another Task's branch with taskId, not both, so nothing was checked out.",
      )
    const version =
      input.version === undefined
        ? undefined
        : (branchVersionNumber(input.version) ?? undefined)
    return {
      kind: "task" as const,
      taskId: yield* input.resolveTaskId(input.taskId),
      ...(version === undefined ? {} : { version }),
    }
  })
}

function bindingsOf(invocation: TaskPublishedToolInvocationInput) {
  return invocation.task.folderBindings.bindings.flatMap((binding) =>
    binding.kind === "workspace" &&
    binding.status === "active" &&
    binding.access === "read_write"
      ? [{ folderId: binding.folderId, folderName: binding.folderName }]
      : [],
  )
}

export function dropNamedLine(input: {
  readonly lines: TaskFilesLines
  readonly invocation: TaskPublishedToolInvocationInput
  readonly options: Options
  readonly path: string | undefined
}) {
  return Effect.gen(function* () {
    const { invocation } = input
    const [line, ...more] = yield* linesOf(input.options, "drop")
    if (line === undefined || more.length > 0)
      return yield* refused(
        'task_files drop deletes one branch or Jujutsu bookmark, {"branch": <name>}.',
      )
    const taskId = invocation.task.taskId
    const named =
      input.path === undefined
        ? undefined
        : input.path.replace(/^\.\//u, "").replace(/\/+$/u, "")
    const all = bindingsOf(invocation)
    const asked =
      named === undefined
        ? all
        : all.filter((folder) => folder.folderName === named)
    if (asked.length === 0)
      return yield* refused(
        named === undefined
          ? "This Task may change no Folder, so it has no branch to delete."
          : `${named} is not a Folder of this Task's that it may change; its Folders are ${all.map((folder) => folder.folderName).join(", ")}.`,
      )
    const [only, ...others] = asked
    const looked =
      only !== undefined && others.length === 0
        ? [{ folder: only, refused: undefined }]
        : yield* Effect.forEach(asked, (folder) =>
            input.lines
              .start({
                taskId,
                folderId: folder.folderId,
                asked: { kind: "line", ...line },
              })
              .pipe(
                Effect.match({
                  onFailure: (cause) => ({ folder, refused: cause.message }),
                  onSuccess: () => ({ folder, refused: undefined }),
                }),
              ),
          )
    const holding = looked.flatMap((found) =>
      found.refused === undefined ? [found.folder] : [],
    )
    if (holding.length > 1)
      return yield* refused(
        `${holding.map((folder) => `${folder.folderName}/`).join(" and ")} each have ${lineSaid(line)}; name one with path.`,
      )
    const [folder] = holding
    if (folder === undefined)
      return yield* refused(
        `Nothing was deleted. ${[...new Set(looked.flatMap((found) => found.refused ?? []))].join(" ")}`,
      )
    const deleteAt = (confirmed: string | null) =>
      input.lines
        .deleteLine({ taskId, folderId: folder.folderId, line, confirmed })
        .pipe(Effect.mapError((cause) => new Error(cause.message)))
    const first = yield* deleteAt(null)
    const last =
      first.outcome === "unmerged"
        ? yield* input.lines
            .approve({
              invocation,
              folder: folder.folderName,
              line,
              revision: first.revision,
              into: first.into,
              commitCount: first.commitCount,
              commits: first.commits,
            })
            .pipe(
              Effect.flatMap((approval) =>
                approval.allowed
                  ? deleteAt(first.revision)
                  : refused(
                      `${lineSaid(line)} of ${folder.folderName}/ was not deleted: it holds work that is not in ${first.into}, and ${approval.message ?? "its person did not approve deleting it"}`,
                    ),
              ),
            )
        : first
    if (last.outcome !== "deleted")
      return yield* refused(
        last.outcome === "unmerged"
          ? `${lineSaid(line)} of ${folder.folderName}/ was not deleted: it holds work that is not in ${last.into}.`
          : last.message,
      )
    return {
      summary: `Deleted ${lineSaid(line)} of ${folder.folderName}/, which was at ${last.revision.slice(0, 12)}${first.outcome === "unmerged" ? ", as its person approved" : `; everything in it was already in the folder's own line`}. A Task whose copy started from it merges into the Folder from now on.`,
      evidenceRefs: [],
      output: {
        folder: `${folder.folderName}/`,
        line: { key: line.key, name: line.name },
        revision: last.revision,
        approved: first.outcome === "unmerged",
      },
    }
  })
}

export function lineDeletionSaid(input: {
  readonly folder: string
  readonly line: BranchLine
  readonly into: string
  readonly commitCount: number
  readonly commits: ReadonlyArray<string>
}) {
  const said = input.commits.slice(0, COMMITS_SAID).join("; ")
  const more = input.commitCount - Math.min(input.commitCount, COMMITS_SAID)
  return `Delete ${lineSaid(input.line)} of ${input.folder}? It holds ${input.commitCount} ${input.commitCount === 1 ? "commit" : "commits"} that ${input.commitCount === 1 ? "is" : "are"} not in ${input.into}: ${said}${more > 0 ? ` and ${more} more` : ""}.`
}
