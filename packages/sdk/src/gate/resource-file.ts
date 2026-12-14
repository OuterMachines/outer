import {
  BoundFoldersSchema,
  type BoundFolder,
  type SpaceResourceProposal,
  type SpaceResourceView,
} from "@outer/gate/contracts/space-resources"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Data, Effect, Schema } from "effect"

export type ResourceFileEdit = {
  readonly before: string
  readonly after: string
  readonly revision: string
}
class FileReview extends Data.TaggedError("FileReview")<{
  readonly message: string
}> {}
const changed = () =>
  new FileReview({
    message:
      "Read this Space’s current rules and review the Folder changes again.",
  })
const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.JsonObject),
)
const rows = Schema.decodeUnknownEffect(BoundFoldersSchema, {
  onExcessProperty: "error",
})
const editable = (binding: BoundFolder) => {
  const { alias, actions, ceiling, ...identity } = binding
  return { identity, alias, actions, ceiling }
}

function current(
  row: BoundFolder,
  view: SpaceResourceView,
  held: SpaceResourceView["bindings"][number] | undefined,
) {
  return (
    held !== undefined &&
    row.spaceId === view.spaceId &&
    row.revision === held.stamp.bindingRevision &&
    row.mode === held.mode &&
    canonicalJson(row.resource) === canonicalJson(held.stamp.resource) &&
    (row.source.kind === "provider") === Boolean(held.shareWithMembers) &&
    row.alias === held.alias &&
    row.ceiling === held.ceiling &&
    canonicalJson(row.actions) === canonicalJson(held.actions)
  )
}

export function reviewedFileChanges(
  edit: ResourceFileEdit,
  view: SpaceResourceView,
) {
  return Effect.gen(function* () {
    if (!view.mayManage || edit.revision !== view.revision)
      return yield* Effect.fail(changed())
    const { resourceBindings: base, ...before } = yield* decode(edit.before)
    const { resourceBindings: input, ...after } = yield* decode(edit.after)
    if (canonicalJson(before) !== canonicalJson(after))
      return yield* Effect.fail(
        new FileReview({
          message: "Review other Space settings separately from Folder access.",
        }),
      )
    if (base === undefined && input === undefined && view.bindings.length === 0)
      return []
    const original = yield* rows(base)
    const proposed = yield* rows(input)
    const assigned = new Map(
      view.bindings.map((row) => [row.stamp.resource.id, row]),
    )
    const next = new Map(proposed.map((row) => [row.resource.id, row]))
    if (original.length !== assigned.size) return yield* Effect.fail(changed())
    const edits: SpaceResourceProposal["changes"][number][] = []
    for (const row of original) {
      const folderId = row.resource.id
      if (!current(row, view, assigned.get(folderId)))
        return yield* Effect.fail(changed())
      const replacement = next.get(folderId)
      if (!replacement) {
        edits.push({ kind: "detach", folderId })
        continue
      }
      next.delete(folderId)
      if (canonicalJson(row) === canonicalJson(replacement)) continue
      const { identity, alias, actions, ceiling } = editable(replacement)
      if (canonicalJson(identity) !== canonicalJson(editable(row).identity))
        return yield* Effect.fail(
          new FileReview({
            message: "Keep the Folder identity, grant and revision unchanged.",
          }),
        )
      const write = ceiling === "read_write"
      if (
        !actions.includes("list") ||
        !actions.includes("read") ||
        actions.includes("stage") !== write
      )
        return yield* Effect.fail(
          new FileReview({
            message:
              "Choose list and read for every Folder, with staging for write access.",
          }),
        )
      edits.push({
        kind: "attach",
        folderId,
        alias,
        access: write ? "write" : "read",
        merge: actions.includes("merge"),
        ...(row.mode === "volume"
          ? { publish: actions.includes("publish") }
          : {}),
      })
    }
    if (next.size)
      return yield* Effect.fail(
        new FileReview({
          message:
            "Attach new Folders with an explicit grant before editing their settings.",
        }),
      )
    return edits
  })
}
export function confirmFileRevision(expected: string, actual: string) {
  return expected === actual ? Effect.void : Effect.fail(changed())
}
