import { Buffer } from "node:buffer"
import {
  COMPUTER_TRANSCRIPTION_PEER_MAXIMUM_BYTES,
  COMPUTER_TRANSCRIPTION_PEER_PATH,
  type ComputerTranscriptionPeerReply,
  type ComputerTranscriptionPeerRequest,
  ComputerTranscriptionPeerRequestSchema,
  COMPUTER_TRANSCRIPTION_SCHEMA_VERSION,
} from "@outer/gate/contracts/computer-setup"
import { personRef } from "@outer/gate/contracts/context-identity"
import { Effect, Option, Schema } from "effect"
import { askComputer } from "#outer/fleet/computer-peer-request"
import { ComputerSetup } from "#outer/fleet/computer-setup"
import {
  livePluginSetups,
  reachableComputers,
} from "#outer/fleet/computer-setup-overview"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"

type TranscriptionPlacement =
  | { readonly kind: "here" }
  | {
      readonly kind: "elsewhere"
      readonly computers: ReadonlyArray<{
        readonly computerId: string
        readonly name: string
      }>
    }
  | { readonly kind: "nowhere"; readonly reason: string }

export function transcriptionPlacement(input: {
  readonly personId: string
  readonly pluginId: string
}) {
  return Effect.gen(function* () {
    const loaded = yield* Effect.serviceOption(LoadedPlugins)
    const setup = yield* Effect.serviceOption(ComputerSetup)
    if (Option.isNone(loaded) || Option.isNone(setup))
      return { kind: "here" } satisfies TranscriptionPlacement
    const plugin = (yield* loaded.value.current).plugins.find(
      (candidate) => candidate.pluginId === input.pluginId,
    )
    if (plugin?.artifact.manifest.computerSetup === undefined)
      return { kind: "here" } satisfies TranscriptionPlacement
    const here = yield* setup.value.entryOf(input.pluginId)
    if (here?.state === "ready")
      return { kind: "here" } satisfies TranscriptionPlacement
    const name = plugin.artifact.manifest.displayName
    const pairs = yield* OuterComputerPairingRepository
    const paired = yield* pairs.listActivePairedComputers({
      personId: input.personId,
    })
    const reachable = yield* reachableComputers(
      paired.map((pair) => pair.peer.computerId),
    )
    const asked = paired
      .filter((pair) => reachable.has(pair.peer.computerId))
      .map((pair) => ({
        computerId: pair.peer.computerId,
        name: pair.peer.displayName,
      }))
    const reads = yield* livePluginSetups({
      personId: input.personId,
      computers: asked,
    })
    const computers = asked.filter((computer) => {
      const read = reads.get(computer.computerId)
      return (
        read?.kind === "status" &&
        read.status.plugins?.some(
          (entry) =>
            entry.pluginId === input.pluginId && entry.state === "ready",
        ) === true
      )
    })
    if (computers.length > 0)
      return {
        kind: "elsewhere",
        computers,
      } satisfies TranscriptionPlacement
    const unreached = paired.length - asked.length
    return {
      kind: "nowhere",
      reason:
        unreached === 0
          ? `${name} is not set up on any of your computers. Set it up from ${name}'s page in Settings.`
          : `${name} is not set up on any of your computers this one can reach now. Set it up from ${name}'s page in Settings, or try again when your other computers can be reached.`,
    } satisfies TranscriptionPlacement
  })
}

export function transcribeOnAnotherComputer(input: {
  readonly personId: string
  readonly computers: ReadonlyArray<{
    readonly computerId: string
    readonly name: string
  }>
  readonly request: Omit<
    ComputerTranscriptionPeerRequest,
    "schemaVersion" | "person"
  >
}) {
  return Effect.gen(function* () {
    if (
      Buffer.byteLength(input.request.dataBase64) >
      COMPUTER_TRANSCRIPTION_PEER_MAXIMUM_BYTES
    )
      return {
        kind: "refused",
        message: "This clip is too long to pass to another computer.",
      } satisfies ComputerTranscriptionPeerReply
    const person = personRef(input.personId)
    const body = JSON.stringify(
      yield* Schema.encodeEffect(ComputerTranscriptionPeerRequestSchema)({
        schemaVersion: COMPUTER_TRANSCRIPTION_SCHEMA_VERSION,
        person,
        ...input.request,
      }),
    )
    const refusals: Array<string> = []
    for (const computer of input.computers) {
      const reply = yield* askComputer({
        person,
        computerId: computer.computerId,
        computerName: computer.name,
        path: COMPUTER_TRANSCRIPTION_PEER_PATH,
        body,
        request: "computer-transcription.request",
        reply: "computer-transcription.reply",
        timeout: "5 minutes",
      }).pipe(
        Effect.catch((cause) =>
          Effect.succeed({
            kind: "refused",
            message: cause.message,
          } satisfies ComputerTranscriptionPeerReply),
        ),
      )
      if (reply.kind === "transcribed") return reply
      refusals.push(`${computer.name}: ${reply.message}`)
    }
    return {
      kind: "refused",
      message: `No computer could transcribe this clip. ${refusals.join(" ")}`,
    } satisfies ComputerTranscriptionPeerReply
  })
}
