import { useResource } from "@outer/constellation/react-dom"
import {
  ArtifactCard,
  ArtifactViewer,
  type DocumentPreviewThread,
} from "@outer/ui-react"
import { artifactDocumentInTheme } from "@outer/gate/contracts/artifact"
import { useOuterClientCommandChords } from "#internal/command-shortcut-presentation"
import { FindOpenCommand } from "#internal/find-command"
import type { SpaceThreadAttachment } from "#internal/space-thread-contract"
import { SpaceThreadMessageFileResource } from "#internal/space-thread"

const titleOf = (name: string) => name.replace(/\.html$/u, "")

function StoredArtifactViewerHost({
  name,
  stored,
  meta,
  thread,
  defaultThreadOpen,
  onClose,
  origin,
}: {
  readonly name: string
  readonly stored: NonNullable<SpaceThreadAttachment["stored"]>
  readonly meta?: string
  readonly thread?: DocumentPreviewThread
  readonly defaultThreadOpen?: boolean
  readonly onClose: () => void
  readonly origin?: HTMLElement
}) {
  const file = useResource(SpaceThreadMessageFileResource, {
    taskId: stored.taskId,
    sha256: stored.sha256,
  })
  const findShortcuts = useOuterClientCommandChords(FindOpenCommand.id)
  const ready = file.status === "ready" || file.status === "refreshing"
  return (
    <ArtifactViewer
      name={titleOf(name)}
      {...(ready ? { src: file.value.src } : {})}
      prepare={artifactDocumentInTheme}
      findShortcuts={findShortcuts}
      downloadName={name}
      meta={meta}
      thread={thread}
      defaultThreadOpen={defaultThreadOpen}
      {...(file.status === "failed"
        ? { status: "This page could not be loaded. Try again." }
        : {})}
      onClose={onClose}
      {...(origin === undefined ? {} : { origin })}
    />
  )
}

export function ArtifactViewerHost({
  attachment,
  meta,
  thread,
  defaultThreadOpen,
  onClose,
  origin,
}: {
  readonly attachment: SpaceThreadAttachment
  readonly meta?: string
  readonly thread?: DocumentPreviewThread
  readonly defaultThreadOpen?: boolean
  readonly onClose: () => void
  readonly origin?: HTMLElement
}) {
  const findShortcuts = useOuterClientCommandChords(FindOpenCommand.id)
  return attachment.document === undefined &&
    attachment.stored !== undefined ? (
    <StoredArtifactViewerHost
      name={attachment.name}
      stored={attachment.stored}
      meta={meta}
      thread={thread}
      defaultThreadOpen={defaultThreadOpen}
      onClose={onClose}
      {...(origin === undefined ? {} : { origin })}
    />
  ) : (
    <ArtifactViewer
      name={titleOf(attachment.name)}
      {...(attachment.document === undefined
        ? { status: "The contents of this page are not available yet." }
        : { src: attachment.document.src })}
      prepare={artifactDocumentInTheme}
      findShortcuts={findShortcuts}
      downloadName={attachment.name}
      meta={meta}
      thread={thread}
      defaultThreadOpen={defaultThreadOpen}
      onClose={onClose}
      {...(origin === undefined ? {} : { origin })}
    />
  )
}

function StoredArtifactCard({
  name,
  stored,
  onOpen,
}: {
  readonly name: string
  readonly stored: NonNullable<SpaceThreadAttachment["stored"]>
  readonly onOpen: (card?: HTMLElement) => void
}) {
  const file = useResource(SpaceThreadMessageFileResource, {
    taskId: stored.taskId,
    sha256: stored.sha256,
  })
  return (
    <ArtifactCard
      name={titleOf(name)}
      {...(file.status === "ready" || file.status === "refreshing"
        ? { src: file.value.src }
        : {})}
      prepare={artifactDocumentInTheme}
      onOpen={onOpen}
    />
  )
}

export function SpaceThreadArtifactCards({
  attachments,
  onOpen,
}: {
  readonly attachments: ReadonlyArray<SpaceThreadAttachment>
  readonly onOpen: (
    attachment: SpaceThreadAttachment,
    gallery?: ReadonlyArray<SpaceThreadAttachment>,
    card?: HTMLElement,
  ) => void
}) {
  return attachments.map((attachment) =>
    attachment.document === undefined && attachment.stored !== undefined ? (
      <StoredArtifactCard
        key={attachment.id}
        name={attachment.name}
        stored={attachment.stored}
        onOpen={(card) => onOpen(attachment, undefined, card)}
      />
    ) : (
      <ArtifactCard
        key={attachment.id}
        name={titleOf(attachment.name)}
        {...(attachment.document === undefined
          ? {}
          : { src: attachment.document.src })}
        prepare={artifactDocumentInTheme}
        onOpen={(card) => onOpen(attachment, undefined, card)}
      />
    ),
  )
}
