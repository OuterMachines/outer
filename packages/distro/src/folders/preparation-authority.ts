import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  createFolderPreparationAuthority,
  folderPreparationContentDigest,
} from "@outer/invocation-kernel/folder-authority-snapshot-profile"
import { Effect, Schema } from "effect"
import type { SpaceRuntimeContext } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"

const PreparationConfigurationSchema = Schema.Struct({
  executionProfile: Schema.optional(Schema.Never),
})

type FolderPreparationContext = {
  readonly key: SpaceRuntimeContext["key"]
  readonly space: { readonly space: { readonly manifest: GatewayUnknownValue } }
}

export function captureFolderPreparationAuthority(
  runtimeContext: FolderPreparationContext,
) {
  return Effect.gen(function* () {
    const manifest = runtimeContext.space.space.manifest
    yield* Schema.decodeUnknownEffect(PreparationConfigurationSchema, {
      onExcessProperty: "ignore",
    })(manifest)
    return yield* createFolderPreparationAuthority({
      personId: runtimeContext.key.personId,
      spaceId: runtimeContext.key.spaceId,
      runtimeGraphFingerprint:
        runtimeContext.key.runtimeGraphRevision.fingerprint,
      spaceProjectionRevision:
        runtimeContext.key.runtimeGraphRevision.spaceProjectionRevision,
      configurationDigest: yield* folderPreparationContentDigest(manifest),
      recipes: [],
    })
  })
}
