import { SpaceFolderError } from "@outer/gate/contracts/space-folders"
import { folderStorageInsufficient } from "@outer/services/folder-content"
import { FolderKindProviderFailureSchema } from "@outer/services/folder-kind"
import { TaskCopyEntryError } from "@outer/services/sandbox/task-copy-entry"
import { Option, Predicate, Schema } from "effect"
import { PullNotApplied } from "#outer/folders/copy-on-edit/pull-journal"

const CHAIN_READ = 8

const SYSTEM_REASONS = new Map([
  ["EACCES", "Outer may not read or change it"],
  ["EPERM", "Outer may not read or change it"],
  ["EROFS", "its disk is read-only"],
  ["ENOSPC", "the disk is full"],
  ["EDQUOT", "the disk is full"],
  ["EMFILE", "too many files were open at once"],
  ["ENAMETOOLONG", "its name is too long"],
])

function sentence(text: string) {
  const trimmed = text.trim().split("\n")[0]?.trim() ?? ""
  return /[.!?]$/u.test(trimmed) ? trimmed : `${trimmed}.`
}

function chainOf(cause: unknown) {
  const chain: Array<unknown> = []
  let candidate = cause
  while (candidate !== undefined && chain.length < CHAIN_READ) {
    chain.push(candidate)
    candidate = Predicate.hasProperty(candidate, "cause")
      ? candidate.cause
      : undefined
  }
  return chain
}

function systemReason(chain: ReadonlyArray<unknown>) {
  for (const link of chain)
    if (Predicate.hasProperty(link, "code") && Predicate.isString(link.code)) {
      const reason = SYSTEM_REASONS.get(link.code)
      if (reason !== undefined) return reason
    }
  return undefined
}

export function plainReadReason(cause: unknown) {
  const reason = systemReason(chainOf(cause))
  if (reason !== undefined) return reason
  return "it is not a file, a folder or a link that Outer can read"
}

export function plainPullReason(cause: unknown) {
  const chain = chainOf(cause)
  if (folderStorageInsufficient(cause)) return "The disk is full."
  const system = systemReason(chain)
  for (const link of chain) {
    if (link instanceof PullNotApplied) return sentence(link.message)
    if (link instanceof TaskCopyEntryError)
      return system === undefined
        ? sentence(link.message)
        : sentence(`${link.message.replace(/\.$/u, "")}: ${system}`)
    if (link instanceof SpaceFolderError) return sentence(link.message)
    const provider = Schema.decodeUnknownOption(
      FolderKindProviderFailureSchema,
      { onExcessProperty: "ignore" },
    )(link)
    if (Option.isSome(provider) && provider.value.message !== "")
      return sentence(provider.value.message)
  }
  return system === undefined
    ? "Outer met a problem it did not expect; the Gateway's log names it."
    : sentence(`A file could not be read or written: ${system}`)
}
