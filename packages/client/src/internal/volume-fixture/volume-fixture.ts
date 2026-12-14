import {
  VolumeResultSchema,
  type VolumeInput,
  type VolumeResult,
} from "@outer/gate/contracts/volume"
import { Schema } from "effect"
import type { AccountFolderEntry } from "#creation-data"

const FOLDER_ID = "volume:studio-renders-fixture"
const COMPUTERS = new Map([
  ["computer_fixture", "MacBook Pro"],
  ["computer_fixture_studio", "Mac Studio"],
])
const STEPS = 6
const STEP_BYTES = 16 * 1024 * 1024

type Details = Extract<VolumeResult, { readonly family: "volume" }>
type Move = Details["moves"][number]

const decode = Schema.decodeUnknownSync(VolumeResultSchema)

export function makeVolumeFixture() {
  let writer = "computer_fixture"
  let generation = 1
  let copied = 0
  let moves: ReadonlyArray<Move> = []
  const failure = (message: string) =>
    decode({
      _tag: "SpaceResourceFailure",
      code: "stale_revision",
      next: "refresh",
      message,
    })
  const reply = (move: Move, state: Move["state"], transferred = 0) => {
    const next = { ...move, state }
    moves = moves.map((item) =>
      item.operationId === move.operationId ? next : item,
    )
    return decode({ kind: "replication", move: next, transferred })
  }
  const entry = (): AccountFolderEntry => ({
    folderId: FOLDER_ID,
    displayName: "Studio renders",
    kind: "Volume",
    mode: "volume",
    boundOnly: true,
    family: "materializable_file_tree",
    owned: true,
    generation,
    spaceIds: [],
    locations: [
      {
        computerId: writer,
        role: "host",
        displayName: COMPUTERS.get(writer) ?? writer,
      },
      ...moves
        .filter(
          (move) => move.state === "ready" && move.generation === generation,
        )
        .map((move) => ({
          computerId: move.destination,
          role: "replica" as const,
          displayName: COMPUTERS.get(move.destination) ?? move.destination,
        })),
    ],
  })
  const run = (input: VolumeInput): VolumeResult => {
    if (input.action === "describe")
      return decode({
        protocol: 1,
        family: "volume",
        resource: {
          kind: "folder",
          schemaVersion: "outer.resource-ref.v1",
          id: FOLDER_ID,
          providerId: "outer.native.volume",
          owner: { kind: "context_identity", contextIdentityId: "fixture" },
        },
        displayName: "Studio renders",
        writer,
        here: "computer_fixture",
        registrationSource: "computer_fixture",
        generation,
        locations: entry().locations?.map((item) => item.computerId) ?? [],
        moves,
        acceptsMoves: true,
      })
    if (input.action !== "moveAt")
      return failure("This Volume operation is not part of the preview.")
    const { command } = input
    if (command.action === "replicate") {
      copied = 0
      const started = decode({
        kind: "replication",
        move: {
          operationId: command.operationId,
          source: writer,
          destination: command.destination,
          generation,
          state: "copying",
        },
        transferred: 0,
      })
      if ("kind" in started && started.kind === "replication")
        moves = [...moves, started.move]
      return started
    }
    const move = moves.find((item) => item.operationId === command.operationId)
    if (move === undefined) return failure("This move is no longer active.")
    if (command.action === "abort") return reply(move, "canceled")
    if (command.action === "advance") {
      copied += 1
      return reply(move, copied < STEPS ? "copying" : "ready", STEP_BYTES)
    }
    const confirmed = reply(move, "confirmed")
    writer = move.destination
    generation += 1
    return confirmed
  }
  return { entry, run }
}
