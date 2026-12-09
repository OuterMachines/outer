import type {
  ComputerPluginSetupEntry,
  SpaceVmRebuildPeerRequest,
} from "@outer/gate/contracts/computer-setup"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { Effect, Option } from "effect"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { ComputerSetup } from "#outer/fleet/computer-setup"
import { personReadsSpaces } from "#outer/journal/read"
import { networkOptionSetupEntries } from "#outer/network-options/service"
import { VmSetupService } from "#outer/vm-setup/service"
export const pluginsHere = Effect.gen(function* () {
  const setup = yield* Effect.serviceOption(ComputerSetup)
  const held = Option.isNone(setup) ? [] : yield* setup.value.entries
  const listed = new Set(held.map((entry) => entry.pluginId))
  return [
    ...held,
    ...(yield* networkOptionSetupEntries).filter(
      (entry) => !listed.has(entry.pluginId),
    ),
  ]
    .map((entry): ComputerPluginSetupEntry => {
      const { appliedDigest: _appliedDigest, ...shown } = entry
      return shown
    })
    .toSorted((left, right) =>
      compareCanonicalText(left.pluginId, right.pluginId),
    )
})

export const placesHere = Effect.gen(function* () {
  const attachments = yield* Effect.serviceOption(SpacePlaceAttachments)
  if (Option.isNone(attachments)) return []
  return yield* attachments.value.provisioning.entries
})

export function answerSpaceVmRebuild(input: {
  readonly askingPersonId: string
  readonly request: SpaceVmRebuildPeerRequest
}) {
  return Effect.gen(function* () {
    if (input.request.person.contextIdentityId !== input.askingPersonId)
      return {
        kind: "refused",
        message: "A computer passes on only its own person's Rebuild.",
      } as const
    const database = yield* SqliteGatewayDatabase
    if (
      !(yield* personReadsSpaces(database, {
        contextIdentityId: input.askingPersonId,
        spaceIds: [input.request.spaceId],
      }))
    )
      return {
        kind: "refused",
        message: "This computer does not hold that Space for you.",
      } as const
    const service = yield* Effect.serviceOption(VmSetupService)
    if (Option.isNone(service))
      return {
        kind: "refused",
        message: "VM setup is not available on this computer.",
      } as const
    return yield* service.value
      .retry({
        spaceId: input.request.spaceId,
        placeId: input.request.placeId,
      })
      .pipe(
        Effect.as({ kind: "accepted" } as const),
        Effect.catch((error) =>
          Effect.succeed({ kind: "refused", message: error.message } as const),
        ),
      )
  })
}
