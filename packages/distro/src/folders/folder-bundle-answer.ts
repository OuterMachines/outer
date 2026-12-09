import type { PeerWireType } from "@outer/gate/contracts/peer-wire"
import { Effect, Option } from "effect"
import * as Base64 from "effect/encoding/Base64"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { BUNDLE_PIECE_BYTES } from "#outer/folders/folder-content-sources"
import { LeadMembers } from "#outer/lead/lead-members"

const unavailable = { kind: "unavailable" } as const

export const answerFolderBundle = (
  personId: string,
  computer: string,
  request: PeerWireType<"folder-bundle.request">,
) =>
  Effect.gen(function* () {
    const repository = yield* SpaceFolderRepository
    const owner = yield* repository.ownerForFolder(request.folderId)
    if (
      owner.kind !== "context_identity" ||
      owner.contextIdentityId !== personId
    )
      return unavailable
    const members = yield* LeadMembers
    const member = yield* members.keyOf({ owner, computer })
    if (Option.isNone(member)) return unavailable
    const folder = yield* repository.get(owner, request.folderId)
    if (folder.spaceId !== request.spaceId || folder.status !== "active")
      return unavailable
    const runtime = yield* SpaceFolderRuntimeService
    const bundle = yield* runtime.exportVersionBundle(request)
    if (request.offset > bundle.byteLength) return unavailable
    const bytes = yield* runtime.bundles.readChunk({
      contentDigest: bundle.contentDigest,
      offset: request.offset,
      maxBytes: BUNDLE_PIECE_BYTES,
    })
    const current = yield* members.keyOf({ owner, computer })
    if (
      Option.isNone(current) ||
      current.value.keyId !== member.value.keyId ||
      current.value.publicKeyMultibase !== member.value.publicKeyMultibase
    )
      return unavailable
    return { kind: "piece", ...bundle, data: Base64.encode(bytes) } as const
  }).pipe(
    Effect.catch((cause) =>
      Effect.logInfo("This computer could not send a Folder version.", {
        folderId: request.folderId,
        versionId: request.versionId,
        cause: cause.message,
      }).pipe(Effect.as(unavailable)),
    ),
  )
