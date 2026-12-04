import {
  decodePeerMessage,
  PeerFieldsNotUnderstood,
} from "@outer/gate/contracts/peer-wire"
import { decodePeerRequest } from "#outer/gateway/http/request-decode"
import type { GatewayAuthContext } from "@outer/gate"
import { SignedComputerAddressesSchema } from "@outer/gate/contracts/computer-addresses"
import {
  GATEWAY_POINTER_STALE,
  readGatewayPointer,
  SubstrateLeaseService,
} from "@outer/gate/substrate"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Layer, Option, Schema, Result } from "effect"
import {
  answerPeerProtocol,
  askedPeerProtocol,
} from "#outer/fleet/peer-protocol"
import { encodePeerReply } from "#outer/gateway/http/peer-reply"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  answerComputerAddresses,
  holdRefusedComputerAddresses,
  localComputerAddresses,
} from "#outer/computers/computer-address-exchange"
import { answerNetworkOptions } from "#outer/network-options/peer"
import { answerDevicePairingPeer } from "#outer/pairing/device-pairings-on-holder"
import { arrivedEncryptedOrOnMain } from "#outer/gateway/http/fields"
import type { GatewayPairedComputer } from "#outer/gateway/http/types"
import {
  badRequest,
  fieldsNotUnderstoodResponse,
  forbidden,
  jsonResponse,
  notFound,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"

function pairedComputerAuth(
  context: GatewayRouteContext,
): (GatewayAuthContext & { readonly computerId: string }) | null {
  const auth = context.auth
  const computerId = auth?.computerId
  if (!auth || auth.authPrincipal !== "computer_token" || !computerId)
    return null
  return { ...auth, computerId }
}

const decodePointerPublish = decodePeerRequest("computer-pointer.request")

function readPointer(context: GatewayRouteContext) {
  const { options, request } = context
  return Effect.gen(function* () {
    const auth = pairedComputerAuth(context)
    if (!context.auth || context.auth.authPrincipal !== "computer_token") {
      return unauthorized(
        request,
        options,
        "Computer pointer fetch requires computer auth",
      )
    }
    if (!auth) {
      return forbidden(
        request,
        options,
        "The authenticated computer has no computer identity.",
      )
    }
    const lease = yield* Effect.serviceOption(SubstrateLeaseService)
    if (Option.isNone(lease)) return notFound(request, options)
    const pointerRead = yield* readGatewayPointer({
      substrateRoot: lease.value.hold.substrateRoot,
    }).pipe(
      Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
      Effect.match({
        onFailure: (error) => ({ ok: false as const, error }),
        onSuccess: (pointer) => ({ ok: true as const, pointer }),
      }),
    )
    if (!pointerRead.ok) return yield* Effect.fail(pointerRead.error)
    if (!pointerRead.pointer) return notFound(request, options)
    return ok(request, options, { pointer: pointerRead.pointer })
  })
}

function publishPointer(context: GatewayRouteContext) {
  const { options, request } = context
  return Effect.gen(function* () {
    const auth = pairedComputerAuth(context)
    if (!context.auth || context.auth.authPrincipal !== "computer_token") {
      return unauthorized(
        request,
        options,
        "Computer pointer publish requires computer auth",
      )
    }
    if (!auth) {
      return forbidden(
        request,
        options,
        "The authenticated computer has no computer identity.",
      )
    }
    const refusal = yield* answerPeerProtocol({
      database: yield* SqliteGatewayDatabase,
      headers: request.headers,
      asking: auth.computerId,
      answering: (yield* LocalComputerIdentity)
        .current()
        .pipe(Effect.map((computer) => computer.computerId)),
    })
    if (refusal !== null) return jsonResponse(request, options, refusal, 426)
    const publishing = yield* decodePointerPublish(
      yield* readJsonBody(request),
      askedPeerProtocol(request.headers),
    ).pipe(Effect.result)
    if (Result.isFailure(publishing))
      return publishing.failure instanceof PeerFieldsNotUnderstood
        ? fieldsNotUnderstoodResponse(request, options, publishing.failure)
        : yield* Effect.fail(publishing.failure)
    const { pointer: published } = publishing.success
    if (published.computerId !== auth.computerId) {
      return unauthorized(
        request,
        options,
        "Published pointer computer does not match computer token",
      )
    }
    const peerComputerId = auth.computerId
    const repository = yield* OuterComputerPairingRepository
    const paired = yield* repository.getPairedComputerByPeer({
      personId: auth.personId,
      peerComputerId,
    })
    if (!paired) return notFound(request, options)
    const pointer = published
    if (paired.peerPointer && paired.peerPointer.epoch > pointer.epoch) {
      return badRequest(
        request,
        options,
        `${GATEWAY_POINTER_STALE}: existing pointer generation is newer`,
      )
    }
    const updated = yield* repository.updatePairedComputerPointer({
      personId: auth.personId,
      peerComputerId,
      pointer,
      updatedAt: new Date().toISOString(),
    })
    if (!updated) return notFound(request, options)
    return ok(request, options, { pairedComputer: updated, pointer })
  })
}

const decodeAddressesRequest = decodePeerRequest("computer-addresses.request")

function pairedPeer(context: GatewayRouteContext, what: string) {
  const { options, request } = context
  return Effect.gen(function* () {
    const auth = pairedComputerAuth(context)
    if (!auth)
      return {
        refused: unauthorized(
          request,
          options,
          `${what} reaches this computer only from another computer of the person it belongs to.`,
        ),
      } as const
    const refusal = yield* answerPeerProtocol({
      database: yield* SqliteGatewayDatabase,
      headers: request.headers,
      asking: auth.computerId,
      answering: (yield* LocalComputerIdentity)
        .current()
        .pipe(Effect.map((computer) => computer.computerId)),
    })
    const paired =
      yield* (yield* OuterComputerPairingRepository).getPairedComputerByPeer({
        personId: auth.personId,
        peerComputerId: auth.computerId,
      })
    if (refusal !== null)
      return {
        refused: jsonResponse(request, options, refusal, 426),
        apart: paired,
      } as const
    if (!paired) return { refused: notFound(request, options) } as const
    return { paired } as const
  })
}

function holdAddressesAcrossProtocols(
  context: GatewayRouteContext,
  pair: GatewayPairedComputer,
) {
  const { request } = context
  return Effect.gen(function* () {
    const { publish } = yield* decodeAddressesRequest(
      yield* readJsonBody(request),
      askedPeerProtocol(request.headers),
    )
    yield* holdRefusedComputerAddresses({ pair, publish })
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logInfo(
        `${pair.peer.displayName} speaks another peer protocol and the addresses it sent could not be kept.`,
        cause,
      ),
    ),
  )
}

function exchangeAddresses(context: GatewayRouteContext) {
  const { options, request } = context
  return Effect.gen(function* () {
    const checked = yield* pairedPeer(context, "A computer's address list")
    if ("refused" in checked) {
      if (checked.apart)
        yield* holdAddressesAcrossProtocols(context, checked.apart)
      return checked.refused
    }
    const { publish } = yield* decodeAddressesRequest(
      yield* readJsonBody(request),
      askedPeerProtocol(request.headers),
    )
    const answered = yield* answerComputerAddresses({
      pair: checked.paired,
      publish,
    }).pipe(
      Effect.map((reply) => ({ reply }) as const),
      Effect.catchTag("ComputerAddressesRefused", (refused) =>
        Effect.succeed({ refused: refused.message } as const),
      ),
    )
    if ("refused" in answered)
      return forbidden(request, options, answered.refused)
    return ok(
      request,
      options,
      yield* encodePeerReply(
        "computer-addresses.reply",
        answered.reply,
        request.headers,
      ),
    )
  })
}

function signedAddresses(context: GatewayRouteContext) {
  const { options, request } = context
  return Effect.gen(function* () {
    const signed = yield* localComputerAddresses
    return jsonResponse(
      request,
      options,
      yield* Schema.encodeEffect(SignedComputerAddressesSchema)(signed),
      200,
      { "cache-control": "no-store" },
    )
  })
}

const decodeNetworkOptionsRequest = decodePeerMessage("network-options.request")

function networkOptionsFromPeer(context: GatewayRouteContext) {
  const { options, request } = context
  return Effect.gen(function* () {
    const checked = yield* pairedPeer(context, "A network option request")
    if ("refused" in checked) return checked.refused
    if (!arrivedEncryptedOrOnMain(request))
      return badRequest(
        request,
        options,
        "A network option request is only accepted over an encrypted connection or on this computer.",
      )
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeNetworkOptionsRequest(body, askedPeerProtocol(request.headers)),
      ),
      Effect.result,
    )
    if (Result.isFailure(asked))
      return asked.failure instanceof PeerFieldsNotUnderstood
        ? fieldsNotUnderstoodResponse(request, options, asked.failure)
        : badRequest(
            request,
            options,
            "Name the person asking, and the option and change when changing one.",
          )
    return jsonResponse(
      request,
      options,
      yield* encodePeerReply(
        "network-options.reply",
        yield* answerNetworkOptions({
          askingPersonId: checked.paired.personId,
          request: asked.success,
        }),
        request.headers,
      ),
    )
  })
}

const decodeDevicePairingRequest = decodePeerMessage("device-pairing.request")

function devicePairingsFromPeer(context: GatewayRouteContext) {
  const { options, request } = context
  return Effect.gen(function* () {
    const checked = yield* pairedPeer(context, "A device pairing request")
    if ("refused" in checked) return checked.refused
    if (!arrivedEncryptedOrOnMain(request))
      return badRequest(
        request,
        options,
        "A device pairing request is only accepted over an encrypted connection or on this computer.",
      )
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeDevicePairingRequest(body, askedPeerProtocol(request.headers)),
      ),
      Effect.result,
    )
    if (Result.isFailure(asked))
      return asked.failure instanceof PeerFieldsNotUnderstood
        ? fieldsNotUnderstoodResponse(request, options, asked.failure)
        : badRequest(
            request,
            options,
            "Name the person asking, and the code to make or the pairing to read.",
          )
    return jsonResponse(
      request,
      options,
      yield* encodePeerReply(
        "device-pairing.reply",
        yield* answerDevicePairingPeer({
          askingPersonId: checked.paired.personId,
          askingComputerId: checked.paired.peer.computerId,
          request: asked.success,
        }),
        request.headers,
      ),
    )
  })
}

export const computerPointerNonApiRoutes = {
  "computers.pointer.get": readPointer,
  "computers.pointer.put": publishPointer,
  "computers.pointer.post": publishPointer,
  "computers.addresses": exchangeAddresses,
  "computers.addresses.signed": signedAddresses,
  "computers.networkOptions": networkOptionsFromPeer,
  "computers.devicePairings": devicePairingsFromPeer,
} satisfies GatewayNonApiHandlers
