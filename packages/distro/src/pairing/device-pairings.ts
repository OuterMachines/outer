import {
  managedPairingDenial,
  managedPhoneDenial,
} from "@outer/gate/contracts/managed-policy"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import {
  DEVICE_PAIRING_LIFETIME_MS,
  DEVICE_PAIRING_WRONG_GUESS_LIMIT,
  type DevicePairingAdded,
  DevicePairingCreatedSchema,
  type DevicePairingKind,
  DevicePairingStateSchema,
  type PairingCodeRefusalCode,
} from "@outer/gate/contracts/device-pairing"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, desc, eq, gt, lt, ne, or, sql } from "drizzle-orm"
import { Clock, Data, Effect, Exit, Fiber, Option, Schema } from "effect"
import {
  formatAppPairingCode,
  mintAppPairingCode,
  normalizeAppPairingCode,
} from "#outer/apps/pairing-code"
import { outerDevicePairings } from "#outer/database/identity-auth-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { announceShownChange } from "#outer/journal/records-admitted"
import { RECORDS_CHANGED_DEVICE_PAIRINGS_SUBJECT } from "@outer/gate/contracts/runtime-rpc"
import * as Crypto from "@outer/utils/crypto"

const RETAINED_AFTER_EXPIRY_MS = 24 * 60 * 60 * 1_000

const expiryFibersByDatabase = new WeakMap<
  SqliteGatewayDatabaseService,
  Map<string, Fiber.Fiber<void>>
>()

function expiryFibersFor(database: SqliteGatewayDatabaseService) {
  let map = expiryFibersByDatabase.get(database)
  if (map === undefined) {
    map = new Map()
    expiryFibersByDatabase.set(database, map)
  }
  return map
}

const pairingsChanged = (personIds: Iterable<string>) =>
  Effect.forEach(
    new Set(personIds),
    (personId) =>
      announceShownChange({
        scope: "person",
        id: personId,
        subject: RECORDS_CHANGED_DEVICE_PAIRINGS_SUBJECT,
      }),
    { discard: true },
  )

export class PairingCodeRefused extends Data.TaggedError("PairingCodeRefused")<{
  readonly code: PairingCodeRefusalCode
  readonly message: string
}> {}

type DevicePairingRow = typeof outerDevicePairings.$inferSelect

const otherKind = {
  client:
    "That code connects a client, such as a phone or a browser. To add a computer, choose Computer under Connect a device and use the code it shows.",
  computer:
    "That code adds a computer. To connect this device, choose Client under Connect a device and use the code it shows.",
} as const satisfies Record<DevicePairingKind, string>

export function pairingCodeRequired() {
  return new PairingCodeRefused({
    code: "pairing_code_required",
    message:
      "Enter the code that Connect a device shows on a computer you're signed into.",
  })
}

const nowIso = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => new Date(millis).toISOString()),
)

const codeHash = (code: string) =>
  FleetEd25519Verifier.pipe(
    Effect.flatMap((verifier) =>
      verifier.sha256(
        new TextEncoder().encode(
          canonicalJson({
            schemaVersion: "outer.device-pairing-code.v1",
            code: normalizeAppPairingCode(code),
          }),
        ),
      ),
    ),
    Effect.orDie,
  )

function currentStatus(row: DevicePairingRow, at: string) {
  return row.status === "waiting" && row.expiresAt <= at
    ? "expired"
    : row.status
}

function addedOf(row: DevicePairingRow) {
  return row.addedKind !== null &&
    row.addedId !== null &&
    row.addedName !== null
    ? { kind: row.addedKind, id: row.addedId, name: row.addedName }
    : null
}

const decodeState = Schema.decodeUnknownEffect(DevicePairingStateSchema)
const decodeCreated = Schema.decodeUnknownEffect(DevicePairingCreatedSchema)

export function managedDevicePairingDenial(input: {
  readonly personId: string
  readonly kind: DevicePairingKind
}) {
  return Effect.gen(function* () {
    const managed = yield* Effect.serviceOption(ManagedPolicy)
    if (Option.isNone(managed)) return undefined
    const { policy } = yield* managed.value.forGateway
    if (policy === null) return undefined
    return input.kind === "client"
      ? managedPhoneDenial(policy)
      : managedPairingDenial(
          policy,
          yield* managed.value.isOrganizationMember(input.personId),
        )
  })
}

export function createDevicePairing(input: {
  readonly personId: string
  readonly kind: DevicePairingKind
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const crypto = yield* Crypto.Crypto
    const { db } = database
    return yield* withSqliteTransaction(
      Effect.gen(function* () {
        const at = yield* nowIso
        yield* db
          .delete(outerDevicePairings)
          .where(
            lt(
              outerDevicePairings.expiresAt,
              new Date(Date.parse(at) - RETAINED_AFTER_EXPIRY_MS).toISOString(),
            ),
          )
          .run()
        yield* db
          .update(outerDevicePairings)
          .set({ status: "replaced", updatedAt: at })
          .where(
            and(
              eq(outerDevicePairings.personId, input.personId),
              eq(outerDevicePairings.kind, input.kind),
              eq(outerDevicePairings.status, "waiting"),
            ),
          )
          .run()
        const id = `device-pairing:${yield* crypto.randomUUIDv4}`
        const code = yield* mintAppPairingCode
        const expiresAt = new Date(
          Date.parse(at) + DEVICE_PAIRING_LIFETIME_MS,
        ).toISOString()
        yield* db
          .insert(outerDevicePairings)
          .values({
            id,
            personId: input.personId,
            kind: input.kind,
            codeHash: yield* codeHash(code),
            status: "waiting",
            wrongGuesses: 0,
            createdAt: at,
            updatedAt: at,
            expiresAt,
          })
          .run()
        return yield* decodeCreated({
          pairingId: id,
          kind: input.kind,
          code: formatAppPairingCode(code),
          expiresAt,
        })
      }),
      database,
    ).pipe(
      Effect.tap(() => pairingsChanged([input.personId])),
      Effect.tap(() =>
        Effect.gen(function* () {
          const map = expiryFibersFor(database)
          const key = `${input.personId}:${input.kind}`
          const previous = map.get(key)
          if (previous !== undefined) {
            map.delete(key)
            yield* Fiber.interrupt(previous)
          }
          const fiber = yield* Effect.sleep(
            DEVICE_PAIRING_LIFETIME_MS + 1_000,
          ).pipe(
            Effect.andThen(pairingsChanged([input.personId])),
            Effect.ensuring(
              Effect.sync(() => {
                if (map.get(key) === fiber) map.delete(key)
              }),
            ),
            Effect.forkDetach,
          )
          map.set(key, fiber)
        }),
      ),
    )
  }).pipe(Effect.orDie)
}

export function devicePairingState(input: {
  readonly personId: string
  readonly pairingId: string
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const row = yield* db
      .select()
      .from(outerDevicePairings)
      .where(
        and(
          eq(outerDevicePairings.id, input.pairingId),
          eq(outerDevicePairings.personId, input.personId),
        ),
      )
      .limit(1)
      .get()
    if (row === undefined) return Option.none()
    return Option.some(
      yield* decodeState({
        pairingId: row.id,
        kind: row.kind,
        status: currentStatus(row, yield* nowIso),
        expiresAt: row.expiresAt,
        added: addedOf(row),
      }),
    )
  }).pipe(Effect.orDie)
}

type Redemption =
  | {
      readonly kind: "redeemed"
      readonly pairingId: string
      readonly personId: string
    }
  | { readonly kind: "refused"; readonly refusal: PairingCodeRefused }

function refusedWith(code: PairingCodeRefusalCode, message: string) {
  return {
    kind: "refused",
    refusal: new PairingCodeRefused({ code, message }),
  } as const satisfies Redemption
}

function takePairingCode(input: {
  readonly kind: DevicePairingKind
  readonly code: string
  readonly redeemFor: Option.Option<DevicePairingAdded>
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const { db } = database
    const hash = yield* codeHash(input.code)
    const spentFor: Array<string> = []
    const outcome = yield* withSqliteTransaction(
      Effect.gen(function* () {
        const at = yield* nowIso
        const row = yield* db
          .select()
          .from(outerDevicePairings)
          .where(eq(outerDevicePairings.codeHash, hash))
          .orderBy(desc(outerDevicePairings.createdAt))
          .limit(1)
          .get()
        if (row === undefined) {
          const live = yield* db
            .select()
            .from(outerDevicePairings)
            .where(
              and(
                eq(outerDevicePairings.kind, input.kind),
                eq(outerDevicePairings.status, "waiting"),
                gt(outerDevicePairings.expiresAt, at),
              ),
            )
            .all()
          for (const pairing of live) {
            const wrongGuesses = pairing.wrongGuesses + 1
            yield* db
              .update(outerDevicePairings)
              .set({
                wrongGuesses,
                status:
                  wrongGuesses >= DEVICE_PAIRING_WRONG_GUESS_LIMIT
                    ? "spent"
                    : "waiting",
                updatedAt: at,
              })
              .where(eq(outerDevicePairings.id, pairing.id))
              .run()
            if (wrongGuesses >= DEVICE_PAIRING_WRONG_GUESS_LIMIT)
              spentFor.push(pairing.personId)
          }
          return refusedWith(
            "pairing_code_invalid",
            "That code is not right. Check it, or make a new one under Connect a device on a computer you're signed into.",
          )
        }
        if (row.kind !== input.kind)
          return refusedWith(
            "pairing_code_wrong_kind",
            otherKind[row.kind === "client" ? "client" : "computer"],
          )
        const status = currentStatus(row, at)
        if (status === "used")
          return refusedWith(
            "pairing_code_used",
            "That code was already used. Make a new one under Connect a device.",
          )
        if (status === "spent")
          return refusedWith(
            "pairing_code_spent",
            "That code stopped working after too many wrong tries. Make a new one under Connect a device.",
          )
        if (status !== "waiting")
          return refusedWith(
            "pairing_code_expired",
            status === "replaced"
              ? "A newer code replaced that one. Use the code Connect a device shows now."
              : "That code has expired. Make a new one under Connect a device.",
          )
        if (Option.isSome(input.redeemFor))
          yield* db
            .update(outerDevicePairings)
            .set({
              status: "used",
              usedAt: at,
              addedKind: input.redeemFor.value.kind,
              addedId: input.redeemFor.value.id,
              addedName: input.redeemFor.value.name,
              updatedAt: at,
            })
            .where(eq(outerDevicePairings.id, row.id))
            .run()
        return {
          kind: "redeemed",
          pairingId: row.id,
          personId: row.personId,
        } as const satisfies Redemption
      }),
      database,
    ).pipe(Effect.orDie)
    yield* pairingsChanged(
      outcome.kind === "redeemed" && Option.isSome(input.redeemFor)
        ? [...spentFor, outcome.personId]
        : spentFor,
    )
    if (outcome.kind === "refused") return yield* outcome.refusal
    return { pairingId: outcome.pairingId, personId: outcome.personId }
  })
}

export function redeemPairingCode(input: {
  readonly kind: DevicePairingKind
  readonly code: string
  readonly added: DevicePairingAdded
}) {
  return takePairingCode({
    kind: input.kind,
    code: input.code,
    redeemFor: Option.some(input.added),
  })
}

export function pairingCodePerson(input: {
  readonly kind: DevicePairingKind
  readonly code: string
}) {
  return takePairingCode({ ...input, redeemFor: Option.none() }).pipe(
    Effect.map((found) => found.personId),
  )
}

export function namePairedDevice(input: {
  readonly pairingId: string
  readonly added: DevicePairingAdded
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    yield* db
      .update(outerDevicePairings)
      .set({
        addedKind: input.added.kind,
        addedId: input.added.id,
        addedName: input.added.name,
        updatedAt: yield* nowIso,
      })
      .where(
        and(
          eq(outerDevicePairings.id, input.pairingId),
          eq(outerDevicePairings.status, "used"),
        ),
      )
      .returning({ personId: outerDevicePairings.personId })
      .all()
      .pipe(
        Effect.flatMap((rows) =>
          pairingsChanged(rows.map((row) => row.personId)),
        ),
      )
  }).pipe(Effect.orDie)
}

function releasePairingCode(pairingId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const { db } = database
    const personIds = yield* withSqliteTransaction(
      Effect.gen(function* () {
        const at = yield* nowIso
        const row = yield* db
          .select()
          .from(outerDevicePairings)
          .where(
            and(
              eq(outerDevicePairings.id, pairingId),
              eq(outerDevicePairings.status, "used"),
            ),
          )
          .limit(1)
          .get()
        if (row === undefined) {
          const none: ReadonlyArray<string> = []
          return none
        }
        const newer = yield* db
          .select({ id: outerDevicePairings.id })
          .from(outerDevicePairings)
          .where(
            and(
              eq(outerDevicePairings.personId, row.personId),
              eq(outerDevicePairings.kind, row.kind),
              ne(outerDevicePairings.id, row.id),
              or(
                eq(outerDevicePairings.status, "waiting"),
                gt(outerDevicePairings.createdAt, row.createdAt),
                sql`rowid > (SELECT rowid FROM outer_device_pairings WHERE id = ${row.id})`,
              ),
            ),
          )
          .limit(1)
          .get()
        const nextStatus =
          newer !== undefined
            ? "replaced"
            : row.expiresAt <= at
              ? "expired"
              : "waiting"
        const updated = yield* db
          .update(outerDevicePairings)
          .set({
            status: nextStatus,
            usedAt: null,
            addedKind: null,
            addedId: null,
            addedName: null,
            updatedAt: at,
          })
          .where(
            and(
              eq(outerDevicePairings.id, pairingId),
              eq(outerDevicePairings.status, "used"),
            ),
          )
          .returning({ personId: outerDevicePairings.personId })
          .all()
        return updated.map((item) => item.personId)
      }),
      database,
    )
    yield* pairingsChanged(personIds)
  }).pipe(Effect.orDie)
}

export function redeemedWhile<A, E, R>(
  redeemed: { readonly pairingId: string },
  admit: Effect.Effect<A, E, R>,
) {
  return admit.pipe(
    Effect.onExit((exit) =>
      Exit.isSuccess(exit)
        ? Effect.void
        : releasePairingCode(redeemed.pairingId),
    ),
  )
}
