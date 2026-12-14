import { gatewayStoodDown } from "#outer/lead/stand-down"
import {
  LEAD_RECORD_SIGNATURE_DOMAIN,
  LEAD_WRITE_SIGNATURE_DOMAIN,
  leadCanonical,
  leadDigest,
  leadSignedText,
  type LeadOwner,
  type LeadRecord,
  type LeadRecordBody,
  type LeadSetAsideReason,
  type LeadWrite,
  type LeadWriteBody,
} from "@outer/gate/contracts/lead"
import type {
  LeadAppend,
  LeadAppendAnswer,
  LeadBackfill,
  LeadBackfillAnswer,
  LeadRecordRefusal,
  LeadGet,
  LeadGetAnswer,
  LeadOpen,
  LeadOpenAnswer,
  LeadPut,
  LeadPutAnswer,
  LeadRead,
  LeadReadAnswer,
  LeadWatch,
  LeadWatchFrame,
  LeadWriteAnswer,
  LeadWriteRequest,
} from "@outer/gate/contracts/lead-verbs"
import {
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Ref,
  Result,
  Semaphore,
  Stream,
} from "effect"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { FleetRosterCrypto } from "#outer/fleet/roster-crypto"
import { LeadSettingsHere } from "#outer/lead/lead-ports"
import { Lead, LeadError } from "#outer/lead/lead-service"

export class LeadOutcomeUnknown extends Data.TaggedError("LeadOutcomeUnknown")<{
  readonly message: string
}> {}

export type LeadPlaced =
  | { readonly outcome: "confirmed"; readonly revision: number }
  | {
      readonly outcome: "set_aside"
      readonly revision: number
      readonly reason: LeadSetAsideReason
      readonly message: string
    }
  | { readonly outcome: "waiting" }
  | { readonly outcome: "refused"; readonly message: string }

const RETRIED_REFUSALS: ReadonlySet<LeadRecordRefusal> = new Set([
  "unknown_author",
  "signature_invalid",
  "out_of_order",
  "not_lead",
  "cites_missing",
  "content_missing",
])

const placedOf = (
  records: ReadonlyArray<LeadRecord>,
  answer: LeadAppendAnswer,
): ReadonlyArray<LeadPlaced> => {
  if (answer.outcome !== "appended")
    return records.map(() =>
      answer.outcome === "refused" && answer.reason === "not_served"
        ? { outcome: "waiting" }
        : { outcome: "refused", message: answer.message },
    )
  let waiting = false
  return records.map((record, index): LeadPlaced => {
    const outcome = answer.outcomes[index]
    if (outcome === undefined || outcome.id !== record.id)
      return {
        outcome: "refused",
        message: "The lead answered another record.",
      }
    if (outcome.outcome === "accepted")
      return { outcome: "confirmed", revision: outcome.revision }
    if (outcome.outcome === "set_aside")
      return {
        outcome: "set_aside",
        revision: outcome.revision,
        reason: outcome.reason,
        message: outcome.message,
      }
    if (
      outcome.outcome === "not_tried"
        ? waiting
        : RETRIED_REFUSALS.has(outcome.reason)
    ) {
      waiting = true
      return { outcome: "waiting" }
    }
    return {
      outcome: "refused",
      message:
        outcome.outcome === "not_tried"
          ? "The lead did not try this record after refusing an earlier one."
          : outcome.message,
    }
  })
}

export type OwnerLeadClient = {
  readonly owner: LeadOwner
  readonly inProcess: Effect.Effect<boolean>
  readonly lead: Effect.Effect<string | null>
  readonly keepsFiles: Effect.Effect<boolean>
  readonly place: (
    records: ReadonlyArray<LeadRecord>,
  ) => Effect.Effect<ReadonlyArray<LeadPlaced>, LeadError>
  readonly append: (
    request: LeadAppend,
  ) => Effect.Effect<LeadAppendAnswer, LeadError | LeadOutcomeUnknown>
  readonly write: (
    request: LeadWriteRequest,
  ) => Effect.Effect<LeadWriteAnswer, LeadError | LeadOutcomeUnknown>
  readonly writeQueued: (
    request: LeadWriteRequest,
  ) => Effect.Effect<LeadWriteAnswer, LeadError | LeadOutcomeUnknown>
  readonly writeAfterRecords: (input: {
    readonly subject: string
    readonly request: LeadWriteRequest
  }) => Effect.Effect<LeadWriteAnswer, LeadError | LeadOutcomeUnknown>
  readonly read: (
    request: LeadRead,
    freshness?: "currentIfConnected",
  ) => Effect.Effect<LeadReadAnswer, LeadError>
  readonly watch: (
    request: LeadWatch,
  ) => Stream.Stream<LeadWatchFrame, LeadError>
  readonly backfill: (
    request: LeadBackfill,
  ) => Effect.Effect<LeadBackfillAnswer, LeadError>
  readonly open: (request: LeadOpen) => Effect.Effect<LeadOpenAnswer, LeadError>
  readonly put: (
    request: LeadPut,
  ) => Effect.Effect<LeadPutAnswer, LeadError | LeadOutcomeUnknown>
  readonly get: (
    request: LeadGet,
  ) => Effect.Effect<LeadGetAnswer, LeadError | LeadOutcomeUnknown>
}

type LeadClientsApi = {
  readonly computer: Effect.Effect<string, LeadError>
  readonly of: (owner: LeadOwner) => OwnerLeadClient
}

export class LeadClients extends Context.Service<LeadClients, LeadClientsApi>()(
  "@outer/distro/LeadClients",
) {}

export const inProcessLeadClientsLayer = Layer.effect(
  LeadClients,
  Effect.gen(function* () {
    const lead = yield* Lead
    const identity = yield* LocalComputerIdentity
    const settings = yield* Effect.serviceOption(LeadSettingsHere)
    const computer = identity.current().pipe(
      Effect.map((found) => found.computerId),
      Effect.mapError(
        (cause) =>
          new LeadError({
            message: "This computer's identity could not be read.",
            cause,
          }),
      ),
    )
    return LeadClients.of({
      computer,
      of: (owner) => {
        const asked = <A>(
          verb: (session: {
            readonly computer: string
            readonly owner: LeadOwner
          }) => Effect.Effect<A, LeadError>,
        ) =>
          computer.pipe(
            Effect.flatMap((here) => verb({ computer: here, owner })),
          )
        return {
          owner,
          inProcess: Effect.succeed(true),
          lead: computer.pipe(Effect.orElseSucceed(() => null)),
          keepsFiles: Option.isNone(settings)
            ? Effect.succeed(true)
            : settings.value
                .policy(owner)
                .pipe(Effect.map((policy) => policy.keepsFiles)),
          place: (records) =>
            asked((session) =>
              lead.append(session, { records }, "journal_commit"),
            ).pipe(Effect.map((answer) => placedOf(records, answer))),
          append: (request) =>
            asked((session) => lead.append(session, request)),
          write: (request) => asked((session) => lead.write(session, request)),
          writeQueued: (request) =>
            asked((session) => lead.write(session, request)),
          writeAfterRecords: ({ request }) =>
            asked((session) => lead.write(session, request)),
          read: (request) => asked((session) => lead.read(session, request)),
          watch: (request) =>
            Stream.unwrap(
              computer.pipe(
                Effect.map((here) =>
                  lead.watch({ computer: here, owner }, request),
                ),
              ),
            ),
          backfill: (request) =>
            asked((session) => lead.backfill(session, request)),
          open: (request) => asked((session) => lead.open(session, request)),
          put: (request) => asked((session) => lead.put(session, request)),
          get: (request) => asked((session) => lead.get(session, request)),
        }
      },
    })
  }),
)

type LeadSignerApi = {
  readonly record: (
    body: LeadRecordBody,
  ) => Effect.Effect<LeadRecord, LeadError>
  readonly write: (body: LeadWriteBody) => Effect.Effect<LeadWrite, LeadError>
}

export class LeadSigner extends Context.Service<LeadSigner, LeadSignerApi>()(
  "@outer/distro/LeadSigner",
) {}

export const leadSignerLayer = Layer.effect(
  LeadSigner,
  Effect.gen(function* () {
    const keys = yield* ComputerKeyService
    const crypto = yield* FleetRosterCrypto
    const loaded = yield* Ref.make(
      Option.none<{
        readonly keyId: string
        readonly privateKeyPkcs8Base64Url: string
      }>(),
    )
    const loading = yield* Semaphore.make(1)
    const failed = (cause: unknown) =>
      new LeadError({
        message: "This computer could not sign for its lead.",
        cause,
      })
    const key = loading.withPermits(1)(
      Effect.gen(function* () {
        const held = yield* Ref.get(loaded)
        if (Option.isSome(held)) return held.value
        const current = yield* keys.current()
        const pair = yield* keys.signingKeyPair()
        const made = {
          keyId: current.computerKey.keyId,
          privateKeyPkcs8Base64Url: pair.privateKeyPkcs8Base64Url,
        }
        yield* Ref.set(loaded, Option.some(made))
        return made
      }),
    )
    const maySign = Effect.suspend(() =>
      Option.match(gatewayStoodDown(), {
        onNone: () => Effect.void,
        onSome: ({ sentence }) =>
          Effect.fail(new LeadError({ message: sentence })),
      }),
    )
    const sign = (domain: string, body: LeadRecordBody | LeadWriteBody) =>
      Effect.gen(function* () {
        yield* maySign
        const canonical = leadCanonical(body)
        if (Result.isFailure(canonical))
          return yield* Effect.fail(
            new LeadError({
              message: `This computer cannot sign a body that is not canonical JSON: ${canonical.failure}`,
            }),
          )
        const id = leadDigest(canonical.success)
        const held = yield* key
        const signature = yield* crypto.signEd25519({
          payload: new TextEncoder().encode(leadSignedText(domain, id)),
          privateKeyPkcs8Base64Url: held.privateKeyPkcs8Base64Url,
        })
        yield* maySign
        return { id, signature: { keyId: held.keyId, signature } }
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof LeadError ? cause : failed(cause),
        ),
      )
    return LeadSigner.of({
      record: (body) =>
        sign(LEAD_RECORD_SIGNATURE_DOMAIN, body).pipe(
          Effect.map((signed) => ({ ...signed, body })),
        ),
      write: (body) =>
        sign(LEAD_WRITE_SIGNATURE_DOMAIN, body).pipe(
          Effect.map((signed) => ({ ...signed, body })),
        ),
    })
  }),
)
