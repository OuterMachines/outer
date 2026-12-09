import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect } from "effect"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"

export const attachedPlacesHere = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const attachments = yield* SpacePlaceAttachments
  const here = yield* attachments.localComputerId
  const spaces = yield* database.db
    .select({ spaceId: outerUserSpaces.id })
    .from(outerUserSpaces)
    .all()
  const attached = new Set<string>()
  for (const space of spaces) {
    const rules = yield* attachments.forSpace(space.spaceId).pipe(Effect.option)
    if (rules._tag === "None") continue
    for (const attachment of rules.value.places?.attached ?? [])
      if (
        attachment.computer.computerId === here &&
        (yield* attachments.managedDenial({
          spaceId: space.spaceId,
          placeId: attachment.placeId,
        })) === undefined
      )
        attached.add(attachment.placeId)
  }
  return attached
})

export const startPlaceProvisioning = Effect.gen(function* () {
  const attachments = yield* SpacePlaceAttachments
  const attached = yield* attachedPlacesHere
  yield* Effect.forEach(attached, attachments.provisioning.ensure, {
    discard: true,
  })
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning(
      "Attached places were not provisioned at startup; each starts when its Space is read.",
      cause,
    ),
  ),
)
