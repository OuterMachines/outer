import { Effect, Schema } from "effect"

export type BranchLine = {
  readonly key: "branch" | "bookmark"
  readonly name: string
}

export type BranchStart =
  | {
      readonly kind: "line"
      readonly key: BranchLine["key"]
      readonly name: string
      readonly versionId: string
    }
  | {
      readonly kind: "task"
      readonly taskId: string
      readonly startedAt: string
      readonly versionId: string
      readonly from: BranchStart | null
    }

const BranchStartSchema: Schema.Codec<BranchStart> = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("line"),
    key: Schema.Literals(["branch", "bookmark"]),
    name: Schema.NonEmptyString,
    versionId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("task"),
    taskId: Schema.NonEmptyString,
    startedAt: Schema.NonEmptyString,
    versionId: Schema.NonEmptyString,
    from: Schema.NullOr(
      Schema.suspend((): Schema.Codec<BranchStart> => BranchStartSchema),
    ),
  }),
])

const BranchStartJson = Schema.fromJsonString(BranchStartSchema)

export const encodeBranchStart = (start: BranchStart) =>
  Schema.encodeEffect(BranchStartJson)(start)

export const decodeBranchStart = (text: string | null) =>
  text === null
    ? Effect.succeed(null)
    : Schema.decodeUnknownEffect(BranchStartJson)(text)

export function startOf(copy: { readonly startedFrom: BranchStart | null }) {
  return copy.startedFrom
}

type StartNamed =
  | { readonly kind: "line"; readonly key: string; readonly name: string }
  | { readonly kind: "task"; readonly taskId: string }

export function sameStart(left: StartNamed | null, right: StartNamed | null) {
  if (left === null || right === null) return left === right
  return left.kind === "line"
    ? right.kind === "line" && left.name === right.name
    : right.kind === "task" && left.taskId === right.taskId
}

export function lineOptions(line: BranchLine) {
  return { [line.key]: line.name }
}

export function lineSaid(line: BranchLine) {
  return `the ${line.name} ${line.key}`
}

export function startSaid(start: BranchStart) {
  return start.kind === "line"
    ? lineSaid(start)
    : `Task ${start.taskId}'s branch`
}
