import { useResource } from "@outer/constellation/react-dom"
import { ArtifactCard, ArtifactViewer } from "@outer/ui-react"
import { artifactDocumentInTheme } from "@outer/gate/contracts/artifact"
import type { SpaceThreadAttachment } from "#internal/space-thread-contract"
import { SpaceThreadMessageFileResource } from "#internal/space-thread"

const titleOf = (name: string) => name.replace(/\.html$/u, "")

function StoredArtifactViewerHost({
  name,
  stored,
  onClose,
  origin,
}: {
  readonly name: string
  readonly stored: NonNullable<SpaceThreadAttachment["stored"]>
  readonly onClose: () => void
  readonly origin?: HTMLElement
}) {
  const file = useResource(SpaceThreadMessageFileResource, {
    taskId: stored.taskId,
    sha256: stored.sha256,
  })
  const ready = file.status === "ready" || file.status === "refreshing"
  return (
    <ArtifactViewer
      name={titleOf(name)}
      {...(ready ? { src: file.value.src } : {})}
      prepare={artifactDocumentInTheme}
      downloadName={name}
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
  onClose,
  origin,
}: {
  readonly attachment: SpaceThreadAttachment
  readonly onClose: () => void
  readonly origin?: HTMLElement
}) {
  return attachment.document === undefined &&
    attachment.stored !== undefined ? (
    <StoredArtifactViewerHost
      name={attachment.name}
      stored={attachment.stored}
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
      downloadName={attachment.name}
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
