import { Schema } from "effect"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"

export const FOLDER_COMMITS_PEER_PATH = "/gateway/v1/computers/folder-commits"
export const FOLDER_COMMITS_SCHEMA_VERSION = "folder-commits.v1" as const

export const CommitIdentitySchema = Schema.Struct({
  name: Schema.String.check(
    Schema.isTrimmed(),
    Schema.isMinLength(1),
    Schema.isMaxLength(256),
    Schema.isPattern(/^[^<>\p{Cc}]*$/u),
  ),
  email: Schema.String.check(
    Schema.isMaxLength(320),
    Schema.isPattern(/^[^<>\s\p{Cc}]+@[^<>\s\p{Cc}]+$/u),
  ),
}).annotate({
  identifier: "CommitIdentity",
  description: "The name and email a commit is made under.",
})
export type CommitIdentity = typeof CommitIdentitySchema.Type

export const isCommitIdentity = Schema.is(CommitIdentitySchema)

export const OUTER_COMMIT_IDENTITY: CommitIdentity = {
  name: "Outer",
  email: "receipts@outer.local",
}

export const FolderCommitsMadeSchema = Schema.Struct({
  committer: CommitIdentitySchema,
  author: CommitIdentitySchema,
  committers: Schema.Array(CommitIdentitySchema).check(Schema.isMaxLength(16)),
}).annotate({
  identifier: "FolderCommitsMade",
  description:
    "Whose commits land in a Folder for a Task: the committer and the author of a commit Outer makes, and every identity the Space's account or its owner's own settings gave, one of which a commit of the Task's own has as its committer.",
})
export type FolderCommitsMade = typeof FolderCommitsMadeSchema.Type

export const FolderCommitSettingsSchema = Schema.Struct({
  hosts: Schema.Array(Schema.NonEmptyString),
  identity: Schema.NullOr(CommitIdentitySchema),
}).annotate({
  identifier: "FolderCommitSettings",
  description:
    "What an owner's folder says about commits made in it: the hosts its remotes are on, the one its origin is on first, and the name and email its owner's own settings on this computer make commits under, or null when they name none.",
})
export type FolderCommitSettings = typeof FolderCommitSettingsSchema.Type

export const FolderCommitsPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FOLDER_COMMITS_SCHEMA_VERSION),
  folderId: SpaceFolderIdSchema,
}).annotate({
  identifier: "FolderCommitsPeerRequest",
  description:
    "A computer whose Task works in a Folder this computer holds asks what its folder says about commits made in it.",
})

export const FolderCommitsPeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("read"),
    commits: Schema.NullOr(FolderCommitSettingsSchema),
  }),
  Schema.Struct({ kind: Schema.Literal("not_held") }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Schema.String }),
]).annotate({
  identifier: "FolderCommitsPeerReply",
  description:
    "What a Folder's folder says about commits made in it; read with commits null when its kind makes none, and with no identity when the computer is not the person's own, whom the asking computer is paired as.",
})

const SCP_LIKE_REMOTE = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)/u
const REMOTE_PROTOCOLS: ReadonlySet<string> = new Set([
  "http:",
  "https:",
  "ssh:",
  "git:",
])

export function remoteHost(remote: string) {
  const url = URL.parse(remote)
  const host =
    url !== null && REMOTE_PROTOCOLS.has(url.protocol)
      ? url.hostname
      : remote.includes("://")
        ? ""
        : (SCP_LIKE_REMOTE.exec(remote)?.[1] ?? "")
  return host.length === 0 ? null : host.toLowerCase()
}
