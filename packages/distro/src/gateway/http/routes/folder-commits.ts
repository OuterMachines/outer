import { FolderCommitsPeerRequestSchema } from "@outer/gate/contracts/folder-commits"
import { decodePeerMessage } from "@outer/gate/contracts/peer-wire"
import { Clock, Effect, Option } from "effect"
import { FolderCommits } from "#outer/commits/folder-commits"
import { askedPeerProtocol } from "#outer/fleet/peer-protocol"
import { lawEntitles } from "#outer/fleet/seat-law"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { encodePeerReply } from "#outer/gateway/http/peer-reply"
import {
  badRequest,
  jsonResponse,
  readJsonBody,
} from "#outer/gateway/http/responses"
import { peerAuthenticated } from "#outer/gateway/http/routes/computer-setup"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import { SpaceRepository } from "#outer/spaces/space-repository"

const decodeRequest = decodePeerMessage("folder-commits.request")

const commitsHere = (input: {
  readonly computerId: string
  readonly personId: string
  readonly folderId: typeof FolderCommitsPeerRequestSchema.Type.folderId
}) =>
  Effect.gen(function* () {
    const folders = yield* SpaceFolderRepository
    const owner = yield* folders.ownerForFolder(input.folderId)
    const seat = yield* folders.folderHeadSeat(input.folderId)
    if (
      !lawEntitles({
        family: "folder",
        law: yield* (yield* SpaceRepository).loadCurrentLaw(seat.spaceId),
        computerId: input.computerId,
        owner,
        at: new Date(yield* Clock.currentTimeMillis).toISOString(),
      })
    )
      return {
        kind: "refused",
        message:
          "This computer is not one the Space's law lets read this folder.",
      } as const
    const commits = yield* (yield* FolderCommits).settingsHere(
      input.folderId,
      input.personId,
    )
    return Option.isNone(commits)
      ? ({ kind: "not_held" } as const)
      : ({ kind: "read", commits: commits.value } as const)
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "What a folder says about commits made in it was not read for the computer that asked.",
        { folderId: input.folderId, cause },
      ).pipe(
        Effect.as({
          kind: "refused",
          message: "This computer could not read the folder.",
        } as const),
      ),
    ),
  )

function folderCommitsForPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A folder's commits")
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeRequest(body, askedPeerProtocol(request.headers)),
      ),
      Effect.option,
    )
    if (Option.isNone(asked))
      return badRequest(request, options, "Name the folder's Folder.")
    const reply = yield* commitsHere({
      computerId: checked.auth.computerId,
      personId: checked.auth.personId,
      folderId: asked.value.folderId,
    })
    return jsonResponse(
      request,
      options,
      yield* encodePeerReply("folder-commits.reply", reply, request.headers),
    )
  })
}

export const folderCommitsNonApiRoutes = {
  "computers.folderCommits": folderCommitsForPeer,
} satisfies GatewayNonApiHandlers
