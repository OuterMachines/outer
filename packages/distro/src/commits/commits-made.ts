import {
  type CommitIdentity,
  type FolderCommitsMade,
  FolderCommitsMadeSchema,
  OUTER_COMMIT_IDENTITY,
} from "@outer/gate/contracts/folder-commits"
import type { SpaceFolderVersion } from "@outer/gate/contracts/space-folders"
import { Option, Schema } from "effect"

export type CommitsInFolder = {
  readonly committer: CommitIdentity | null
  readonly from: "account" | "computer" | null
  readonly author: "outer" | "committer"
  readonly given: ReadonlyArray<CommitIdentity>
  readonly missing: string | null
  readonly missingBecause: string | null
}

export const NO_COMMITS: CommitsInFolder = {
  committer: null,
  from: null,
  author: "outer",
  given: [],
  missing: null,
  missingBecause: null,
}

export const READ_AGAIN = "; check out again in a moment."

export function commitsReadLater(because: string) {
  return because.endsWith(READ_AGAIN)
}

const sameIdentity = (left: CommitIdentity, right: CommitIdentity) =>
  left.name === right.name && left.email === right.email

export function commitsOrSealedBefore(
  found: CommitsInFolder,
  before: Pick<SpaceFolderVersion, "ref"> | undefined,
): CommitsInFolder {
  if (
    found.committer !== null ||
    found.missingBecause === null ||
    !commitsReadLater(found.missingBecause) ||
    before === undefined
  )
    return found
  const sealed = commitsOfSealed(before)
  return sealed === undefined
    ? found
    : {
        committer: sealed.committer,
        from: "computer",
        author: sameIdentity(sealed.author, OUTER_COMMIT_IDENTITY)
          ? "outer"
          : "committer",
        given: sealed.committers,
        missing: null,
        missingBecause: null,
      }
}

export function commitsMade(found: CommitsInFolder) {
  if (found.committer === null) return undefined
  const made: FolderCommitsMade = {
    committer: found.committer,
    author: found.author === "outer" ? OUTER_COMMIT_IDENTITY : found.committer,
    committers: found.given,
  }
  return made
}

const SealedCommitsSchema = Schema.Struct({
  commits: Schema.Union([
    FolderCommitsMadeSchema,
    Schema.Struct({ missing: Schema.NonEmptyString }),
  ]),
})

export function sealedCommits(found: CommitsInFolder) {
  const commits =
    commitsMade(found) ??
    (found.missing === null ? undefined : { missing: found.missing })
  return commits === undefined ? {} : { commits }
}

const decodeSealedCommits = Schema.decodeUnknownOption(SealedCommitsSchema)

export function commitsOfSealed(
  version: Pick<SpaceFolderVersion, "ref">,
): FolderCommitsMade | undefined {
  const read = decodeSealedCommits(version.ref.providerAttestation.details)
  return Option.isSome(read) && "committer" in read.value.commits
    ? read.value.commits
    : undefined
}
