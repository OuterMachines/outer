import type {
  FolderCopySource,
  FolderFilesListResult,
} from "@outer/gate/contracts/space-folders"

export type FolderCopy = FolderCopySource & {
  readonly folderId: string
  readonly label: string
}

const copyTime = (timestamp: string) =>
  new Date(timestamp).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })

export function folderCopyReview(
  folderId: string,
  listed: FolderFilesListResult | undefined,
  copy: FolderCopy | undefined,
) {
  const copies: FolderCopy[] = []
  for (const conflict of listed?.conflicts ?? []) {
    const at = copyTime(conflict.savedAt)
    copies.push(
      {
        folderId,
        label: `Saved here · ${at}`,
        reviewVersion: conflict.savedVersion,
      },
      {
        folderId,
        label: `Accepted by host · ${conflict.acceptedVersion.slice(-6)}`,
        reviewVersion: conflict.acceptedVersion,
      },
    )
  }
  for (const pending of listed?.pendingVersions ?? []) {
    copies.push({
      folderId,
      label: `Waiting for sync · Computer …${pending.writer.slice(-6)} · ${copyTime(pending.createdAt)}`,
      pendingFrom: pending.writer,
      pendingVersion: pending.versionId,
    })
  }

  const reviewNote =
    copy !== undefined
      ? `${copy.label} · Read-only. Download files to keep a copy.`
      : (listed?.conflicts?.length ?? 0) > 0
        ? "Conflicting edits were kept. Review both copies before making changes."
        : copies.length > 0
          ? "Another computer has changes waiting to sync. Review copies to see them."
          : undefined

  return { copies, reviewNote }
}
