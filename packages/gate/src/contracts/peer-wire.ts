import {
  DeclaredRootPeerReplySchema,
  DeclaredRootPeerRequestSchema,
} from "@outer/gate/contracts/admit-submission"
import {
  ComputerLeadPeerReplySchema,
  ComputerLeadPeerRequestSchema,
} from "@outer/gate/contracts/computer-lead"
import {
  Data,
  Effect,
  Exit,
  Option,
  Predicate,
  Schema,
  type SchemaIssue,
} from "effect"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  CONTRACT_EVERY_ITEM,
  type ContractChange,
  type ContractRule,
  contractRule,
  contractExactPointers,
  contractSignedPointers,
} from "@outer/gate/contracts/contract-rule"
import {
  type ContractChain,
  contractRevisionsChain,
  translateContractValue,
} from "@outer/gate/contracts/contract-translation"
import {
  DevicePairingPeerReplySchema,
  DevicePairingPeerRequestSchema,
} from "@outer/gate/contracts/device-pairing"
import {
  FolderUploadPeerReplySchema,
  FolderUploadPeerRequestSchema,
} from "@outer/gate/contracts/folder-upload"
import {
  TaskBranchPeerReplySchema,
  TaskBranchPeerRequestSchema,
} from "@outer/gate/contracts/task-branch"
import {
  ComputerCallMediaPeerReplySchema,
  ComputerCallMediaPeerRequestSchema,
} from "@outer/gate/contracts/call-media"
import {
  ComputerSetupPeerReplySchema,
  ComputerSetupPeerRequestSchema,
  ComputerStatusChangedPeerNoticeSchema,
  ComputerStatusChangedPeerReplySchema,
  ComputerStatusPeerReplySchema,
  ComputerStatusPeerRequestSchema,
  ComputerPasswordCheckPeerReplySchema,
  ComputerPasswordCheckPeerRequestSchema,
  ComputerStoragePeerReplySchema,
  ComputerStoragePeerRequestSchema,
  ComputerTranscriptionPeerReplySchema,
  ComputerTranscriptionPeerRequestSchema,
  SpaceVmRebuildPeerReplySchema,
  SpacePlaceRunningPeerReplySchema,
  SpacePlaceRunningPeerRequestSchema,
  SpaceVmSetupStatusPeerReplySchema,
  SpaceVmSetupStatusPeerRequestSchema,
  SpaceVmRebuildPeerRequestSchema,
} from "@outer/gate/contracts/computer-setup"
import {
  ComputerAddressesPeerReplySchema,
  ComputerAddressesPeerRequestSchema,
  SignedComputerAddressesSchema,
} from "@outer/gate/contracts/computer-addresses"
import { FleetFactEnvelopeSchema } from "@outer/gate/contracts/fleet-fact"
import {
  SeatHandOverPeerReplySchema,
  SeatHandOverPeerRequestSchema,
} from "@outer/gate/contracts/fleet-seat"
import {
  FleetInstancePresenceSchema,
  FleetFactSyncOwnRequestSchema,
  FleetFactSyncOwnResponseSchema,
  FleetFactSyncContentRequestSchema,
  FleetFactSyncContentResponseSchema,
  FleetFactSyncMessageFileRequestSchema,
  FleetFactSyncPluginBuildRequestSchema,
  FleetFactSyncPluginBuildResponseSchema,
  FleetFeedSocketFrameSchema,
  FleetFactSyncOwnerRequestSchema,
  FleetFactSyncOwnerResponseSchema,
  FleetFactSyncPolicyRevisionRefusalSchema,
  FleetFactSyncRangesRequestSchema,
  FleetFactSyncRangesResponseSchema,
  FleetFactSyncRequesterTrustRefusalSchema,
  FleetFactSyncSpaceDeletedRefusalSchema,
  FleetFactSyncMemberRefusalSchema,
  FleetFactSyncFolderBundleRequestSchema,
  FleetFactSyncFolderBundleResponseSchema,
  FleetFactSyncMessageFileResponseSchema,
  FleetFactSyncFolderStreamRequestSchema,
  FLEET_FEED_SOCKET_CALL_PATHS,
  FLEET_FEED_SOCKET_FRAME_KINDS,
} from "@outer/gate/contracts/fleet-fact-sync"
import {
  FleetReplicaBootstrapRequestSchema,
  FleetSignedReplicaBootstrapSchema,
} from "@outer/gate/contracts/fleet-replica-bootstrap"
import {
  JournalCommandDeliveryReplySchema,
  JournalCommandDeliveryRequestSchema,
  JournalCommandOutcomeValueSchema,
  JournalCommandProbeReplySchema,
  JournalCommandRefusedSchema,
  JournalCommandTrustNeededSchema,
  JournalCommandTrustReplySchema,
  JournalCommandUnavailableSchema,
} from "@outer/gate/contracts/journal-command"
import { JOURNAL_COMMAND_KIND_SCHEMAS } from "@outer/gate/contracts/journal-command-kinds"
import {
  NetworkOptionsPeerReplySchema,
  NetworkOptionsPeerRequestSchema,
} from "@outer/gate/contracts/network-option"
import {
  ComputerPairHandoverInputSchema,
  ComputerPairHandoverRefusalSchema,
  ComputerPairHandoverResultSchema,
  ComputerPointerPublishRequestSchema,
  ComputerProofCompactPayloadSchema,
  ComputerProofCompactTokenSchema,
  PEER_PROTOCOL_OLDEST,
  PEER_PROTOCOL_VERSION,
  PeerCallUnknownSchema,
  PeerFieldsUnknownSchema,
  PeerProtocolRefusalSchema,
} from "@outer/gate/contracts/computer-pairing"
import {
  HarnessSessionPeerActionSchema,
  HarnessSessionPeerReplySchema,
  HarnessSessionPeerRequestSchema,
} from "@outer/gate/contracts/harness-session-peer"
import { PlaceOperationSchema } from "@outer/gate/contracts/place-call"
import {
  FolderCommitsPeerReplySchema,
  FolderCommitsPeerRequestSchema,
} from "@outer/gate/contracts/folder-commits"
import {
  PlaceNoticePeerReplySchema,
  PlaceNoticePeerRequestSchema,
  PlacePeerActionSchema,
  PlacePeerAppPlaceMethodSchema,
  PlacePeerReplySchema,
  PlacePeerCallRequestSchema,
  PlacePeerCopyRequestSchema,
} from "@outer/gate/contracts/place-peer"
import {
  PlaceAdministratorPeerReplySchema,
  PlaceAdministratorPeerRequestSchema,
} from "@outer/gate/contracts/space-messages"
import {
  FolderCapturePeerReplySchema,
  FolderCapturePeerRequestSchema,
  ManagedTreeEditsSchema,
} from "@outer/gate/contracts/space-folders"
import {
  ServedPortPeerReplySchema,
  ServedPortPeerRequestSchema,
} from "@outer/gate/contracts/served-port-peer"
import {
  ComputerServiceStreamDecisionSchema,
  ComputerServiceStreamEndSchema,
  ComputerServiceStreamRequestSchema,
  ComputerServiceStreamWindowSchema,
} from "@outer/gate/contracts/private-network"

import {
  TaskCreatePeerReplySchema,
  TaskCreatePeerRequestSchema,
} from "@outer/gate/contracts/task-graph"

const JOURNAL_COMMAND_KIND_MESSAGES = Object.fromEntries(
  Object.entries(JOURNAL_COMMAND_KIND_SCHEMAS).flatMap(([kind, parts]) =>
    Object.entries(parts).map(([part, schema]) => [
      `journal-command.${kind}.${part}`,
      schema,
    ]),
  ),
)

export const PEER_WIRE_SCHEMAS = {
  "computer-addresses.request": ComputerAddressesPeerRequestSchema,
  "computer-lead.request": ComputerLeadPeerRequestSchema,
  "computer-lead.reply": ComputerLeadPeerReplySchema,
  "computer-addresses.reply": ComputerAddressesPeerReplySchema,
  "computer-addresses.signed": SignedComputerAddressesSchema,
  "computer-setup.request": ComputerSetupPeerRequestSchema,
  "computer-setup.reply": ComputerSetupPeerReplySchema,
  "computer-status.request": ComputerStatusPeerRequestSchema,
  "computer-status.reply": ComputerStatusPeerReplySchema,
  "computer-status.changed": ComputerStatusChangedPeerNoticeSchema,
  "computer-status.changed-reply": ComputerStatusChangedPeerReplySchema,
  "computer-storage.request": ComputerStoragePeerRequestSchema,
  "computer-storage.reply": ComputerStoragePeerReplySchema,
  "computer-password-check.request": ComputerPasswordCheckPeerRequestSchema,
  "computer-password-check.reply": ComputerPasswordCheckPeerReplySchema,
  "computer-transcription.request": ComputerTranscriptionPeerRequestSchema,
  "computer-transcription.reply": ComputerTranscriptionPeerReplySchema,
  "computer-call-media.request": ComputerCallMediaPeerRequestSchema,
  "computer-call-media.reply": ComputerCallMediaPeerReplySchema,
  "folder-upload.request": FolderUploadPeerRequestSchema,
  "folder-upload.reply": FolderUploadPeerReplySchema,
  "computer-service.request": ComputerServiceStreamRequestSchema,
  "computer-service.decision": ComputerServiceStreamDecisionSchema,
  "computer-service.end": ComputerServiceStreamEndSchema,
  "computer-service.window": ComputerServiceStreamWindowSchema,
  "served-port.request": ServedPortPeerRequestSchema,
  "served-port.reply": ServedPortPeerReplySchema,
  "place-administrator.request": PlaceAdministratorPeerRequestSchema,
  "place-administrator.reply": PlaceAdministratorPeerReplySchema,
  "folder-capture.request": FolderCapturePeerRequestSchema,
  "folder-capture.reply": FolderCapturePeerReplySchema,
  "folder-commits.request": FolderCommitsPeerRequestSchema,
  "folder-commits.reply": FolderCommitsPeerReplySchema,
  "task-branch.request": TaskBranchPeerRequestSchema,
  "task-branch.reply": TaskBranchPeerReplySchema,
  "fact-sync.bootstrap.request": FleetReplicaBootstrapRequestSchema,
  "fact-sync.bootstrap.response": FleetSignedReplicaBootstrapSchema,
  "fact-sync.feed.frame": FleetFeedSocketFrameSchema,
  "fact-sync.owner.request": FleetFactSyncOwnerRequestSchema,
  "fact-sync.owner.response": FleetFactSyncOwnerResponseSchema,
  "fact-sync.own.request": FleetFactSyncOwnRequestSchema,
  "fact-sync.own.response": FleetFactSyncOwnResponseSchema,
  "fact-sync.streams.policy-revision-refusal":
    FleetFactSyncPolicyRevisionRefusalSchema,
  "fact-sync.policy-revision-refusal": FleetFactSyncPolicyRevisionRefusalSchema,
  "fact-sync.streams.requester-trust-refusal":
    FleetFactSyncRequesterTrustRefusalSchema,
  "fact-sync.streams.space-deleted-refusal":
    FleetFactSyncSpaceDeletedRefusalSchema,
  "fact-sync.member-refusal": FleetFactSyncMemberRefusalSchema,
  "fact-sync.ranges.request": FleetFactSyncRangesRequestSchema,
  "fact-sync.ranges.response": FleetFactSyncRangesResponseSchema,
  "fact-sync.content.request": FleetFactSyncContentRequestSchema,
  "fact-sync.content.response": FleetFactSyncContentResponseSchema,
  "fact-sync.stream.request": FleetFactSyncFolderStreamRequestSchema,
  "fact-sync.stream.tree-edits": ManagedTreeEditsSchema,
  "fact-sync.blob.message-file.request": FleetFactSyncMessageFileRequestSchema,
  "fact-sync.blob.message-file.response":
    FleetFactSyncMessageFileResponseSchema,
  "fact-sync.blob.plugin-build.request": FleetFactSyncPluginBuildRequestSchema,
  "fact-sync.blob.plugin-build.response":
    FleetFactSyncPluginBuildResponseSchema,
  "fact-sync.blob.folder-bundle.request":
    FleetFactSyncFolderBundleRequestSchema,
  "fact-sync.blob.folder-bundle.response":
    FleetFactSyncFolderBundleResponseSchema,
  "fact-sync.instance.request": FleetInstancePresenceSchema,
  "fact-sync.instance.response": FleetInstancePresenceSchema,
  "fleet-fact.envelope": FleetFactEnvelopeSchema,
  "journal-command.request": JournalCommandDeliveryRequestSchema,
  "journal-command.reply": JournalCommandDeliveryReplySchema,
  "journal-command.probe-reply": JournalCommandProbeReplySchema,
  "journal-command.trust-reply": JournalCommandTrustReplySchema,
  "journal-command.trust-needed": JournalCommandTrustNeededSchema,
  "journal-command.refused": JournalCommandRefusedSchema,
  "journal-command.unavailable": JournalCommandUnavailableSchema,
  "journal-command.outcome": JournalCommandOutcomeValueSchema,
  ...JOURNAL_COMMAND_KIND_MESSAGES,
  "network-options.request": NetworkOptionsPeerRequestSchema,
  "network-options.reply": NetworkOptionsPeerReplySchema,
  "device-pairing.request": DevicePairingPeerRequestSchema,
  "device-pairing.reply": DevicePairingPeerReplySchema,
  "computer-pair-handover.request": ComputerPairHandoverInputSchema,
  "computer-pair-handover.reply": ComputerPairHandoverResultSchema,
  "computer-pair-handover.refusal": ComputerPairHandoverRefusalSchema,
  "computer-pointer.request": ComputerPointerPublishRequestSchema,
  "computer-proof.compact.token": ComputerProofCompactTokenSchema,
  "computer-proof.compact.payload": ComputerProofCompactPayloadSchema,
  "peer-protocol.refusal": PeerProtocolRefusalSchema,
  "peer-call.unknown": PeerCallUnknownSchema,
  "peer-fields.unknown": PeerFieldsUnknownSchema,
  "place.request": PlacePeerCallRequestSchema,
  "place-copy.request": PlacePeerCopyRequestSchema,
  "place.reply": PlacePeerReplySchema,
  "place-notice.request": PlaceNoticePeerRequestSchema,
  "place-notice.reply": PlaceNoticePeerReplySchema,
  "harness-session.request": HarnessSessionPeerRequestSchema,
  "harness-session.reply": HarnessSessionPeerReplySchema,
  "seat-hand-over.request": SeatHandOverPeerRequestSchema,
  "seat-hand-over.reply": SeatHandOverPeerReplySchema,
  "task-create.request": TaskCreatePeerRequestSchema,
  "task-create.reply": TaskCreatePeerReplySchema,
  "declared-root.request": DeclaredRootPeerRequestSchema,
  "declared-root.reply": DeclaredRootPeerReplySchema,
  "space-vm-rebuild.request": SpaceVmRebuildPeerRequestSchema,
  "space-vm-rebuild.reply": SpaceVmRebuildPeerReplySchema,
  "space-vm-setup-status.request": SpaceVmSetupStatusPeerRequestSchema,
  "space-vm-setup-status.reply": SpaceVmSetupStatusPeerReplySchema,
  "space-place-running.request": SpacePlaceRunningPeerRequestSchema,
  "space-place-running.reply": SpacePlaceRunningPeerReplySchema,
} satisfies Readonly<Record<string, Schema.Top>>

export type PeerWireMessage = keyof typeof PEER_WIRE_SCHEMAS

const STORED_AS_RECEIVED: ReadonlySet<string> = new Set([
  "fleet-fact.envelope",
  "fact-sync.stream.tree-edits",
  "journal-command.outcome",
  ...Object.keys(JOURNAL_COMMAND_KIND_MESSAGES),
])

const SIGNATURE_CARRIERS: ReadonlySet<string> = new Set([
  "computer-proof.compact.token",
])

export function peerWireExactBodies(
  name: PeerWireMessage,
): ReadonlyArray<ReadonlyArray<string>> {
  return contractExactPointers(PEER_WIRE_SCHEMAS[name])
}

export function peerWireKeptExact(name: PeerWireMessage): boolean {
  return (
    STORED_AS_RECEIVED.has(name) ||
    SIGNATURE_CARRIERS.has(name) ||
    peerWireExactBodies(name).some((pointer) => pointer.length === 0)
  )
}

export type PeerCallKind = {
  readonly at: ReadonlyArray<string>
  readonly answerAt?: ReadonlyArray<string>
  readonly known: ReadonlySet<string>
}

export type PeerCallKinds = {
  readonly answeredBy?: PeerWireMessage
  readonly kinds: ReadonlyArray<PeerCallKind>
}

function callKindsOf(union: {
  readonly members: ReadonlyArray<{
    readonly fields: {
      readonly kind:
        | { readonly literal: string }
        | { readonly literals: ReadonlyArray<string> }
    }
  }>
}): ReadonlySet<string> {
  return new Set(
    union.members.flatMap(({ fields: { kind } }) =>
      "literal" in kind ? [kind.literal] : kind.literals,
    ),
  )
}

export const PEER_CALL_KINDS = {
  "place.request": {
    answeredBy: "place.reply",
    kinds: [
      {
        at: ["action", "kind"],
        answerAt: ["kind"],
        known: callKindsOf(PlacePeerActionSchema),
      },
      {
        at: ["action", "operation", "kind"],
        answerAt: ["result", "answer", "kind"],
        known: callKindsOf(PlaceOperationSchema),
      },
      {
        at: ["action", "method"],
        known: new Set(PlacePeerAppPlaceMethodSchema.literals),
      },
    ],
  },
  "fact-sync.feed.frame": {
    kinds: [
      { at: ["kind"], known: new Set(FLEET_FEED_SOCKET_FRAME_KINDS) },
      { at: ["path"], known: new Set(FLEET_FEED_SOCKET_CALL_PATHS) },
    ],
  },
  "harness-session.request": {
    answeredBy: "harness-session.reply",
    kinds: [
      {
        at: ["action", "kind"],
        answerAt: ["kind"],
        known: callKindsOf(HarnessSessionPeerActionSchema),
      },
    ],
  },
} satisfies Partial<Record<PeerWireMessage, PeerCallKinds>>

function valueAt(
  input: GatewayUnknownValue,
  tokens: ReadonlyArray<string>,
): GatewayUnknownValue {
  return tokens.reduce(
    (found, token) =>
      Predicate.hasProperty(found, token) ? found[token] : undefined,
    input,
  )
}

export function peerCallKindsOf(
  name: PeerWireMessage,
): PeerCallKinds | undefined {
  return Object.entries(PEER_CALL_KINDS).find(
    ([request]) => request === name,
  )?.[1]
}

export function peerCallKindUnknown(
  name: PeerWireMessage,
  input: GatewayUnknownValue,
): string | null {
  for (const call of peerCallKindsOf(name)?.kinds ?? []) {
    const kind = valueAt(input, call.at)
    if (typeof kind === "string" && !call.known.has(kind)) return kind
  }
  return null
}

type PeerWireSchemas = typeof PEER_WIRE_SCHEMAS

export function isPeerWireMessage(name: string): name is PeerWireMessage {
  return Object.hasOwn(PEER_WIRE_SCHEMAS, name)
}
export type PeerWireType<N extends PeerWireMessage> = PeerWireSchemas[N]["Type"]

function insideExactBody(
  path: ReadonlyArray<string>,
  exact: ReadonlyArray<ReadonlyArray<string>>,
): boolean {
  return exact.some(
    (body) =>
      body.length < path.length &&
      body.every(
        (token, index) =>
          token === CONTRACT_EVERY_ITEM || token === path[index],
      ),
  )
}

const UNKNOWN_KEYS_TAKEN_OUT = 256

type UnknownKeys = {
  readonly keys: ReadonlyArray<ReadonlyArray<string>>
  readonly tooMany: boolean
}

function unknownKeysOutside(
  issue: SchemaIssue.Issue,
  exact: ReadonlyArray<ReadonlyArray<string>>,
): UnknownKeys {
  const seen = { count: 0 }
  const keys = collectUnknownKeys(issue, [], exact, seen)
  return { keys, tooMany: seen.count > UNKNOWN_KEYS_TAKEN_OUT }
}

function collectUnknownKeys(
  issue: SchemaIssue.Issue,
  path: ReadonlyArray<string>,
  exact: ReadonlyArray<ReadonlyArray<string>>,
  seen: { count: number },
): ReadonlyArray<ReadonlyArray<string>> {
  switch (issue._tag) {
    case "Pointer":
      return collectUnknownKeys(
        issue.issue,
        [
          ...path,
          ...issue.path.map((token) =>
            typeof token === "number" || /^\d+$/u.test(String(token))
              ? CONTRACT_EVERY_ITEM
              : String(token),
          ),
        ],
        exact,
        seen,
      )
    case "Composite": {
      const distinct = new Map<string, ReadonlyArray<string>>()
      for (const inner of issue.issues)
        for (const key of collectUnknownKeys(inner, path, exact, seen))
          distinct.set(JSON.stringify(key), key)
      return [...distinct.values()]
    }
    case "AnyOf":
      return undeclaredByEveryMember(
        issue.issues.map((inner) =>
          collectUnknownKeys(inner, path, exact, seen),
        ),
      )
    case "Encoding":
      return collectUnknownKeys(issue.issue, path, exact, seen)
    case "UnexpectedKey":
      seen.count += 1
      return insideExactBody(path, exact) ? [] : [path]
    default:
      return []
  }
}

function prefixesOf(key: ReadonlyArray<string>): ReadonlyArray<string> {
  return key.map((_, index) => JSON.stringify(key.slice(0, index + 1)))
}

function undeclaredByEveryMember(
  members: ReadonlyArray<ReadonlyArray<ReadonlyArray<string>>>,
): ReadonlyArray<ReadonlyArray<string>> {
  const named = members.map(
    (keys) => new Set(keys.map((key) => JSON.stringify(key))),
  )
  const candidates = new Map(
    members.flat().map((key) => [JSON.stringify(key), key] as const),
  )
  return [...candidates.values()].filter((key) => {
    const prefixes = prefixesOf(key)
    return named.every((keys) => prefixes.some((prefix) => keys.has(prefix)))
  })
}

type KeyTree = Map<string, KeyTree | null>

function keyTreeOf(keys: ReadonlyArray<ReadonlyArray<string>>): KeyTree {
  const root: KeyTree = new Map()
  for (const key of keys) {
    let node = root
    for (const [index, token] of key.entries()) {
      if (index === key.length - 1) {
        node.set(token, null)
        break
      }
      const next = node.get(token)
      if (next === null) break
      const child: KeyTree = next ?? new Map()
      node.set(token, child)
      node = child
    }
  }
  return root
}

function withoutKeys(
  value: GatewayUnknownValue,
  tree: KeyTree,
): GatewayUnknownValue {
  if (typeof value !== "object" || value === null) return value
  const every = tree.get(CONTRACT_EVERY_ITEM)
  if (Array.isArray(value))
    return value.map((item, index) => {
      const below = tree.has(String(index)) ? tree.get(String(index)) : every
      return below === undefined || below === null
        ? item
        : withoutKeys(item, below)
    })
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, inner]) => {
      const below = tree.has(key)
        ? tree.get(key)
        : /^\d+$/u.test(key)
          ? every
          : undefined
      if (below === undefined) return [[key, inner]]
      return below === null ? [] : [[key, withoutKeys(inner, below)]]
    }),
  )
}

export class PeerFieldsNotUnderstood extends Data.TaggedError(
  "PeerFieldsNotUnderstood",
)<{
  readonly message: PeerWireMessage
  readonly fields: ReadonlyArray<string>
}> {}

const JOURNAL_COMMAND_PAYLOAD = /^journal-command\.[a-z.-]+\.payload$/u

export function peerWireRefusesUnknownFields(name: PeerWireMessage): boolean {
  return name.endsWith(".request") || JOURNAL_COMMAND_PAYLOAD.test(name)
}

export function peerWireRefusableBodies(
  name: PeerWireMessage,
): ReadonlyArray<ReadonlyArray<string>> {
  if (!peerWireRefusesUnknownFields(name)) return []
  const signed = contractSignedPointers(PEER_WIRE_SCHEMAS[name])
  if (signed.some((pointer) => pointer.length === 0)) return []
  return (peerWireKeptExact(name) ? [[]] : peerWireExactBodies(name)).filter(
    (body) =>
      !insideExactBody(body, signed) &&
      !signed.some(
        (pointer) =>
          pointer.length === body.length &&
          pointer.every((token, at) => token === body[at]),
      ),
  )
}

const FIELDS_NAMED = 16

export type PeerContractRule = ContractRule & {
  readonly peerProtocol: number
}

export function peerRuleChainProblem(
  rule: PeerContractRule,
  message: PeerWireMessage,
): string | undefined {
  return Effect.runSync(
    Effect.try({
      try: () => {
        for (const upward of [true, false])
          contractRevisionsChain({
            revisions: [[rule]],
            upward,
            signed: peerWireExactBodies(message),
          })
      },
      catch: (cause) =>
        cause instanceof Error ? cause.message : String(cause),
    }).pipe(
      Effect.match({
        onFailure: (problem): string | undefined => problem,
        onSuccess: () => undefined,
      }),
    ),
  )
}

export function peerMessageChainProblem(
  message: PeerWireMessage,
): string | undefined {
  return Effect.runSync(
    Effect.try({
      try: () => {
        peerChain(message, PEER_PROTOCOL_OLDEST, true)
        peerChain(message, PEER_PROTOCOL_OLDEST, false)
      },
      catch: (cause) =>
        cause instanceof Error ? cause.message : String(cause),
    }).pipe(
      Effect.match({
        onFailure: (problem): string | undefined => problem,
        onSuccess: () => undefined,
      }),
    ),
  )
}

export function peerContractRule(input: {
  readonly id: string
  readonly message: PeerWireMessage
  readonly peerProtocol: number
  readonly pointer: string
  readonly change: ContractChange
}): PeerContractRule {
  return {
    ...contractRule({
      id: `peer.${input.message}.${input.id}`,
      message: `peer:${input.message}`,
      direction: "request",
      pointer: input.pointer,
      change: input.change,
    }),
    peerProtocol: input.peerProtocol,
  }
}

export const PEER_CONTRACT_RULES: ReadonlyArray<PeerContractRule> = []

export const PEER_SENT_UNTRANSLATED = [
  "peer-protocol.refusal",
  "computer-service.request",
  "computer-pair-handover.refusal",
  "fact-sync.policy-revision-refusal",
  "fact-sync.streams.policy-revision-refusal",
  "journal-command.trust-needed",
] as const satisfies ReadonlyArray<PeerWireMessage>

export const PEER_REQUESTS_ASKED = [
  "computer-call-media.request",
  "computer-lead.request",
  "computer-password-check.request",
  "computer-setup.request",
  "computer-status.changed",
  "computer-status.request",
  "computer-storage.request",
  "computer-transcription.request",
  "declared-root.request",
  "device-pairing.request",
  "folder-capture.request",
  "folder-commits.request",
  "folder-upload.request",
  "harness-session.request",
  "network-options.request",
  "place-notice.request",
  "place-copy.request",
  "place.request",
  "seat-hand-over.request",
  "served-port.request",
  "space-place-running.request",
  "space-vm-rebuild.request",
  "space-vm-setup-status.request",
  "task-branch.request",
  "task-create.request",
] as const satisfies ReadonlyArray<PeerWireMessage>

export const PEER_ASKED_REPLIES = {
  "computer-call-media.request": "computer-call-media.reply",
  "computer-lead.request": "computer-lead.reply",
  "computer-password-check.request": "computer-password-check.reply",
  "computer-setup.request": "computer-setup.reply",
  "computer-status.changed": "computer-status.changed-reply",
  "computer-status.request": "computer-status.reply",
  "computer-storage.request": "computer-storage.reply",
  "computer-transcription.request": "computer-transcription.reply",
  "declared-root.request": "declared-root.reply",
  "device-pairing.request": "device-pairing.reply",
  "folder-capture.request": "folder-capture.reply",
  "folder-commits.request": "folder-commits.reply",
  "folder-upload.request": "folder-upload.reply",
  "harness-session.request": "harness-session.reply",
  "network-options.request": "network-options.reply",
  "place-notice.request": "place-notice.reply",
  "place-copy.request": "place.reply",
  "place.request": "place.reply",
  "seat-hand-over.request": "seat-hand-over.reply",
  "served-port.request": "served-port.reply",
  "space-place-running.request": "space-place-running.reply",
  "space-vm-rebuild.request": "space-vm-rebuild.reply",
  "space-vm-setup-status.request": "space-vm-setup-status.reply",
  "task-branch.request": "task-branch.reply",
  "task-create.request": "task-create.reply",
} as const satisfies Readonly<
  Record<(typeof PEER_REQUESTS_ASKED)[number], PeerWireMessage>
>

export type PeerRequestAsked = (typeof PEER_REQUESTS_ASKED)[number]
export type PeerAskedReply<Q extends PeerRequestAsked> =
  (typeof PEER_ASKED_REPLIES)[Q]

export function peerRequestAsked(name: string): name is PeerRequestAsked {
  return PEER_REQUESTS_ASKED.some((asked) => asked === name)
}

export type PeerMustUnderstand = {
  readonly id: string
  readonly message: PeerWireMessage
  readonly peerProtocol: number
  readonly at: ReadonlyArray<string>
  readonly what: string
  readonly withheld: "field" | "unit"
}

export const PEER_MUST_UNDERSTAND: ReadonlyArray<PeerMustUnderstand> = [
  {
    id: "copy-disk",
    message: "place.request",
    peerProtocol: 91,
    at: ["action", "copies", CONTRACT_EVERY_ITEM, "disk"],
    what: "a copy's ask to start from its Folder's disk image",
    withheld: "field",
  },
]

function presentAt(
  value: GatewayUnknownValue,
  tokens: ReadonlyArray<string>,
): boolean {
  const [token, ...rest] = tokens
  if (token === undefined) return value !== undefined
  if (token === CONTRACT_EVERY_ITEM)
    return Array.isArray(value)
      ? value.some((item) => presentAt(item, rest))
      : Predicate.isObject(value) &&
          Object.values(value).some((item) => presentAt(item, rest))
  return Predicate.hasProperty(value, token) && presentAt(value[token], rest)
}

export function peerWireAsksUnderstanding(
  name: PeerWireMessage,
  agreed: number,
): boolean {
  return (
    agreed < PEER_PROTOCOL_VERSION &&
    PEER_MUST_UNDERSTAND.some(
      (rule) => rule.message === name && agreed < rule.peerProtocol,
    )
  )
}

export function peerWireTranslates(
  name: PeerWireMessage,
  agreed: number,
): boolean {
  return (
    peerWireAsksUnderstanding(name, agreed) ||
    peerChain(name, agreed, false) !== null
  )
}

export function peerWireNotUnderstood(
  name: PeerWireMessage,
  agreed: number,
  value: GatewayUnknownValue,
): PeerMustUnderstand | undefined {
  return PEER_MUST_UNDERSTAND.find(
    (rule) =>
      rule.message === name &&
      rule.withheld === "unit" &&
      agreed < rule.peerProtocol &&
      presentAt(value, rule.at),
  )
}

function withoutAt(
  value: GatewayUnknownValue,
  tokens: ReadonlyArray<string>,
): GatewayUnknownValue {
  const [token, ...rest] = tokens
  if (token === undefined || !Predicate.isObject(value)) return value
  if (token === CONTRACT_EVERY_ITEM)
    return Array.isArray(value)
      ? value.map((item) => withoutAt(item, rest))
      : Object.fromEntries(
          Object.entries(value).map(([key, item]) => [
            key,
            withoutAt(item, rest),
          ]),
        )
  if (Array.isArray(value) || !Object.hasOwn(value, token)) return value
  if (rest.length === 0) {
    const { [token]: _gone, ...kept } = value
    return kept
  }
  return { ...value, [token]: withoutAt(value[token], rest) }
}

export function peerWireWithoutFields(
  name: PeerWireMessage,
  agreed: number,
  value: GatewayUnknownValue,
): GatewayUnknownValue {
  return PEER_MUST_UNDERSTAND.filter(
    (rule) =>
      rule.message === name &&
      rule.withheld === "field" &&
      agreed < rule.peerProtocol,
  ).reduce((stripped, rule) => withoutAt(stripped, rule.at), value)
}

export function peerWireUnitsHeld(
  name: PeerWireMessage,
  agreed: number,
  prefix: ReadonlyArray<string>,
  items: ReadonlyArray<GatewayUnknownValue>,
): ReadonlyArray<{
  readonly index: number
  readonly rule: PeerMustUnderstand
}> {
  const rules = PEER_MUST_UNDERSTAND.filter(
    (rule) =>
      rule.message === name &&
      rule.withheld === "unit" &&
      agreed < rule.peerProtocol &&
      rule.at.length > prefix.length &&
      prefix.every((token, at) => rule.at[at] === token),
  )
  return items.flatMap((item, index) => {
    const rule = rules.find((each) =>
      presentAt(item, each.at.slice(prefix.length)),
    )
    return rule === undefined ? [] : [{ index, rule }]
  })
}

const peerChains = new Map<string, ContractChain | null>()

function peerChain(
  name: PeerWireMessage,
  agreed: number,
  upward: boolean,
): ContractChain | null {
  if (agreed >= PEER_PROTOCOL_VERSION) return null
  const route = `${name}\u0000${agreed}\u0000${upward}`
  const known = peerChains.get(route)
  if (known !== undefined) return known
  const rules = PEER_CONTRACT_RULES.filter(
    (rule) =>
      rule.message === `peer:${name}` &&
      rule.peerProtocol > agreed &&
      rule.peerProtocol <= PEER_PROTOCOL_VERSION,
  )
  const protocols = [...new Set(rules.map((rule) => rule.peerProtocol))].sort(
    (left, right) => (upward ? left - right : right - left),
  )
  const chain =
    protocols.length === 0
      ? null
      : contractRevisionsChain({
          revisions: protocols.map((protocol) =>
            rules.filter((rule) => rule.peerProtocol === protocol),
          ),
          upward,
          signed: peerWireExactBodies(name),
        })
  peerChains.set(route, chain)
  return chain
}

export function peerWireFromOlder(
  name: PeerWireMessage,
  agreed: number,
  value: GatewayUnknownValue,
): GatewayUnknownValue {
  const chain = peerChain(name, agreed, true)
  return chain === null ? value : translateContractValue(chain, value)
}

export function peerWireForOlder(
  name: PeerWireMessage,
  agreed: number,
  value: GatewayUnknownValue,
): GatewayUnknownValue {
  const chain = peerChain(name, agreed, false)
  return chain === null ? value : translateContractValue(chain, value)
}

export function encodePeerMessage<N extends PeerWireMessage>(name: N) {
  const encode = Schema.encodeEffect(PEER_WIRE_SCHEMAS[name])
  return (value: PeerWireType<N>, agreed: number) =>
    encode(value).pipe(
      Effect.map((encoded) => peerWireForOlder(name, agreed, encoded)),
    )
}

export function decodePeerMessage<N extends PeerWireMessage>(
  name: N,
): (
  input: GatewayUnknownValue,
  agreed: number,
) => Effect.Effect<
  PeerWireType<N>,
  Schema.SchemaError | PeerFieldsNotUnderstood
> {
  const schema: Schema.Decoder<PeerWireType<N>> = PEER_WIRE_SCHEMAS[name]
  const exact = Schema.decodeUnknownExit(schema, {
    onExcessProperty: "error",
  })
  const keptExact = peerWireKeptExact(name)
  const exactBodies = keptExact ? [[]] : peerWireExactBodies(name)
  const signedBodies = contractSignedPointers(schema)
  const refusable = peerWireRefusableBodies(name)
  const everyIssue = Schema.decodeUnknownEffect(schema, {
    onExcessProperty: "error",
    errors: "all",
  })
  const tolerated = (
    input: GatewayUnknownValue,
    refused: Exit.Exit<PeerWireType<N>, Schema.SchemaError>,
  ): Effect.Effect<
    PeerWireType<N>,
    Schema.SchemaError | PeerFieldsNotUnderstood
  > =>
    everyIssue(input).pipe(
      Effect.matchEffect({
        onSuccess: () => refused,
        onFailure: (
          every,
        ): Effect.Effect<
          PeerWireType<N>,
          Schema.SchemaError | PeerFieldsNotUnderstood
        > => {
          const unknown = unknownKeysOutside(every.issue, [])
          if (unknown.keys.length === 0) return refused
          const inside = unknown.keys.filter((key) =>
            insideExactBody(key, exactBodies),
          )
          if (inside.length > 0) {
            const named = inside.every(
              (key) =>
                insideExactBody(key, refusable) &&
                !insideExactBody(key, signedBodies),
            )
            if (!named) return refused
            const readable = exact(withoutKeys(input, keyTreeOf(unknown.keys)))
            return Exit.isSuccess(readable)
              ? Effect.fail(
                  new PeerFieldsNotUnderstood({
                    message: name,
                    fields: inside
                      .slice(0, FIELDS_NAMED)
                      .map((key) => `/${key.join("/")}`),
                  }),
                )
              : refused
          }
          if (keptExact || unknown.tooMany) return refused
          const stripped = exact(withoutKeys(input, keyTreeOf(unknown.keys)))
          return Exit.isSuccess(stripped) ? stripped : refused
        },
      }),
    )
  return (received: GatewayUnknownValue, agreed: number) => {
    const input = peerWireFromOlder(name, agreed, received)
    const decoded = exact(input)
    return Exit.isSuccess(decoded) ? decoded : tolerated(input, decoded)
  }
}

const decodeJsonText = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
)

export function decodePeerMessageText<N extends PeerWireMessage>(
  name: N,
): (
  text: string,
  agreed: number,
) => Effect.Effect<
  PeerWireType<N>,
  Schema.SchemaError | PeerFieldsNotUnderstood
> {
  const decode = decodePeerMessage(name)
  return (text: string, agreed: number) =>
    decodeJsonText(text).pipe(Effect.flatMap((value) => decode(value, agreed)))
}

export function decodePeerMessageOption<N extends PeerWireMessage>(
  name: N,
): (
  input: GatewayUnknownValue,
  agreed: number,
) => Option.Option<PeerWireType<N>> {
  const decode = decodePeerMessage(name)
  return (input, agreed) => Effect.runSync(Effect.option(decode(input, agreed)))
}

export function decodePeerMessageTextOption<N extends PeerWireMessage>(
  name: N,
): (text: string, agreed: number) => Option.Option<PeerWireType<N>> {
  const decode = decodePeerMessageText(name)
  return (text, agreed) => Effect.runSync(Effect.option(decode(text, agreed)))
}

const decodeAnsweredText = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ ok: Schema.Literal(true), data: Schema.Unknown }),
  ),
)

export function decodePeerAnswerText<N extends PeerWireMessage>(
  name: N,
): (
  text: string,
  agreed: number,
) => Effect.Effect<
  { readonly data: PeerWireType<N> },
  Schema.SchemaError | PeerFieldsNotUnderstood
> {
  const decode = decodePeerMessage(name)
  return (text: string, agreed: number) =>
    decodeAnsweredText(text).pipe(
      Effect.flatMap((answered) => decode(answered.data, agreed)),
      Effect.map((data) => ({ data })),
    )
}
