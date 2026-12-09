import type { FleetSpaceCredentialGrantV2 } from "@outer/gate/contracts/fleet-space-credential"
import { Effect, type Redacted } from "effect"
import {
  type CustodyCredential,
  FleetSpaceCredentialAuthority,
  type SpaceCredentialIdentity,
} from "#outer/fleet/space-credential-authority"
import { custodyExpiresAt } from "#outer/fleet/space-credential-fact-admission"

export const makeSpaceCredentialUpkeep = Effect.gen(function* () {
  const custody = yield* FleetSpaceCredentialAuthority

  const renewIfDue = (
    identity: SpaceCredentialIdentity,
    held: { readonly what: string; readonly name?: string },
  ) =>
    custody.renew(identity).pipe(
      Effect.asVoid,
      Effect.catch(() =>
        custody.namesDeparted(identity).pipe(
          Effect.orElseSucceed(() => true),
          Effect.flatMap((departed) =>
            Effect.logWarning(
              departed
                ? `${held.what} is still sealed to a computer the person removed and could not be sealed again here for the computers now paired; it cannot be used until it is, and its next use tries again.`
                : `${held.what}'s custody could not be renewed on this computer; it stays usable until its current grant expires, unless a computer it is sealed to is removed first.`,
              {
                credentialId: identity.credentialId,
                ...(held.name === undefined ? {} : { name: held.name }),
              },
            ),
          ),
        ),
      ),
    )

  const hold = (
    input: SpaceCredentialIdentity & {
      readonly subject: FleetSpaceCredentialGrantV2["subject"]
      readonly credential: Redacted.Redacted<CustodyCredential>
    },
  ) =>
    custody.acquire(
      {
        owner: input.owner,
        spaceId: input.spaceId,
        credentialId: input.credentialId,
      },
      (latest, at) => ({
        credentialVersion: (latest?.record.credentialVersion ?? 0) + 1,
        expectedGeneration: latest?.record.revocationGeneration ?? 0,
        subject: input.subject,
        expiresAt: custodyExpiresAt(at),
        credential: input.credential,
      }),
    )

  const release = (identity: SpaceCredentialIdentity) =>
    custody
      .acquire(identity, (latest, at) =>
        latest === null || latest.record.status !== "active"
          ? null
          : {
              credentialVersion: latest.record.credentialVersion,
              expectedGeneration: latest.record.revocationGeneration,
              subject: latest.record.subject,
              expiresAt: custodyExpiresAt(at),
              status: "revoked",
            },
      )
      .pipe(Effect.map((released) => released !== null))

  return { renewIfDue, hold, release }
})
