import { Schema } from "effect"

export const FoldersChangedFactSchema = Schema.TaggedStruct(
  "FoldersChanged",
  {},
)

export const foldersChanged: ReadonlyArray<
  typeof FoldersChangedFactSchema.Type
> = [FoldersChangedFactSchema.make({})]

export const foldersChangedFacts = {
  codec: FoldersChangedFactSchema,
  map: () => foldersChanged,
}
