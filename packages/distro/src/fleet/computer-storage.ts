import {
  readComputerReport,
  wakeComputerReports,
} from "#outer/fleet/computer-reports"
import {
  COMPUTER_STORAGE_SCHEMA_VERSION,
  type ComputerStoragePeerReply,
  type ComputerStoragePeerRequest,
  type ComputerStorageReport,
} from "@outer/gate/contracts/computer-setup"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Clock, Data, Duration, Effect, Semaphore } from "effect"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { askComputerService } from "#outer/fleet/computer-services"
import { measureComputerStorage } from "#outer/fleet/computer-storage-measure"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"

const KEPT_FOR_MS = 5 * 60 * 1000
const REPORT_FOR_MS = 60 * 60 * 1000
const MEASURE_DEADLINE = "5 minutes"

export class ComputerStorageRefused extends Data.TaggedError(
  "ComputerStorageRefused",
)<{ readonly message: string }> {}

const refuse = (message: string) => new ComputerStorageRefused({ message })

type Kept = {
  readonly at: number
  readonly measured: Pick<ComputerStorageReport, "totalBytes" | "sections"> & {
    readonly measuredAt: string
  }
}

const measuring = Semaphore.makeUnsafe(1)
const kept = new WeakMap<object, Kept>()

const keptOn = (database: SqliteGatewayDatabaseService, now: number) => {
  const held = kept.get(database.db)
  return held !== undefined && now - held.at < KEPT_FOR_MS ? held : undefined
}

const measuredHere = (refresh: boolean) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const asked = yield* Clock.currentTimeMillis
    const fresh = refresh ? undefined : keptOn(database, asked)
    if (fresh !== undefined) return fresh.measured
    return yield* measuring.withPermit(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const held = kept.get(database.db)
        if (
          held !== undefined &&
          (refresh ? held.at >= asked : now - held.at < KEPT_FOR_MS)
        )
          return held.measured
        const measured = yield* measureComputerStorage.pipe(
          Effect.timeout(MEASURE_DEADLINE),
          Effect.mapError(() =>
            refuse(
              "Measuring this computer's storage did not finish. Try again.",
            ),
          ),
        )
        const at = yield* Clock.currentTimeMillis
        const entry: Kept = {
          at,
          measured: { ...measured, measuredAt: new Date(at).toISOString() },
        }
        kept.set(database.db, entry)
        yield* wakeComputerReports
        return entry.measured
      }),
    )
  })

const thisComputer = Effect.gen(function* () {
  const computer = yield* (yield* LocalComputerIdentity).current()
  const attachments = yield* SpacePlaceAttachments
  const named = (yield* attachments.computers).find(
    (listed) => listed.computerId === computer.computerId,
  )
  return {
    computerId: computer.computerId,
    name: named?.name ?? "This computer",
    owner: yield* attachments.hostOwner,
  }
})

function storageOfThisComputer(input: {
  readonly personId: string
  readonly refresh: boolean
}) {
  return Effect.gen(function* () {
    const here = yield* thisComputer
    if (here.owner?.contextIdentityId !== input.personId)
      return yield* refuse(
        "Only the person whose computer this is can see its storage.",
      )
    const measured = yield* measuredHere(input.refresh)
    return {
      computerId: here.computerId,
      name: here.name,
      thisComputer: true,
      ...measured,
    } satisfies ComputerStorageReport
  })
}

export const measuredStorageForReport = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const here = yield* thisComputer
  const measured = kept.get(database.db)?.measured
  return measured === undefined
    ? undefined
    : {
        computerId: here.computerId,
        name: here.name,
        thisComputer: true,
        ...measured,
      }
})
export const measureStorageForReport = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const now = yield* Clock.currentTimeMillis
  if (
    now - (kept.get(database.db)?.at ?? Number.NEGATIVE_INFINITY) >=
    REPORT_FOR_MS
  )
    yield* measuredHere(false)
})

export function computerStorage(input: {
  readonly personId: string
  readonly computerId: string
  readonly refresh: boolean
}) {
  return Effect.gen(function* () {
    const here = yield* thisComputer
    if (input.computerId === here.computerId)
      return yield* storageOfThisComputer(input)
    const pairs = yield* OuterComputerPairingRepository
    const pair = (yield* pairs.listActivePairedComputers({
      personId: input.personId,
    })).find((candidate) => candidate.peer.computerId === input.computerId)
    if (pair === undefined)
      return yield* refuse("That computer is not one of your computers.")
    const name = pair.peer.displayName
    if (!input.refresh) {
      const saved = (yield* readComputerReport(
        input.personId,
        input.computerId,
        "storage",
      ))?.report
      if (saved?.kind === "storage" && saved.report !== null)
        return { ...saved.report, name, thisComputer: false }
      return yield* refuse(
        "No storage report from this computer has arrived yet. Choose Measure now to request one.",
      )
    }
    const reply = yield* askComputerService({
      personId: input.personId,
      computerId: input.computerId,
      computerName: name,
      service: "storage-measure",
      name: "computer-storage.request",
      value: {
        schemaVersion: COMPUTER_STORAGE_SCHEMA_VERSION,
        person: personRef(input.personId),
        refresh: input.refresh,
      },
      within: Duration.minutes(6),
      lane: "bulk",
      what: input.refresh ? "Measuring its storage now" : "Showing its storage",
      cannot: input.refresh ? "measure its storage now" : "show its storage",
      changes: false,
    }).pipe(Effect.mapError((cause) => refuse(cause.message)))
    if (reply.kind === "refused") return yield* refuse(reply.message)
    return { ...reply.report, name, thisComputer: false }
  })
}

export function answerComputerStorage(input: {
  readonly askingPersonId: string
  readonly request: ComputerStoragePeerRequest
}) {
  return Effect.gen(function* () {
    if (input.request.person.contextIdentityId !== input.askingPersonId)
      return {
        kind: "refused",
        message: "A computer asks only for its own person's storage.",
      } satisfies ComputerStoragePeerReply
    return yield* storageOfThisComputer({
      personId: input.askingPersonId,
      refresh: input.request.refresh,
    }).pipe(
      Effect.map(
        (report) =>
          ({ kind: "measured", report }) satisfies ComputerStoragePeerReply,
      ),
      Effect.catchTag("ComputerStorageRefused", (cause) =>
        Effect.succeed({
          kind: "refused",
          message: cause.message,
        } satisfies ComputerStoragePeerReply),
      ),
    )
  })
}
