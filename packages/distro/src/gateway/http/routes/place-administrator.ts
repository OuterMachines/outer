import { decodePeerMessage } from "@outer/gate/contracts/peer-wire"
import { peerReplyForOlder } from "#outer/gateway/http/peer-reply"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { PlaceAdministratorPeerReplySchema } from "@outer/gate/contracts/space-messages"
import { ComputerAuthContextSchema } from "@outer/gate/contracts/users-auth"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Redacted, Schema } from "effect"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import {
  answerPeerProtocol,
  askedPeerProtocol,
} from "#outer/fleet/peer-protocol"
import { arrivedEncryptedOrOnMain } from "#outer/gateway/http/fields"
import {
  badRequest,
  jsonResponse,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"

const decodeRequest = decodePeerMessage("place-administrator.request")

const reply = (
  context: GatewayRouteContext,
  answer: typeof PlaceAdministratorPeerReplySchema.Type,
) =>
  jsonResponse(
    context.request,
    context.options,
    peerReplyForOlder(
      "place-administrator.reply",
      answer,
      context.request.headers,
    ),
  )

function enterAdministratorPassword(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const auth = yield* Schema.decodeUnknownEffect(ComputerAuthContextSchema)(
      context.auth,
    ).pipe(Effect.option)
    if (Option.isNone(auth))
      return unauthorized(
        request,
        options,
        "An administrator password reaches this computer only from another computer of the person it belongs to.",
      )
    const refusal = yield* answerPeerProtocol({
      database: yield* SqliteGatewayDatabase,
      headers: request.headers,
      asking: auth.value.computerId,
      answering: (yield* LocalComputerIdentity)
        .current()
        .pipe(Effect.map((computer) => computer.computerId)),
    })
    if (refusal !== null) return jsonResponse(request, options, refusal, 426)
    if (!arrivedEncryptedOrOnMain(request))
      return badRequest(
        request,
        options,
        "An administrator password is only accepted over an encrypted connection or on this computer.",
      )
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeRequest(body, askedPeerProtocol(request.headers)),
      ),
      Effect.option,
    )
    if (Option.isNone(asked))
      return badRequest(
        request,
        options,
        "Name the person, the place and this computer's administrator password.",
      )
    const attachments = yield* SpacePlaceAttachments
    const owner = yield* attachments.hostOwner
    if (
      owner === null ||
      owner.contextIdentityId !== auth.value.personId ||
      !ownerPrincipalRefsEqual(owner, asked.value.person)
    )
      return reply(context, {
        kind: "refused",
        message:
          "Only the person whose computer this is can enter its administrator password.",
      })
    return yield* attachments.provisioning
      .administratorPassword({
        placeId: asked.value.placeId,
        password: Redacted.make(asked.value.password),
      })
      .pipe(
        Effect.map(() => reply(context, { kind: "accepted" })),
        Effect.catchTag("PlaceProvisioningError", (error) =>
          Effect.succeed(
            reply(context, { kind: "refused", message: error.message }),
          ),
        ),
      )
  })
}

export const placeAdministratorNonApiRoutes = {
  "computers.placeAdministrator": enterAdministratorPassword,
} satisfies GatewayNonApiHandlers
