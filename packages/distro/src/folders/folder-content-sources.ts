import type { FleetFactEnvelope } from "@outer/gate/contracts/fleet-fact"
import { SpaceFolderError } from "@outer/gate/contracts/space-folders"
import type {
  FolderContentRef,
  FolderContentStore,
} from "@outer/services/folder-content"
import { Context, Effect, type Option } from "effect"

export type FolderContentInto = Pick<
  FolderContentStore,
  "has" | "receive" | "receiveWhole"
>

export type FolderTreeEdit = {
  readonly contentDigest: string
  readonly baseDigest: string
  readonly edits: Uint8Array
}

export type FolderTreeRebuild = (edit: FolderTreeEdit) => Effect.Effect<boolean>

export type FolderContentVersion = {
  readonly spaceId: string
  readonly folderId: string
  readonly manifestAddress: string
  readonly preferPairId: string | null
  readonly into: FolderContentInto & {
    readonly rebuildTree: FolderTreeRebuild
  }
}

export type FolderContentObject = {
  readonly contentDigest: string
  readonly byteLength: number | null
}

type FolderContentBundle = {
  readonly spaceId: string
  readonly folderId: string
  readonly versionId: string
  readonly heldVersionId: string | null
  readonly preferPairId: string | null
  readonly into: FolderContentInto
}

export class FolderContentSources extends Context.Service<
  FolderContentSources,
  {
    readonly open: (input: FolderContentVersion) => Effect.Effect<
      {
        readonly fetch: (
          objects: ReadonlyArray<FolderContentObject>,
        ) => Effect.Effect<void, SpaceFolderError>
        readonly difference: (
          heldManifestAddress: string,
        ) => Effect.Effect<Option.Option<ReadonlySet<string>>, SpaceFolderError>
      },
      SpaceFolderError
    >
    readonly bundle: (
      input: FolderContentBundle,
    ) => Effect.Effect<FolderContentRef, SpaceFolderError>
  }
>()("@outer/distro/FolderContentSources") {}

export const contentUnavailable = (message: string, cause?: unknown) =>
  new SpaceFolderError({
    code: "provider_unavailable",
    message,
    ...(cause === undefined ? {} : { cause }),
  })

export const CarriedFolderEntry = Context.Reference<FleetFactEnvelope | null>(
  "@outer/distro/CarriedFolderEntry",
  { defaultValue: () => null },
)
