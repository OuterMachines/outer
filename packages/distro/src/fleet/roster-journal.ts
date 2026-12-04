import {
  SignedFleetRosterSchema,
  verifySignedFleetRoster,
} from "@outer/gate/contracts/fleet-roster"
import { webCryptoFleetEd25519Verifier } from "@outer/gate/gateway-registry-crypto"
import { Effect, Schema } from "effect"
import { followContextIdentity } from "#outer/database/context-identity-repository"
import {
  foldIssuedFleetRoster,
  resetIssuedFleetRosters,
} from "#outer/fleet/roster-repository"
import { journalPersistence, journalRefusal } from "#outer/journal/entry"
import { defineJournalKind } from "#outer/journal/registry"

export const FLEET_ROSTER_SUBJECT = "fleet-roster"

export const FleetRosterIssuedSchema = Schema.Struct({
  roster: SignedFleetRosterSchema,
  sourceFingerprint: Schema.NonEmptyString,
})

const refuse = (message: string, cause?: unknown) =>
  Effect.fail(journalRefusal("domain_refused", message, cause))

export const fleetRosterIssuedKind = defineJournalKind({
  kind: "fleet.roster.issued",
  version: 1,
  group: "configuration",
  scope: "context",
  disclosure: "private",
  consumer:
    "Every computer of the person folds the newest signed roster into the roster it hands to the person's apps, device sessions and managed credentials, so a computer that cannot sign rosters still serves one; a person asks which computers and Spaces their apps were told about, and when.",
  continuity: {
    reader: "person-computers",
    why: "A computer that cannot sign rosters keeps handing the person's apps and device sessions the newest signed roster while the computer that signed it is asleep.",
  },
  schema: FleetRosterIssuedSchema,
  subject: () => Effect.succeed(FLEET_ROSTER_SUBJECT),
  validate: ({ entry, value }) =>
    Effect.gen(function* () {
      const context = value.roster.payload.context
      if (
        entry.scope.kind !== "context" ||
        entry.scope.context.contextIdentityId !== context.contextIdentityId
      )
        return yield* refuse(
          "A fleet roster is issued on its own person's Context stream.",
        )
      const verified = yield* verifySignedFleetRoster({
        roster: value.roster,
        expectedContext: entry.scope.context,
        currentState: null,
        now: value.roster.payload.issuedAt,
      }).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "domain_refused",
            "The fleet roster signature could not be checked.",
            cause,
          ),
        ),
      )
      if (verified.kind === "refused")
        return yield* refuse(
          `The fleet roster is not signed by one of its person's computers: ${verified.error.code}.`,
        )
      return yield* Effect.void
    }),
  summary: ({ value }) =>
    `Issued fleet roster revision ${value.roster.payload.revision} naming ${value.roster.payload.computers.length} computer${value.roster.payload.computers.length === 1 ? "" : "s"}.`,
  fold: ({ entry, value, database }) =>
    followContextIdentity(
      database,
      webCryptoFleetEd25519Verifier,
      value.roster.payload.context,
    ).pipe(
      Effect.andThen(
        foldIssuedFleetRoster(database, {
          roster: value.roster,
          sourceFingerprint: value.sourceFingerprint,
          issuedEntryAt: entry.authoredAt,
        }),
      ),
      Effect.mapError(
        journalPersistence("The issued fleet roster could not be folded."),
      ),
    ),
  resetFold: (database) =>
    resetIssuedFleetRosters(database).pipe(
      Effect.asVoid,
      Effect.mapError(
        journalPersistence("The fleet roster fold could not be reset."),
      ),
    ),
})
