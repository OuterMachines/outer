import { SpaceFolderError } from "@outer/gate/contracts/space-folders"
import type {
  FolderContentRef,
  FolderContentStore,
} from "@outer/services/folder-content"
import { Context, Effect, type Option } from "effect"

export const BUNDLE_PIECE_BYTES = 1_048_576

type FolderContentInto = Pick<
  FolderContentStore,
  "has" | "receive" | "receiveWhole"
>

export type FolderTreeEdit = {
  readonly contentDigest: string
  readonly baseDigest: string
  readonly edits: Uint8Array
}

type FolderTreeRebuild = (edit: FolderTreeEdit) => Effect.Effect<boolean>

type FolderContentVersion = {
  readonly spaceId: string
  readonly folderId: string
  readonly manifestAddress: string
  readonly preferPairId: string | null
  readonly into: FolderContentInto & {
    readonly rebuildTree: FolderTreeRebuild
  }
}

type FolderContentObject = {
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

export type FolderContentBundleStep = FolderContentRef & {
  readonly versionId: string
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
    readonly bundleChain?: (
      input: FolderContentBundle,
    ) => Effect.Effect<
      Option.Option<ReadonlyArray<FolderContentBundleStep>>,
      SpaceFolderError
    >
  }
>()("@outer/distro/FolderContentSources") {}
