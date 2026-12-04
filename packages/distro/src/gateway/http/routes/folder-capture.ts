import { decodePeerMessage } from "@outer/gate/contracts/peer-wire"
import { askedPeerProtocol } from "#outer/fleet/peer-protocol"
import { encodePeerReply } from "#outer/gateway/http/peer-reply"
import { FolderCapturePeerRequestSchema } from "@outer/gate/contracts/space-folders"
import { Clock, Effect, Fiber, Option, Stream } from "effect"
import { HttpServerResponse } from "effect/http"
import { lawEntitles } from "#outer/fleet/seat-law"
import { peerAuthenticated } from "#outer/gateway/http/routes/computer-setup"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import {
  badRequest,
  headersFor,
  readJsonBody,
} from "#outer/gateway/http/responses"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { SpaceRepository } from "#outer/spaces/space-repository"

const decodeRequest = decodePeerMessage("folder-capture.request")
const encoder = new TextEncoder()
const STARTED = encoder.encode(" ")

const capturedHere = (input: {
  readonly computerId: string
  readonly folderId: typeof FolderCapturePeerRequestSchema.Type.folderId
  readonly runtime: SpaceFolderRuntimeService["Service"]
  readonly folders: SpaceFolderRepository["Service"]
  readonly spaceRepository: SpaceRepository["Service"]
}) =>
  Effect.gen(function* () {
    const { runtime, folders, spaceRepository } = input
    if ((yield* runtime.folderOnThisComputer(input.folderId)) === null)
      return { kind: "not_held" } as const
    const owner = yield* folders.ownerForFolder(input.folderId)
    const seat = yield* folders.folderHeadSeat(input.folderId)
    if (
      !lawEntitles({
        family: "folder",
        law: yield* spaceRepository.loadCurrentLaw(seat.spaceId),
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
    const outcome = yield* runtime.captureForAskingComputer(input.folderId)
    if (outcome === "missing")
      return {
        kind: "refused",
        message: "The folder is not on this computer's disk now.",
      } as const
    return {
      kind: "captured",
      headOrdinal: (yield* folders.head(owner, input.folderId)).ref.ordinal,
    } as const
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "A folder was not recorded for the computer that asked.",
        {
          folderId: input.folderId,
          cause,
        },
      ).pipe(
        Effect.as({
          kind: "refused",
          message: "This computer could not record the folder.",
        } as const),
      ),
    ),
  )

function captureFolderForPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A folder capture")
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeRequest(body, askedPeerProtocol(request.headers)),
      ),
      Effect.option,
    )
    if (Option.isNone(asked))
      return badRequest(request, options, "Name the folder's Folder.")
    const running = yield* capturedHere({
      computerId: checked.auth.computerId,
      folderId: asked.value.folderId,
      runtime: yield* SpaceFolderRuntimeService,
      folders: yield* SpaceFolderRepository,
      spaceRepository: yield* SpaceRepository,
    }).pipe(
      Effect.flatMap((reply) =>
        encodePeerReply("folder-capture.reply", reply, request.headers),
      ),
      Effect.map((reply) => encoder.encode(JSON.stringify(reply))),
      Effect.forkDetach,
    )
    return HttpServerResponse.stream(
      Stream.concat(
        Stream.succeed(STARTED),
        Stream.fromEffect(Fiber.join(running)),
      ),
      {
        contentType: "application/json",
        headers: headersFor(request, options),
      },
    )
  })
}

export const folderCaptureNonApiRoutes = {
  "computers.folderCapture": captureFolderForPeer,
} satisfies GatewayNonApiHandlers
