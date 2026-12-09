import type {
  CopyMergeCommand,
  FolderMergeCommand,
} from "@outer/gate/contracts/journal-command-kinds"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Schema } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"

function commandIdentity(prefix: string, domain: string, canonical: string) {
  return durableIdentityDigest(domain, [canonical]).pipe(
    Effect.map((digest) => `${prefix}:sha256:${digest}`),
  )
}

export function folderMergeCommandId(
  input: Omit<FolderMergeCommand, "schemaVersion" | "commandId">,
) {
  return commandIdentity(
    "folder-merge",
    "outer.folder-merge-command.v1",
    canonicalJson({
      owner: input.owner,
      spaceId: input.spaceId,
      taskId: input.taskId,
      requester: input.requester.computerId,
      holder: input.holder.computerId,
      changes: input.changes,
      preview: input.preview,
      options: input.options,
      resolutions: input.resolutions,
      attempt: input.attempt,
    }),
  )
}

export function copyMergeCommandId(
  input: Omit<CopyMergeCommand, "schemaVersion" | "commandId">,
) {
  return commandIdentity(
    "copy-merge",
    "outer.copy-merge-command.v1",
    canonicalJson({
      owner: input.owner,
      spaceId: input.spaceId,
      taskId: input.taskId,
      requester: input.requester.computerId,
      holder: input.holder.computerId,
      requestedBy: input.requestedBy,
      action: input.action,
      paths: input.paths,
      preview: input.preview,
      options: input.options,
      resolutions: input.resolutions,
      attempt: input.attempt,
    }),
  )
}

export function asCommandPayload<A, I>(schema: Schema.Codec<A, I>, value: A) {
  return Schema.encodeEffect(schema)(value).pipe(
    Effect.flatMap((encoded) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))(
        JSON.stringify(encoded),
      ),
    ),
  )
}
