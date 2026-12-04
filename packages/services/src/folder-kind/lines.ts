import {
  GatewayJsonObjectSchema,
  GatewayNonEmptyStringSchema,
} from "@outer/gate/contracts/common"
import { Schema } from "effect"
import {
  FolderKindProviderContextSchema,
  FolderProviderMountGrantSchema,
  PreparedFolderVersionSchema,
} from "#services/folder-kind/types"

export const FOLDER_LINE_COMMITS_LISTED = 20

const FolderNamedLineFields = {
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  folder: FolderProviderMountGrantSchema,
  options: GatewayJsonObjectSchema,
} as const

const writableFolder = Schema.makeFilter(
  (request: {
    readonly custody: { readonly access: string }
    readonly folder: { readonly access: string }
  }) =>
    request.custody.access === "read_write" &&
    request.folder.access === "read_write"
      ? undefined
      : "A named line is deleted through writable grants to custody and the owner's folder.",
)

const UnsupportedSchema = Schema.Struct({
  outcome: Schema.Literal("unsupported"),
  message: GatewayNonEmptyStringSchema,
})

const LineMissingSchema = Schema.Struct({
  outcome: Schema.Literal("missing"),
  message: GatewayNonEmptyStringSchema,
})

export const ReadFolderLineVersionRequestSchema = Schema.Struct(
  FolderNamedLineFields,
).annotate({
  identifier: "ReadFolderLineVersionRequest",
  description:
    "Options naming a line in the owner's folder, such as a Git branch or a Jujutsu bookmark, whose latest commit its provider brings into custody and answers as a version, changing nothing in the folder.",
})

export const ReadFolderLineVersionResponseSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("read"),
    version: PreparedFolderVersionSchema,
    revision: GatewayNonEmptyStringSchema,
    ownLine: Schema.Boolean,
  }),
  LineMissingSchema,
  UnsupportedSchema,
]).annotate({
  identifier: "ReadFolderLineVersionResponse",
  description:
    "The line's latest commit as a version held in custody, and whether it is the folder's own line, the one merges go into; or missing when the folder's repository has no such line.",
})

export const DeleteFolderLineRequestSchema = Schema.Struct({
  ...FolderNamedLineFields,
  confirmed: Schema.NullOr(GatewayNonEmptyStringSchema),
})
  .check(writableFolder)
  .annotate({
    identifier: "DeleteFolderLineRequest",
    description:
      "Options naming a line in the owner's folder to delete. A line that holds work the folder's own line does not is deleted only when confirmed names the revision it is at now, the one its person agreed to delete.",
  })

export const DeleteFolderLineResponseSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("deleted"),
    revision: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    outcome: Schema.Literal("unmerged"),
    revision: GatewayNonEmptyStringSchema,
    into: GatewayNonEmptyStringSchema,
    commitCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    commits: Schema.Array(GatewayNonEmptyStringSchema).check(
      Schema.isMaxLength(FOLDER_LINE_COMMITS_LISTED),
    ),
  }),
  Schema.Struct({
    outcome: Schema.Literal("moved"),
    message: GatewayNonEmptyStringSchema,
  }),
  LineMissingSchema,
  UnsupportedSchema,
]).annotate({
  identifier: "DeleteFolderLineResponse",
  description:
    "Deleted at the revision it was at; unmerged, with the commits it holds that the folder's own line does not; moved when it is no longer at the confirmed revision; missing; or unsupported, when the line is checked out, is the folder's own, or the kind has no named lines.",
})
