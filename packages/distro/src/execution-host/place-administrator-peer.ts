import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  PLACE_ADMINISTRATOR_PEER_PATH,
  PLACE_ADMINISTRATOR_SCHEMA_VERSION,
} from "@outer/gate/contracts/space-messages"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Data, Effect, Option, Redacted, Schema } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { pairedComputerOf } from "#outer/fleet/computer-peer-request"
import {
  atAgreedPeerProtocol,
  askPeerProtocol,
  heardPeerProtocol,
  peerProtocolHeaders,
  peerProtocolRefusalSentence,
  peerProtocolRefusedInCause,
} from "#outer/fleet/peer-protocol"
import { PeerDial } from "#outer/fleet/peer-dial"
import { namingComputer } from "#outer/computers/computer-wording"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ComputerKeyService } from "#outer/computers/computer-key"
import {
  decodePeerMessageText,
  encodePeerMessage,
} from "@outer/gate/contracts/peer-wire"

export class PlaceAdministratorPeerError extends Data.TaggedError(
  "PlaceAdministratorPeerError",
)<{ readonly message: string }> {}

const refused = (message: string) =>
  new PlaceAdministratorPeerError({ message })

const decodeReply = decodePeerMessageText("place-administrator.reply")
const decodeRefusal = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ data: Schema.Struct({ message: Schema.String }) }),
  ),
)

export function forwardPlaceAdministratorPassword(input: {
  readonly person: ContextIdentityRef
  readonly computerId: string
  readonly computerName: string
  readonly placeId: string
  readonly password: Redacted.Redacted
}) {
  return Effect.gen(function* () {
    const pair = yield* pairedComputerOf({
      personId: input.person.contextIdentityId,
      computerId: input.computerId,
    })
    if (Option.isNone(pair))
      return yield* refused(
        `Only the person whose computer ${input.computerName} is can enter its administrator password, from another of their own computers.`,
      )
    const peerDial = yield* PeerDial
    if (!peerDial.known(pair.value))
      return yield* refused(
        `This computer knows no address for ${input.computerName}, so it cannot pass the password on.`,
      )
    const computerKey = yield* Effect.serviceOption(ComputerKeyService)
    if (Option.isNone(computerKey))
      return yield* refused(
        `This computer cannot sign a request to ${input.computerName}.`,
      )
    const authorization = yield* computerKey.value
      .authorization(pair.value)
      .pipe(
        Effect.mapError(() =>
          refused(
            `This computer could not sign its request to ${input.computerName}.`,
          ),
        ),
      )
    const database = yield* SqliteGatewayDatabase
    const local = yield* (yield* LocalComputerIdentity).current()
    yield* askPeerProtocol({
      database,
      peerComputerId: input.computerId,
      localComputerId: local.computerId,
    })
    return yield* atAgreedPeerProtocol(database, input.computerId, (agreed) =>
      Effect.gen(function* () {
        const body = JSON.stringify(
          yield* encodePeerMessage("place-administrator.request")(
            {
              schemaVersion: PLACE_ADMINISTRATOR_SCHEMA_VERSION,
              person: input.person,
              placeId: input.placeId,
              password: Redacted.value(input.password),
            },
            agreed,
          ),
        )
        const http = yield* HttpClient.HttpClient
        const response = yield* peerDial
          .execute(
            http,
            pair.value,
            HttpClientRequest.post(PLACE_ADMINISTRATOR_PEER_PATH, {
              headers: {
                ...peerProtocolHeaders(agreed),
                authorization,
                "content-type": "application/json",
                "accept-encoding": "identity",
              },
            }).pipe(HttpClientRequest.bodyText(body, "application/json")),
          )
          .pipe(
            Effect.provideService(FetchHttpClient.RequestInit, {
              redirect: "manual",
              credentials: "omit",
              cache: "no-store",
            }),
            Effect.timeout("20 seconds"),
          )
        const text = yield* response.text
        yield* heardPeerProtocol({
          database,
          peerComputerId: input.computerId,
          status: response.status,
          headers: response.headers,
          body: Effect.succeed(text),
        })
        if (response.status !== 200)
          return yield* refused(
            yield* decodeRefusal(text).pipe(
              Effect.map((refusal) =>
                namingComputer(refusal.data.message, input.computerName),
              ),
              Effect.orElseSucceed(
                () =>
                  `${input.computerName} answered ${response.status}, so the password was not used.`,
              ),
            ),
          )
        const reply = yield* decodeReply(text, agreed)
        if (reply.kind === "refused")
          return yield* refused(
            namingComputer(reply.message, input.computerName),
          )
        return yield* Effect.void
      }),
    )
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.mapError((cause) => {
      if (cause instanceof PlaceAdministratorPeerError) return cause
      const protocol = peerProtocolRefusedInCause(cause)
      return Option.isSome(protocol)
        ? refused(
            peerProtocolRefusalSentence(protocol.value, {
              computerId: input.computerId,
              name: input.computerName,
            }),
          )
        : refused(
            `${input.computerName} could not be reached to pass the password on; try again once it is on and connected.`,
          )
    }),
  )
}
