import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Ref, Stream } from "effect"
import { announceOfferedPlacesChanged } from "#outer/execution-host/offered-places-announcement"
import { PlaceRegistry } from "#outer/execution-host/registry"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import {
  accountGenerations,
  accountsChangedFor,
  accountsChangedSince,
  openAccountChanges,
} from "#outer/plugins/account-changes"

export const startAccountChangeAnnouncements = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const registry = yield* PlaceRegistry
  const attachments = yield* SpacePlaceAttachments
  const changes = yield* openAccountChanges(database)
  const seen = yield* Ref.make(accountGenerations(database))
  const reoffer = Effect.gen(function* () {
    const now = accountGenerations(database)
    const changed = accountsChangedSince(yield* Ref.getAndSet(seen, now), now)
    const offering = (yield* registry.list).filter(
      (registration) =>
        registration.executionScope !== "control_plane" &&
        accountsChangedFor(changed, registration.pluginId),
    )
    const provisioned = (yield* attachments.provisioning.provisioners).some(
      (provisioner) =>
        provisioner.credential !== undefined &&
        accountsChangedFor(changed, provisioner.credential.providerId),
    )
    if (offering.length === 0 && !provisioned) return
    yield* announceOfferedPlacesChanged
    if (provisioned) yield* attachments.provisioning.publish
    yield* Effect.forEach(
      offering,
      (registration) => registry.read(registration).pipe(Effect.ignore),
      { concurrency: "unbounded", discard: true },
    )
  })
  yield* Stream.fromPubSub(changes).pipe(
    Stream.debounce("500 millis"),
    Stream.runForEach(() => reoffer),
    Effect.forkScoped,
  )
})
