import type { ContextMemberKey } from "@outer/gate/contracts/context-identity"
import type { SignedFleetAppGrant } from "@outer/gate"
import { Clock, Effect, Predicate } from "effect"
import { OuterAppsRepository } from "#outer/apps/repository"
import { appOperationAllowed } from "#outer/gateway/http/routes/public-apps/access"

const COMPUTER_MANAGEMENT_OPERATION = "apps.computers.change"

export const appComputerVoucherRefusal = (input: {
  readonly personId: string
  readonly deviceKey: ContextMemberKey
}) =>
  Effect.gen(function* () {
    const apps = yield* OuterAppsRepository
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    const pairings = (yield* apps.listFleetDevicePairingsForContext(
      input.personId,
    )).filter(
      (pairing) =>
        pairing.devicePublicKey.keyId === input.deviceKey.keyId &&
        pairing.devicePublicKey.publicKeyMultibase ===
          input.deviceKey.publicKeyMultibase,
    )
    if (pairings.length === 0)
      return "The app that signed the voucher was not connected through this computer, so this computer cannot see what that app may do. Join through the computer the app was connected to, or with a pairing code."
    const revoked = yield* apps.fleetDeviceKeyRevoked(
      input.deviceKey.publicKeyMultibase,
    )
    const grants = (yield* Effect.forEach(pairings, (pairing) => {
      const grant = pairing.signedGrant
      const connectionId = pairing.connectionId
      return pairing.status !== "approved" ||
        grant === null ||
        connectionId === null ||
        grant.payload.expiresAt <= at
        ? Effect.succeed(null)
        : apps
            .getConnection({ personId: input.personId, connectionId })
            .pipe(
              Effect.map((connection): SignedFleetAppGrant | null =>
                connection?.status === "active" &&
                connection.personId === input.personId
                  ? grant
                  : null,
              ),
            )
    })).filter(Predicate.isNotNull)
    if (revoked || grants.length === 0)
      return "The app that signed the voucher is no longer connected to this computer, so it cannot add a computer."
    if (
      !grants.some((grant) =>
        appOperationAllowed(
          COMPUTER_MANAGEMENT_OPERATION,
          grant.payload.scopes,
        ),
      )
    )
      return "The app that signed the voucher may not manage computers: its grant does not hold computers.manage, so it cannot add a computer."
    return undefined
  })
