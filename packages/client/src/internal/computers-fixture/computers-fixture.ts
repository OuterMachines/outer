import type { ResourceObserverPublisher } from "@outer/constellation"
import { Effect, Layer, Schema } from "effect"

import {
  type ComputerPatch,
  type ComputerRecord,
  type ComputersPairingCommand,
  type ComputersRecord,
  type ComputersRecordEncoded,
  ComputersRecordSchema,
  type ComputersSchedulingPatch,
} from "#internal/computers-contract"
import {
  OuterClientComputers,
  type OuterClientComputersService,
  computersUnavailable,
} from "#internal/computers"

export const ComputersFixtureId = "computers-record" as const

const decodeRecord = Schema.decodeUnknownSync(ComputersRecordSchema, {
  onExcessProperty: "error",
})
const encodeRecord = Schema.encodeSync(ComputersRecordSchema)

/** The mock's fleet: this Mac, a studio machine, a cloud runner, a GPU box. */
const COMPUTERS_FIXTURE_RECORD: ComputersRecord = decodeRecord({
  version: 1,
  computers: [
    {
      id: "this-mac",
      name: "MacBook Pro",
      names: ["MacBook Pro", "Jack’s MacBook", "Desk Mac"],
      label: "This Mac",
      kind: "laptop",
      status: "available",
      detail: "macOS",
      color: "sky",
      availableForTask: true,
      defaultForNewTask: true,
      removable: false,
      update: {
        version: "0.42.0",
        status: "current",
        detail: "Runs Outer 0.42.0, the newest.",
      },
      outerName: "macbook-pro.outer",
    },
    {
      id: "studio",
      name: "Studio",
      names: ["Studio", "Mac Studio", "Desk"],
      kind: "desktop",
      status: "available",
      detail: "Local network",
      color: "violet",
      availableForTask: true,
      defaultForNewTask: false,
      removable: true,
      update: {
        version: "0.42.0",
        status: "available",
        detail: "Runs Outer 0.41.2. Outer 0.42.0 is available.",
      },
      outerName: "studio.outer",
    },
    {
      id: "cloud-runner",
      name: "Cloud Runner",
      names: ["Cloud Runner", "Runner 1"],
      kind: "cloud",
      status: "idle",
      detail: "Cloud",
      availableForTask: true,
      defaultForNewTask: false,
      removable: true,
      update: {
        version: "0.42.0",
        status: "available",
        detail: "Runs Outer 0.40.0. Outer 0.42.0 is available.",
      },
    },
    {
      id: "research-gpu",
      name: "Research GPU",
      names: ["Research GPU", "GPU box"],
      kind: "gpu",
      status: "offline",
      detail: "2h ago",
      color: "amber",
      availableForTask: false,
      defaultForNewTask: false,
      removable: true,
    },
  ],
  clients: [
    {
      id: "sign-in-safari",
      kind: "sign-in",
      name: "Safari on macOS",
      detail: "Signed in here · last used just now",
      current: true,
    },
    {
      id: "connection-iphone",
      kind: "phone",
      name: "Jack’s iPhone",
      detail: "Outer Mobile · last used 5 minutes ago",
      current: false,
    },
    {
      id: "sign-in-chrome",
      kind: "sign-in",
      name: "Chrome on Windows",
      detail: "Signed in · last used 3 days ago",
      current: false,
    },
  ],
  scheduling: {
    preferLocalComputers: true,
    whenUnavailable: "use-another-computer",
  },
  outerNames: { state: "off" },
  lead: {
    order: ["this-mac", "studio", "cloud-runner", "research-gpu"],
    acting: "this-mac",
    away: null,
    on: true,
  },
  pairing: {
    address: "this-mac.example.ts.net",
    addresses: [
      {
        origin: "http://192.168.1.20:4040",
        label: "Local network 192.168.1.20",
        trust: "none",
      },
      {
        origin: "https://192.168.1.20:4443",
        label: "Local network 192.168.1.20, encrypted",
        trust: "pinned-certificate",
      },
      {
        origin: "https://this-mac.example.ts.net",
        label: "Tailscale this-mac.example.ts.net",
        trust: "public-certificate",
      },
    ],
    certificateSha256:
      "3f1c9a0b7d2e4f6a8c1b3d5e7f9a0b2c4d6e8f0a1b3c5d7e9f1a2b4c6d8e0f2a",
  },
})

const defined = <T extends object>(patch: T): Partial<T> => {
  const changes: Partial<T> = {}
  for (const key in patch) {
    if (patch[key] !== undefined) changes[key] = patch[key]
  }
  return changes
}

const updating = (computer: ComputerRecord): ComputerRecord =>
  computer.update === undefined ||
  (computer.update.status !== "available" &&
    computer.update.status !== "failed")
    ? computer
    : {
        ...computer,
        update: {
          ...computer.update,
          status: "running",
          detail: `Updating to Outer ${computer.update.version}.`,
        },
      }

const pairFixture = (
  record: ComputersRecord,
  command: ComputersPairingCommand,
): ComputersRecord => {
  switch (command._tag) {
    case "remove":
      return {
        ...record,
        computers: record.computers.filter(
          (computer) => computer.id !== command.computerId,
        ),
      }
    case "resync":
      return {
        ...record,
        computers: record.computers.map((computer) => {
          if (computer.id !== command.computerId) return computer
          const { syncFault: _, ...rest } = computer
          return rest
        }),
      }
    case "update-outer":
      return {
        ...record,
        computers: record.computers.map((computer) =>
          computer.id === command.computerId ? updating(computer) : computer,
        ),
      }
    case "update-outer-all":
      return {
        ...record,
        computers: record.computers.map((computer) =>
          computer.removable || command.includeThisComputer
            ? updating(computer)
            : computer,
        ),
      }
    case "check-outer-all":
      return record
    case "remove-client":
      return {
        ...record,
        clients: record.clients.filter(
          (client) => client.id !== command.clientId,
        ),
      }
    case "outer-names":
      return {
        ...record,
        outerNames: { state: command.enabled ? "on" : "off" },
      }
    case "lead-order":
      return record.lead === undefined
        ? record
        : {
            ...record,
            lead: {
              ...record.lead,
              order: command.order,
              acting: command.order[0] ?? null,
              away: null,
            },
          }
    default:
      return command satisfies never
  }
}

/**
 * An in-memory fleet record: every observer receives it as its initial
 * publication, and each change republishes it live. A pairing it makes
 * waits for a device that never comes.
 */
export const makeComputersFixtureLayer = (
  initial: ComputersRecord = COMPUTERS_FIXTURE_RECORD,
): Layer.Layer<OuterClientComputers> =>
  Layer.sync(OuterClientComputers, () => {
    let record = initial
    let made = 0
    const subscribers = new Set<
      ResourceObserverPublisher<ComputersRecordEncoded>
    >()
    const publishRecord = () => {
      const encoded = encodeRecord(record)
      return Effect.forEach(
        Array.from(subscribers),
        (subscriber) => subscriber.live(encoded),
        { discard: true },
      )
    }
    const service: OuterClientComputersService = {
      observe: ({ publish }) =>
        Effect.gen(function* () {
          yield* publish.initial(encodeRecord(record))
          yield* publish.drain
          subscribers.add(publish)
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              subscribers.delete(publish)
            }),
          )
          yield* Effect.never
        }),
      updateComputer: ({
        computerId,
        patch,
      }: {
        computerId: string
        patch: ComputerPatch
      }) =>
        Effect.suspend(() => {
          if (
            !record.computers.some((computer) => computer.id === computerId)
          ) {
            return Effect.fail(computersUnavailable("computer-not-found"))
          }
          const changes = defined(patch)
          record = {
            ...record,
            computers: record.computers.map((computer) =>
              computer.id === computerId
                ? { ...computer, ...changes }
                : changes.defaultForNewTask === true
                  ? { ...computer, defaultForNewTask: false }
                  : computer,
            ),
          }
          return publishRecord()
        }),
      updateScheduling: ({ patch }: { patch: ComputersSchedulingPatch }) =>
        Effect.suspend(() => {
          const scheduling = record.scheduling
          if (scheduling === undefined)
            return Effect.fail(computersUnavailable("computers-unavailable"))
          record = {
            ...record,
            scheduling: { ...scheduling, ...defined(patch) },
          }
          return publishRecord()
        }),
      pair: (command: ComputersPairingCommand) =>
        Effect.suspend(() => {
          record = pairFixture(record, command)
          return publishRecord()
        }),
      makePairing: (kind) =>
        Effect.sync(() => {
          made += 1
          const pairingId = `fixture-pairing-${made}`
          return {
            pairingId,
            kind,
            code: kind === "client" ? "K7QF-2M9D" : "P3XW-8NRT",
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
          }
        }),
      pairingProgress: (pairingId) =>
        Effect.sync(() => ({
          pairingId,
          status: "waiting" as const,
          added: null,
        })),
    }
    return service
  })
