import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { LEAD_WRITE_SCHEMA } from "@outer/gate/contracts/lead"
import {
  PAGED_VOLUME_SERVICE,
  VOLUME_CONTROL_SERVICE,
  LeadComputerServicesValueSchema,
  leadComputerServicesKey,
} from "@outer/gate/contracts/lead-computer-services"
import type { SpaceFolderId } from "@outer/gate/contracts/space-folders"
import {
  SpaceResourceFailureSchema,
  type SpaceResourceFailure,
} from "@outer/gate/contracts/space-resources"
import { digest } from "@outermachines/volume"
import { VOLUME_FOLDER_PROVIDER_PROTOCOL_VERSION } from "@outer/gate/contracts/folder-kind-provider"
import { checkVolumeControlPeer } from "#outer/folders/volume-control-peer"
import { askComputerService } from "#outer/fleet/computer-services"
import {
  Clock,
  Duration,
  Effect,
  Option,
  Result,
  Schedule,
  Schema,
} from "effect"
import * as Base64 from "effect/encoding/Base64"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import { LeadConnections } from "#outer/lead/lead-connections"
import { LeadFeedMembers } from "#outer/lead/lead-feed-members"
import { resourceFailure } from "#outer/spaces/resource-failure"

const unavailable = resourceFailure(
  "unavailable",
  "The Volume catalog could not be reached. Reconnect before continuing.",
)
const mismatch: SpaceResourceFailure = {
  _tag: "SpaceResourceFailure",
  code: "identity_mismatch",
  next: "stop",
  message: "A Volume page did not match the requested revision.",
}
const maxPageBytes = 120000
const decode = Schema.decodeUnknownOption(
  Schema.Struct({
    format: Schema.Literal("volume-page.v1"),
    payload: Schema.String.check(Schema.isMaxLength(160000)),
  }),
  { onExcessProperty: "error" },
)
const decodeServices = Schema.decodeUnknownOption(
  LeadComputerServicesValueSchema,
)

export function volumePages(
  actor: ContextIdentityRef,
  folderId: SpaceFolderId,
  control = false,
) {
  return Effect.gen(function* () {
    if (!/^volume:[a-z0-9-]{16,80}$/u.test(folderId))
      return yield* Effect.fail(mismatch)
    const clients = yield* LeadClients
    const signer = yield* LeadSigner
    const connections = yield* LeadConnections
    const membership = yield* LeadFeedMembers
    const pairing = yield* OuterComputerPairingRepository
    const lead = clients.of(actor)
    const here = yield* clients.computer.pipe(
      Effect.mapError(() => unavailable),
    )
    const supported = Effect.gen(function* () {
      const view = yield* connections.view(actor)
      if (
        view.state !== "leading" &&
        !(view.state === "following" && view.caughtUp)
      )
        return yield* Effect.fail(unavailable)
      const paired = yield* pairing.listActivePairedComputers({
        personId: actor.contextIdentityId,
      })
      const live = yield* membership.now(actor)
      const present = yield* connections.present(actor)
      const online = new Set(present.map(({ computer }) => computer))
      const peers = new Set([
        ...live.live.keys(),
        ...paired.map(({ peer }) => peer.computerId),
        ...online,
      ])
      if (view.state === "following") {
        const coordinator = yield* connections.followsNow(actor)
        if (!coordinator) return yield* Effect.fail(unavailable)
        peers.add(coordinator)
        online.add(coordinator)
      }
      peers.delete(here)
      const all = Array.from(peers, leadComputerServicesKey)
      for (let n = 0; n < all.length; n += 32) {
        const keys = all.slice(n, n + 32)
        const answer = yield* lead.read({ keys }, "currentIfConnected")
        if (answer.outcome !== "read") return yield* Effect.fail(unavailable)
        for (const key of keys) {
          const services = decodeServices(
            answer.objects.find((object) => object.key === key)?.value,
          )
          if (
            Option.isNone(services) ||
            !services.value.services.includes(PAGED_VOLUME_SERVICE) ||
            (control &&
              !services.value.services.includes(VOLUME_CONTROL_SERVICE))
          )
            return false
        }
      }
      for (const peer of online) {
        if (peer === here) continue
        if (control) yield* checkVolumeControlPeer(actor, peer)
        const support = yield* askComputerService({
          personId: actor.contextIdentityId,
          computerId: peer,
          computerName: peer,
          service: PAGED_VOLUME_SERVICE,
          name: "volume-provider.request",
          value: {
            kind: "support",
            version: VOLUME_FOLDER_PROVIDER_PROTOCOL_VERSION,
          },
          within: Duration.seconds(5),
          changes: false,
          what: "Checking Volume readers",
          cannot: "verify paged storage support",
        }).pipe(
          Effect.catch((error) =>
            error.older ? Effect.succeed(null) : Effect.fail(unavailable),
          ),
        )
        if (support?.kind !== "supported") return false
      }
      return true
    }).pipe(
      Effect.mapError((error) =>
        Schema.is(SpaceResourceFailureSchema)(error) ? error : unavailable,
      ),
      Effect.retry({
        while: (failure) => failure.code === "unavailable",
        schedule: Schedule.exponential("100 millis").pipe(
          Schedule.upTo({ times: 3, duration: "2 seconds" }),
        ),
      }),
    )
    const keyFor = (id: string) =>
      "volume-page/" + folderId + "/p" + id.slice(7)
    const read = (id: string) =>
      Effect.gen(function* () {
        if (!/^sha256:[a-f0-9]{64}$/u.test(id))
          return yield* Effect.fail(mismatch)
        const key = keyFor(id)
        const answer = yield* lead
          .read({ keys: [key] })
          .pipe(Effect.mapError(() => unavailable))
        if (answer.outcome !== "read") return yield* Effect.fail(unavailable)
        const object = answer.objects.find((item) => item.key === key)
        if (!object || !object.version || !object.value)
          return yield* Effect.fail(unavailable)
        const decoded = decode(object.value)
        if (Option.isNone(decoded)) return yield* Effect.fail(mismatch)
        const bytes = Base64.decodeString(decoded.value.payload)
        if (
          Result.isFailure(bytes) ||
          Base64.encode(bytes.success) !== decoded.value.payload ||
          digest(bytes.success) !== id
        )
          return yield* Effect.fail(mismatch)
        return bytes.success
      })
    const put = (id: string, data: string) =>
      Effect.gen(function* () {
        const encoded = new TextEncoder().encode(data)
        if (encoded.byteLength > maxPageBytes || digest(encoded) !== id)
          return yield* Effect.fail(mismatch)
        const write = yield* signer
          .write({
            schema: LEAD_WRITE_SCHEMA,
            author: here,
            owner: actor,
            key: keyFor(id),
            expected: null,
            value: {
              format: "volume-page.v1",
              payload: Base64.encode(encoded),
            },
            content: [],
            writtenAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
          })
          .pipe(Effect.mapError(() => unavailable))
        const answer = yield* lead
          .write({ write })
          .pipe(Effect.mapError(() => unavailable))
        if (
          answer.outcome === "written" &&
          answer.version === write.id &&
          answer.revision > 0
        )
          return yield* Effect.void
        if (answer.outcome === "written" || answer.reason !== "version_moved")
          return yield* Effect.fail(unavailable)
        if ((yield* read(id)) !== data) return yield* Effect.fail(mismatch)
        return yield* Effect.void
      })
    return { supported, read, put }
  })
}
