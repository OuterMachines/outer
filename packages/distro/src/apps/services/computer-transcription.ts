import { Buffer } from "node:buffer"
import type { GatewayRecord } from "@outer/gate"
import { ServiceExecutionPolicySchema } from "@outer/gate/contracts/space-resources"
import {
  type GatewayPluginRuntimeSource,
  metadataString,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"
import {
  COMPUTER_TRANSCRIPTION_PEER_MAXIMUM_BYTES,
  type ComputerTranscriptionPeerReply,
  type ComputerTranscriptionPeerRequest,
  COMPUTER_TRANSCRIPTION_SCHEMA_VERSION,
} from "@outer/gate/contracts/computer-setup"
import { personRef } from "@outer/gate/contracts/context-identity"
import { Duration, Effect, Option, Schema } from "effect"
import { askComputerService } from "#outer/fleet/computer-services"
import { ComputerSetup } from "#outer/fleet/computer-setup"
import {
  livePluginSetups,
  reachableComputers,
} from "#outer/fleet/computer-setup-overview"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"

export function transcriptionBinding(
  sources: readonly GatewayPluginRuntimeSource[],
  id: string,
) {
  const matches = sources.flatMap((source) =>
    sourceProviderCapabilities(source, "transcription_service")
      .filter(
        (record) =>
          (metadataString(record.transcriptionServiceId) ??
            metadataString(record.id)) === id,
      )
      .map((record) => ({ source, record })),
  )
  return matches.length === 1 ? matches[0] : undefined
}

export function transcriptionProcessing(record: GatewayRecord) {
  const local = record.localEngine === true
  const external = record.modelEgress !== undefined
  if (local && external) return "unavailable"
  if (record.execution === undefined)
    return local ? "local" : external ? "external" : "legacy"
  const execution = Schema.decodeUnknownOption(ServiceExecutionPolicySchema, {
    onExcessProperty: "error",
  })(record.execution)
  if (Option.isNone(execution)) return "unavailable"
  const { mode, residency, network } = execution.value
  if (
    mode === "hosted" &&
    local &&
    residency === "local" &&
    network === "inherit"
  )
    return "local"
  if (
    mode === "hosted" &&
    external &&
    residency === "external" &&
    network === "brokered"
  )
    return "external"
  if (
    mode === "distributed" &&
    !local &&
    !external &&
    network === "locked" &&
    residency !== "external"
  )
    return "file"
  return "unavailable"
}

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
  readonly processing: ReturnType<typeof transcriptionProcessing>
}) {
  return Effect.gen(function* () {
    if (input.processing === "unavailable" || input.processing === "file")
      return {
        kind: "nowhere",
        reason:
          input.processing === "file"
            ? "This transcription service accepts committed Folder files through a declared tool job. Choose a dictation service on this computer for a recording."
            : "This transcription service has no compatible processing policy.",
      } satisfies TranscriptionPlacement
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
    if (input.processing !== "legacy")
      return {
        kind: "nowhere",
        reason: `${name} needs setup on this computer. No audio was sent to another computer.`,
      } satisfies TranscriptionPlacement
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
        read.status.plugins.some(
          (entry) =>
            entry.pluginId === input.pluginId && entry.state === "ready",
        )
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
  readonly processing: "legacy"
  readonly computers: Extract<
    TranscriptionPlacement,
    { kind: "elsewhere" }
  >["computers"]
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
    const value: ComputerTranscriptionPeerRequest = {
      schemaVersion: COMPUTER_TRANSCRIPTION_SCHEMA_VERSION,
      person: personRef(input.personId),
      ...input.request,
    }
    const refusals: Array<string> = []
    for (const computer of input.computers) {
      const reply = yield* askComputerService({
        personId: input.personId,
        computerId: computer.computerId,
        computerName: computer.name,
        service: "transcription",
        name: "computer-transcription.request",
        value,
        within: Duration.minutes(5),
        lane: "bulk",
        what: "Transcribing this clip",
        cannot: "transcribe a clip",
        changes: false,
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
