import {
  decodePeerMessage,
  PeerFieldsNotUnderstood,
} from "@outer/gate/contracts/peer-wire"
import { askedPeerProtocol } from "#outer/fleet/peer-protocol"
import { encodePeerReply } from "#outer/gateway/http/peer-reply"
import {
  type DeclaredRootPeerReply,
  DeclaredRootPeerRequestSchema,
} from "@outer/gate/contracts/admit-submission"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Result, Schema } from "effect"
import { peerAuthenticated } from "#outer/gateway/http/routes/computer-setup"
import {
  badRequest,
  fieldsNotUnderstoodResponse,
  jsonResponse,
  readJsonBody,
} from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import { AdmitSubmissionCommandService } from "#outer/roots/admit-submission-command"
import { spaceDeclarationsAuthorityRef } from "#outer/spaces/declared-root"
import { spaceOwnerOf, spaceStanding } from "#outer/spaces/space-standing"
import * as Crypto from "@outer/utils/crypto"

const decodeDeclaredRoot = decodePeerMessage("declared-root.request")

const refusedWith = (code: string, message: string): DeclaredRootPeerReply => ({
  kind: "refused",
  code,
  message,
})

function declaredRootFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A declared root")
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeDeclaredRoot(body, askedPeerProtocol(request.headers)),
      ),
      Effect.result,
    )
    if (Result.isFailure(asked))
      return asked.failure instanceof PeerFieldsNotUnderstood
        ? fieldsNotUnderstoodResponse(request, options, asked.failure)
        : badRequest(
            request,
            options,
            "Send the Space, the person the root acts for, its admission command and its declaration.",
          )
    const { spaceId, actor } = asked.success
    const database = yield* SqliteGatewayDatabase
    const owner = yield* spaceOwnerOf(database, spaceId)
    const standing =
      owner === undefined || actor === owner.id
        ? true
        : (yield* spaceStanding(database, {
            spaceId,
            contextIdentityId: actor,
          })) !== null
    const answer = (reply: DeclaredRootPeerReply) =>
      encodePeerReply("declared-root.reply", reply, request.headers).pipe(
        Effect.map((encoded) => jsonResponse(request, options, encoded)),
      )
    if (
      owner === undefined ||
      owner.kind !== "context_identity" ||
      owner.id !== checked.auth.personId
    )
      return yield* answer(
        refusedWith(
          "refused",
          `Space ${spaceId} is not one this computer holds for the person whose computer sent the root.`,
        ),
      )
    if (!standing)
      return yield* answer(
        refusedWith(
          "refused",
          `The person the root acts for no longer stands in Space ${spaceId}.`,
        ),
      )
    const admitted = yield* (yield* AdmitSubmissionCommandService)
      .acceptDeclared({
        command: yield* Schema.encodeEffect(
          DeclaredRootPeerRequestSchema.fields.command,
        )(asked.success.command),
        declaration: asked.success.declaration,
        authority: {
          ownerPrincipal: {
            kind: "context_identity",
            contextIdentityId: owner.id,
          },
          actingPrincipal: {
            kind: "context_identity",
            contextIdentityId: actor,
          },
          source:
            actor === owner.id ? "local_auth_context" : "space_membership",
          authorityRef: spaceDeclarationsAuthorityRef(spaceId),
        },
      })
      .pipe(
        Effect.provideService(Crypto.Crypto, yield* Crypto.Crypto),
        Effect.result,
      )
    if (Result.isSuccess(admitted))
      yield* Effect.logInfo(
        "This computer, the Space's manager computer, admitted a root the Space declares, for the computer that holds the Space's folder.",
        { spaceId, taskId: admitted.success.taskRef.taskId },
      )
    return yield* answer(
      Result.isSuccess(admitted)
        ? { kind: "admitted", taskId: admitted.success.taskRef.taskId }
        : refusedWith("refused", admitted.failure.message),
    )
  })
}

export const declaredRootPeerNonApiRoutes = {
  "computers.declaredRoot": declaredRootFromPeer,
} satisfies GatewayNonApiHandlers
