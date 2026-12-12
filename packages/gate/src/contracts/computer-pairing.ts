import { RecipientPublicKeySchema } from "@outer/gate/contracts/recipient-envelope"
import { KEPT_EXACT_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import {
  ContextIdentityIdSchema,
  type ContextIdentityRef,
  ContextIdentityRefSchema,
  ContextIdentitySchema,
  ContextMemberVoucherIssuedSchema,
} from "@outer/gate/contracts/context-identity"
import {
  ComputerIdSchema,
  type ComputerIdentity,
  ComputerIdentityRefSchema,
  ComputerIdentitySchema,
} from "@outer/gate/contracts/computer-identity"
import { Context as EffectContext, Schema } from "effect"
import {
  type GatewayServiceEffect,
  GatewayNonEmptyStringSchema,
} from "@outer/gate/contracts/common"
import { SIGNED_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import {
  ComputerAddressRouteKindSchema,
  SignedComputerAddressesSchema,
} from "@outer/gate/contracts/computer-addresses"
import {
  ComputerLeadOverviewSchema,
  ComputerOfflineChoiceSchema,
  ComputerOfflineViewSchema,
} from "@outer/gate/contracts/computer-lead"
import { LeadComputerStatusViewSchema } from "@outer/gate/contracts/lead-computer-status"
import { LeadConnectionViewSchema } from "@outer/gate/contracts/lead-connection"
import { PairingCodeSchema } from "@outer/gate/contracts/device-pairing"
import { GatewayPointerDocument } from "@outer/gate/host"

export const COMPUTER_PAIR_REQUEST_LIFETIME_MS = 600_000
export const COMPUTER_PROOF_MAXIMUM_LIFETIME_MS = 300_000
export const COMPUTER_PAIR_REQUEST_STATEMENT_VERSION =
  "computer-pair-request.v1"
export const COMPUTER_PAIR_STATUS_STATEMENT_VERSION = "computer-pair-status.v1"
export const COMPUTER_PAIR_APPROVAL_STATEMENT_VERSION =
  "computer-pair-approval.v1"
export const COMPUTER_PAIR_HANDOVER_STATEMENT_VERSION =
  "computer-pair-handover.v1"
export const COMPUTER_PAIR_HANDOVER_DELIVERY_VERSION =
  "computer-pair-handover-delivery.v1"
export const COMPUTER_PAIR_HANDOVER_ANSWER_VERSION =
  "computer-pair-handover-answer.v1"
export const COMPUTER_PAIR_HANDOVER_DELIVERY_LIFETIME_MS = 600_000
export const COMPUTER_PAIR_HANDOVER_BODY_MAXIMUM_BYTES = 512 * 1024
export const COMPUTER_PAIR_HANDOVER_PATH = "/gateway/v1/computers/pair/handover"
export const COMPUTER_PROOF_COMPACT_VERSION = "computer-proof.v2"
export const COMPUTER_PROOF_COMPACT_TOKEN_PREFIX = "computer_proof2."
export const COMPUTER_PROOF_COMPACT_REUSE_MS = 60_000
export const TOLERANT_PEER_PROTOCOL = 85
export const PEER_PROTOCOL_VERSION = 105
export const PEER_PROTOCOL_OLDEST = 104
export const PEER_PROTOCOL_HEADER = "outer-peer-protocol"
export const PEER_PROTOCOL_RANGE_HEADER = "outer-peer-protocol-range"
export const GATEWAY_READINESS_HEADER = "outer-gateway-readiness"

export const GatewayAnswerReadinessSchema = Schema.Literals([
  "starting",
  "updating",
])
export type GatewayAnswerReadiness = Schema.Schema.Type<
  typeof GatewayAnswerReadinessSchema
>

export const ComputerPointerPublishRequestSchema = Schema.Struct({
  pointer: GatewayPointerDocument.annotate(KEPT_EXACT_CONTRACT_BODY),
})
export type ComputerPointerPublishRequest = Schema.Schema.Type<
  typeof ComputerPointerPublishRequestSchema
>

const ComputerPairIdSchema = GatewayNonEmptyStringSchema
const ComputerPairingTimestampSchema = GatewayNonEmptyStringSchema
const ComputerMachineIdHashSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)

export const ComputerKeySchema = Schema.Struct({
  keyId: GatewayNonEmptyStringSchema,
  publicKeyMultibase: GatewayNonEmptyStringSchema,
})
export type ComputerKey = Schema.Schema.Type<typeof ComputerKeySchema>

export const ComputerRecipientKeySchema = RecipientPublicKeySchema

export const ComputerPeerSchema = Schema.Struct({
  identity: ComputerIdentitySchema,
  computerKey: ComputerKeySchema,
  recipientKey: ComputerRecipientKeySchema,
  gatewayUrl: Schema.NullOr(Schema.String),
})
export type ComputerPeer = Schema.Schema.Type<typeof ComputerPeerSchema>

export const ComputerProofCompactPayloadSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_PROOF_COMPACT_VERSION),
  pairId: ComputerPairIdSchema,
  computer: ComputerIdentityRefSchema,
  keyId: GatewayNonEmptyStringSchema,
  audience: ComputerIdentityRefSchema,
  issuedAt: ComputerPairingTimestampSchema,
  expiresAt: ComputerPairingTimestampSchema,
}).annotate(SIGNED_CONTRACT_BODY)
export type ComputerProofCompactPayload = Schema.Schema.Type<
  typeof ComputerProofCompactPayloadSchema
>

export const ComputerProofCompactTokenSchema = Schema.String.check(
  Schema.isPattern(
    /^computer_proof2\.\S+\.[1-9][0-9]{0,15}\.u[A-Za-z0-9_-]{86}$/u,
  ),
)

export const ComputerPairingInfoSchema = Schema.Struct({
  computer: ComputerPeerSchema,
  contextIdentityId: Schema.NullOr(ContextIdentityIdSchema),
})
export type ComputerPairingInfo = Schema.Schema.Type<
  typeof ComputerPairingInfoSchema
>

export const ComputerPairingCodeInputSchema = Schema.Struct({
  code: PairingCodeSchema,
})
export type ComputerPairingCodeInput = Schema.Schema.Type<
  typeof ComputerPairingCodeInputSchema
>

export const ComputerMemberVoucherSchema = Schema.Struct({
  context: ContextIdentityRefSchema,
  voucher: ContextMemberVoucherIssuedSchema,
})
export type ComputerMemberVoucher = Schema.Schema.Type<
  typeof ComputerMemberVoucherSchema
>

export const ComputerPairRequestStatementSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_PAIR_REQUEST_STATEMENT_VERSION),
  requester: ComputerPeerSchema,
  machineIdHash: Schema.NullOr(ComputerMachineIdHashSchema),
  target: ComputerIdentityRefSchema,
  code: Schema.NullOr(PairingCodeSchema),
  voucher: Schema.NullOr(ComputerMemberVoucherSchema),
  possession: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "The asking computer's signature, by its own key, over the person it joins, the asking computer, its key and the key that vouches for it: the target computer's for a join by code, which the target carries in the voucher it signs, or the voucher's signer for a join with a voucher, which the target carries in that voucher's member record.",
  }),
  issuedAt: ComputerPairingTimestampSchema,
})
export type ComputerPairRequestStatement = Schema.Schema.Type<
  typeof ComputerPairRequestStatementSchema
>

export const ComputerPairRequestInputSchema = Schema.Struct({
  statement: ComputerPairRequestStatementSchema,
  signature: GatewayNonEmptyStringSchema,
}).annotate(SIGNED_CONTRACT_BODY)
export type ComputerPairRequestInput = Schema.Schema.Type<
  typeof ComputerPairRequestInputSchema
>

export const ComputerPairHandoverStatementSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_PAIR_HANDOVER_STATEMENT_VERSION),
  pairId: ComputerPairIdSchema,
  successorPairId: ComputerPairIdSchema,
  personId: ContextIdentityIdSchema,
  replaced: Schema.Struct({
    ...ComputerIdentityRefSchema.fields,
    keyId: GatewayNonEmptyStringSchema,
  }),
  successor: ComputerPeerSchema,
  machineIdHash: Schema.NullOr(ComputerMachineIdHashSchema),
  peer: Schema.Struct({
    ...ComputerIdentityRefSchema.fields,
    keyId: GatewayNonEmptyStringSchema,
  }),
  restoredAt: ComputerPairingTimestampSchema,
  issuedAt: ComputerPairingTimestampSchema,
}).annotate({
  description:
    "A computer restored from a backup takes the place of the computer the backup was taken on in one of that computer's pairings: the pairing pairId, which the replaced computer held with peer, moves to successor under successorPairId, the fleet pair id of the person, peer's key and successor's key.",
})
export type ComputerPairHandoverStatement = Schema.Schema.Type<
  typeof ComputerPairHandoverStatementSchema
>

export const ComputerPairHandoverSchema = Schema.Struct({
  statement: ComputerPairHandoverStatementSchema,
  replacedSignature: GatewayNonEmptyStringSchema,
  successorSignature: GatewayNonEmptyStringSchema,
})
  .annotate(SIGNED_CONTRACT_BODY)
  .annotate({
    description:
      "The handover statement, signed by the replaced computer's key, which the backup carried, and by the restored computer's own when it was restored.",
  })
export type ComputerPairHandover = Schema.Schema.Type<
  typeof ComputerPairHandoverSchema
>

export const ComputerPairHandoverDeliverySchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_PAIR_HANDOVER_DELIVERY_VERSION),
  handover: ComputerPairHandoverSchema,
  owner: ContextIdentitySchema,
  addresses: Schema.NullOr(SignedComputerAddressesSchema),
  audience: Schema.Struct({
    ...ComputerIdentityRefSchema.fields,
    keyId: GatewayNonEmptyStringSchema,
  }),
  issuedAt: ComputerPairingTimestampSchema,
}).annotate({
  description:
    "One offer of a handover to the computer named in audience, made at issuedAt: the handover, the person's member records as the restored computer holds them, of which only member records are taken, and the restored computer's signed address list.",
})
export type ComputerPairHandoverDelivery = Schema.Schema.Type<
  typeof ComputerPairHandoverDeliverySchema
>

export const ComputerPairHandoverInputSchema = Schema.Struct({
  delivery: ComputerPairHandoverDeliverySchema,
  signature: GatewayNonEmptyStringSchema,
})
  .annotate(SIGNED_CONTRACT_BODY)
  .annotate({
    description:
      "A delivery signed by the restored computer's key when it is sent, so a captured handover alone offers nothing.",
  })
export type ComputerPairHandoverInput = Schema.Schema.Type<
  typeof ComputerPairHandoverInputSchema
>

export const ComputerPairHandoverOutcomeSchema = Schema.Literals([
  "taken",
  "already",
  "refused",
])
export type ComputerPairHandoverOutcome = Schema.Schema.Type<
  typeof ComputerPairHandoverOutcomeSchema
>

export const ComputerPairHandoverRefusalReasonSchema = Schema.Literals([
  "refused",
  "removed",
  "stale",
  "members",
  "invalid",
])
export type ComputerPairHandoverRefusalReason = Schema.Schema.Type<
  typeof ComputerPairHandoverRefusalReasonSchema
>

export const ComputerPairHandoverAnswerSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_PAIR_HANDOVER_ANSWER_VERSION),
  delivery: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
  computer: Schema.Struct({
    ...ComputerIdentityRefSchema.fields,
    keyId: GatewayNonEmptyStringSchema,
  }),
  outcome: ComputerPairHandoverOutcomeSchema,
  pairId: Schema.NullOr(ComputerPairIdSchema),
  reason: Schema.NullOr(ComputerPairHandoverRefusalReasonSchema),
  issuedAt: ComputerPairingTimestampSchema,
}).annotate({
  description:
    "The answering computer's answer to one delivery, named by its digest: taken or already with the pair id it holds, or refused with a reason that names nothing until the replaced computer's signature is checked.",
})
export type ComputerPairHandoverAnswer = Schema.Schema.Type<
  typeof ComputerPairHandoverAnswerSchema
>

export const ComputerPairHandoverResultSchema = Schema.Struct({
  answer: ComputerPairHandoverAnswerSchema,
  signature: GatewayNonEmptyStringSchema,
})
  .annotate(SIGNED_CONTRACT_BODY)
  .annotate({
    description:
      "The answer, signed by the answering computer's key, which the restored computer checks with the key its backup holds for that computer.",
  })
export type ComputerPairHandoverResult = Schema.Schema.Type<
  typeof ComputerPairHandoverResultSchema
>

export const ComputerPairHandoverRefusalSchema = Schema.Struct({
  code: Schema.Literal("handover_refused"),
  message: Schema.String,
})
export type ComputerPairHandoverRefusal = Schema.Schema.Type<
  typeof ComputerPairHandoverRefusalSchema
>

export const ComputerPairRequestStatusSchema = Schema.Literals([
  "pending",
  "approved",
  "denied",
  "expired",
])
export type ComputerPairRequestStatus = Schema.Schema.Type<
  typeof ComputerPairRequestStatusSchema
>

export const ComputerPairRequestCreatedSchema = Schema.Struct({
  pairId: ComputerPairIdSchema,
  status: ComputerPairRequestStatusSchema,
  expiresAt: ComputerPairingTimestampSchema,
  approver: ComputerPeerSchema,
})
export type ComputerPairRequestCreated = Schema.Schema.Type<
  typeof ComputerPairRequestCreatedSchema
>

export const ComputerPairStatusStatementSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_PAIR_STATUS_STATEMENT_VERSION),
  pairId: ComputerPairIdSchema,
  requester: ComputerIdentityRefSchema,
  target: ComputerIdentityRefSchema,
  issuedAt: ComputerPairingTimestampSchema,
})
export type ComputerPairStatusStatement = Schema.Schema.Type<
  typeof ComputerPairStatusStatementSchema
>

export const ComputerPairStatusInputSchema = Schema.Struct({
  statement: ComputerPairStatusStatementSchema,
  signature: GatewayNonEmptyStringSchema,
}).annotate(SIGNED_CONTRACT_BODY)
export type ComputerPairStatusInput = Schema.Schema.Type<
  typeof ComputerPairStatusInputSchema
>

export const ComputerPairApprovalSchema = Schema.Struct({
  pairId: ComputerPairIdSchema,
  approver: ComputerPeerSchema,
  owner: ContextIdentitySchema,
  localAuthUserId: GatewayNonEmptyStringSchema,
})
export type ComputerPairApproval = Schema.Schema.Type<
  typeof ComputerPairApprovalSchema
>

export const ComputerPairApprovalStatementSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_PAIR_APPROVAL_STATEMENT_VERSION),
  approval: ComputerPairApprovalSchema,
  joiner: Schema.Struct({
    ...ComputerIdentityRefSchema.fields,
    computerKey: Schema.Struct({ keyId: GatewayNonEmptyStringSchema }),
  }),
  issuedAt: ComputerPairingTimestampSchema,
})
export type ComputerPairApprovalStatement = Schema.Schema.Type<
  typeof ComputerPairApprovalStatementSchema
>

export const SignedComputerPairApprovalSchema = Schema.Struct({
  statement: ComputerPairApprovalStatementSchema,
  signature: GatewayNonEmptyStringSchema,
}).annotate(SIGNED_CONTRACT_BODY)
export type SignedComputerPairApproval = Schema.Schema.Type<
  typeof SignedComputerPairApprovalSchema
>

export const ComputerPairStatusSchema = Schema.Struct({
  pairId: ComputerPairIdSchema,
  status: ComputerPairRequestStatusSchema,
  expiresAt: ComputerPairingTimestampSchema,
  approval: Schema.NullOr(SignedComputerPairApprovalSchema),
})
export type ComputerPairStatus = Schema.Schema.Type<
  typeof ComputerPairStatusSchema
>

export const PairedComputerApprovalSchema = Schema.Literals([
  "code",
  "voucher",
  "provisioning",
  "joined",
  "fleet",
])
export type PairedComputerApproval = Schema.Schema.Type<
  typeof PairedComputerApprovalSchema
>

export const PeerProtocolVersionSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)

export const PeerProtocolRefusalSchema = Schema.Struct({
  code: Schema.Literal("peer_protocol_mismatch"),
  message: Schema.String,
  answering: Schema.Struct({
    computerId: GatewayNonEmptyStringSchema,
    protocol: PeerProtocolVersionSchema,
  }),
  asking: Schema.Struct({
    computerId: GatewayNonEmptyStringSchema,
    protocol: PeerProtocolVersionSchema,
  }),
  update: Schema.Struct({ computerId: GatewayNonEmptyStringSchema }),
})
export type PeerProtocolRefusal = Schema.Schema.Type<
  typeof PeerProtocolRefusalSchema
>

export const PairedComputerUpdateStateSchema = Schema.Literals([
  "updating",
  "unanswered",
  "refused",
]).annotate({
  description:
    "Where an older paired computer stands with installing a newer Outer, which it asks its own updater for once it learns it is older: updating while its release says an update is asked for, checking, downloading or downloaded, unanswered while this computer has not heard its release or it has not decided, refused once it found no newer Outer to install or its update failed.",
})
export type PairedComputerUpdateState = Schema.Schema.Type<
  typeof PairedComputerUpdateStateSchema
>

export const PEER_CALL_UNKNOWN = "call_not_found"
export const PEER_CALL_UNKNOWN_STATUS = 404

export const PeerCallUnknownSchema = Schema.Struct({
  code: Schema.Literal(PEER_CALL_UNKNOWN),
  message: Schema.String,
  call: Schema.String,
}).annotate({
  description:
    "The answer, with status 404, from TOLERANT_PEER_PROTOCOL on, to a call this computer has no handler for: a path, a feed socket call, a Journal command kind, or a place action, place operation or harness session step it does not know, as a computer on an older build answers a newer one. The caller branches on the code and falls back, without knowing the other computer's protocol.",
})
export type PeerCallUnknown = Schema.Schema.Type<typeof PeerCallUnknownSchema>

export const PEER_FIELDS_UNKNOWN = "fields_not_understood"
export const PEER_FIELDS_UNKNOWN_STATUS = 422
export const PEER_FIELDS_UNKNOWN_NAMED = 16

export const PeerFieldsUnknownSchema = Schema.Struct({
  code: Schema.Literal(PEER_FIELDS_UNKNOWN),
  message: Schema.String,
  call: Schema.String,
  fields: Schema.Array(Schema.String).check(
    Schema.isMaxLength(PEER_FIELDS_UNKNOWN_NAMED),
  ),
}).annotate({
  description:
    "The answer, with status 422, to a request whose kept-exact body, such as a create call or a Journal command's payload, carries a field this computer does not know: it names where, and nothing was stored or done. The caller tells the person to update Outer on this computer before it can take that call.",
})
export type PeerFieldsUnknown = Schema.Schema.Type<
  typeof PeerFieldsUnknownSchema
>

export const PairedComputerUpdateSchema = Schema.Struct({
  computer: Schema.Literals(["this", "paired"]),
  thisProtocol: PeerProtocolVersionSchema,
  pairedProtocol: PeerProtocolVersionSchema,
  message: Schema.String,
  since: ComputerPairingTimestampSchema,
  state: Schema.optionalKey(PairedComputerUpdateStateSchema),
})
export type PairedComputerUpdate = Schema.Schema.Type<
  typeof PairedComputerUpdateSchema
>

export const OuterUpdateStatusSchema = Schema.Literals([
  "unavailable",
  "idle",
  "checking",
  "up-to-date",
  "available",
  "downloading",
  "downloaded",
  "failed",
])
export type OuterUpdateStatus = Schema.Schema.Type<
  typeof OuterUpdateStatusSchema
>

export const OuterReleaseSchema = Schema.Struct({
  version: GatewayNonEmptyStringSchema,
  update: Schema.optionalKey(
    Schema.Struct({
      status: OuterUpdateStatusSchema,
      availableVersion: Schema.optionalKey(GatewayNonEmptyStringSchema),
      downloadPercent: Schema.optionalKey(Schema.Number),
    }),
  ),
  updateRequested: Schema.optionalKey(Schema.Boolean),
}).annotate({
  description:
    "The Outer a computer runs, and what its desktop app last said about updating it.",
})
export type OuterRelease = Schema.Schema.Type<typeof OuterReleaseSchema>

const releaseParts = (version: string) => {
  const [core = "", ...rest] = version.split("+")[0]?.split("-") ?? []
  return {
    core: core.split(".").map((part) => Number.parseInt(part, 10) || 0),
    prerelease: rest.join("-") === "" ? [] : rest.join("-").split("."),
  }
}

const compareIdentifier = (left: string, right: string) => {
  const leftNumber = /^\d+$/u.test(left)
  const rightNumber = /^\d+$/u.test(right)
  if (leftNumber && rightNumber) {
    const difference = BigInt(left) - BigInt(right)
    return difference === 0n ? 0 : difference > 0n ? 1 : -1
  }
  if (leftNumber !== rightNumber) return leftNumber ? -1 : 1
  return left === right ? 0 : left > right ? 1 : -1
}

export const compareReleaseVersions = (left: string, right: string) => {
  const a = releaseParts(left)
  const b = releaseParts(right)
  for (let index = 0; index < 3; index += 1) {
    const difference = (a.core[index] ?? 0) - (b.core[index] ?? 0)
    if (difference !== 0) return difference > 0 ? 1 : -1
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0)
    return a.prerelease.length === b.prerelease.length
      ? 0
      : a.prerelease.length === 0
        ? 1
        : -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const leftPart = a.prerelease[index]
    const rightPart = b.prerelease[index]
    if (leftPart === undefined) return -1
    if (rightPart === undefined) return 1
    const difference = compareIdentifier(leftPart, rightPart)
    if (difference !== 0) return difference
  }
  return 0
}

export const PairedComputerRefusedSchema = Schema.Struct({
  message: Schema.String,
  since: ComputerPairingTimestampSchema,
  retryAt: ComputerPairingTimestampSchema,
}).annotate({
  description:
    "The paired computer answers this computer's signed requests 401: it does not hold this pairing, so the two cannot reach each other. Outer offers this computer's addresses again at retryAt, waiting longer after each refusal.",
})
export type PairedComputerRefused = Schema.Schema.Type<
  typeof PairedComputerRefusedSchema
>

export const PairedComputerUnreachableSchema = Schema.Struct({
  message: Schema.String,
  since: ComputerPairingTimestampSchema,
}).annotate({
  description:
    "None of this computer's requests has reached the paired computer since `since`, at any of its addresses; `message` says what the last try met. Outer keeps trying, and this goes once a request reaches it.",
})
export type PairedComputerUnreachable = Schema.Schema.Type<
  typeof PairedComputerUnreachableSchema
>

export const PairedComputerExchangeStateSchema = Schema.Literals([
  "catching_up",
  "out_of_step",
])
export type PairedComputerExchangeState = Schema.Schema.Type<
  typeof PairedComputerExchangeStateSchema
>

export const PairedComputerExchangeSchema = Schema.Struct({
  state: PairedComputerExchangeStateSchema,
  message: Schema.String,
  reason: Schema.optionalKey(Schema.String),
  since: ComputerPairingTimestampSchema,
}).annotate({
  description:
    "How this computer stands in taking the records the paired computer offers it: catching_up while it is still receiving records that computer already holds, out_of_step once it has refused some of them for two minutes or has been receiving for fifteen without finishing. `message` says so in a sentence naming that computer, and `reason` is the refusal's own reason when a refusal is the cause. What the two hold differs until this goes. Absent while this computer holds everything that computer offered.",
})
export type PairedComputerExchange = Schema.Schema.Type<
  typeof PairedComputerExchangeSchema
>

export const ComputerReadinessStateSchema = Schema.Literals([
  "starting",
  "updating",
  "unreachable",
])
export type ComputerReadinessState = Schema.Schema.Type<
  typeof ComputerReadinessStateSchema
>

export const ComputerReadinessSchema = Schema.Struct({
  state: ComputerReadinessStateSchema,
  message: Schema.String,
  since: ComputerPairingTimestampSchema,
}).annotate({
  description:
    "Why a paired computer takes no work right now, as this computer last heard it: starting while its Gateway comes up, updating while it runs an installed update on probation and takes no work until the update is kept or rolled back, unreachable while nothing answers. Absent while it answers ready.",
})
export type ComputerReadiness = Schema.Schema.Type<
  typeof ComputerReadinessSchema
>

export const PairedComputerStatusSchema = Schema.Literals(["active", "removed"])
export type PairedComputerStatus = Schema.Schema.Type<
  typeof PairedComputerStatusSchema
>

export const PairedComputerSchema = Schema.Struct({
  pairId: ComputerPairIdSchema,
  computer: ComputerPeerSchema,
  approval: PairedComputerApprovalSchema,
  status: PairedComputerStatusSchema,
  pairedAt: ComputerPairingTimestampSchema,
  removedAt: Schema.NullOr(ComputerPairingTimestampSchema),
  update: Schema.optionalKey(PairedComputerUpdateSchema),
  refused: Schema.optionalKey(PairedComputerRefusedSchema),
  unreachable: Schema.optionalKey(PairedComputerUnreachableSchema),
  readiness: Schema.optionalKey(ComputerReadinessSchema),
  exchange: Schema.optionalKey(PairedComputerExchangeSchema),
  release: Schema.optionalKey(OuterReleaseSchema),
  addresses: Schema.optionalKey(SignedComputerAddressesSchema).annotate({
    description:
      "The addresses this paired computer last published, signed by its computer key.",
  }),
  leadStatus: Schema.optionalKey(LeadComputerStatusViewSchema).annotate({
    description:
      "This paired computer's status object as the asking person's lead holds it, read from this computer's copy of the person's feed.",
  }),
})
export type PairedComputer = Schema.Schema.Type<typeof PairedComputerSchema>

export const ComputerPairAcceptedSchema = Schema.Struct({
  ...PairedComputerSchema.fields,
  possession: Schema.optionalKey(GatewayNonEmptyStringSchema).annotate({
    description:
      "The accepting computer's signature, by its own key, over the person, its computer id, that key and the approving computer's key, so the approver can vouch for it. It is given only while the computer belongs to no person, or to the claim this approval makes.",
  }),
})
export type ComputerPairAccepted = Schema.Schema.Type<
  typeof ComputerPairAcceptedSchema
>

export const PhoneRouteSchema = Schema.Struct({
  kind: ComputerAddressRouteKindSchema,
  origin: Schema.String,
})
export type PhoneRoute = Schema.Schema.Type<typeof PhoneRouteSchema>

export const ComputerContinuitySchema = Schema.Struct({
  connection: LeadConnectionViewSchema,
  offline: Schema.Array(ComputerOfflineViewSchema),
  task: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String,
      waiting: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      setAside: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      placeId: Schema.optional(Schema.String),
      computerId: Schema.optional(Schema.String),
      waitingFor: Schema.optional(Schema.String),
      reason: Schema.optional(Schema.String),
      cancellationPending: Schema.optional(Schema.Boolean),
      needsReview: Schema.optional(Schema.Boolean),
    }),
  ),
}).annotate({
  description:
    "This person's live routes, host synchronization and offline access. A requested Task this person owns also shows local changes awaiting sync, conflicts and execution status.",
})
export type ComputerContinuity = typeof ComputerContinuitySchema.Type

export const ComputerPairingOverviewSchema = Schema.Struct({
  computer: ComputerPeerSchema,
  address: Schema.NullOr(Schema.String),
  defaultAddress: Schema.NullOr(Schema.String),
  phoneRoutes: Schema.optional(Schema.Array(PhoneRouteSchema)),
  computers: Schema.Array(PairedComputerSchema),
  outerNames: Schema.Record(Schema.String, Schema.String).annotate({
    description:
      "Each of the person's computers this computer is paired with, and itself, by computer id, with the name a Task reaches it at as <name>.outer. Two computers whose names would give the same name each get a suffix from their computer id.",
  }),
  release: Schema.optionalKey(OuterReleaseSchema),
  addresses: Schema.optionalKey(SignedComputerAddressesSchema).annotate({
    description:
      "The addresses this computer publishes to its paired computers, signed by its computer key.",
  }),
  lead: Schema.optionalKey(ComputerLeadOverviewSchema),
  offline: Schema.optionalKey(Schema.Array(ComputerOfflineViewSchema)),
  offlineChoices: Schema.optionalKey(Schema.Array(ComputerOfflineChoiceSchema)),
  status: Schema.optionalKey(LeadComputerStatusViewSchema),
  leadConnection: Schema.optionalKey(LeadConnectionViewSchema),
  syncFaultTasks: Schema.optionalKey(
    Schema.Struct({
      tasks: Schema.Array(
        Schema.Struct({
          task: Schema.String,
          progress: Schema.optionalKey(
            Schema.Struct({
              head: Schema.Int,
              takenThrough: Schema.Int,
              processed: Schema.Int,
            }),
          ).annotate({
            description:
              "For a stalled Task, the latest known Task revision, the last revision applied without a gap, and the number of records already classified when this computer last checked.",
          }),
          kinds: Schema.Array(
            Schema.Literals(["task_sync_stalled", "task_checkpoint_mismatch"]),
          ),
        }),
      ),
      nextAfter: Schema.NullOr(Schema.String),
    }),
  ).annotate({
    description:
      "A requested page of up to 64 Tasks affected by this computer’s sync faults, ordered by Task ID. Use nextAfter to get the next page.",
  }),
})
export type ComputerPairingOverview = Schema.Schema.Type<
  typeof ComputerPairingOverviewSchema
>

export const ComputerRemoveInputSchema = Schema.Struct({
  computerId: GatewayNonEmptyStringSchema,
})
export type ComputerRemoveInput = Schema.Schema.Type<
  typeof ComputerRemoveInputSchema
>

export const ComputerRemoveResultSchema = Schema.Struct({
  removed: Schema.Boolean,
  computer: Schema.NullOr(PairedComputerSchema),
  vouchedFor: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        computerId: ComputerIdSchema,
        name: Schema.String,
      }),
    ).annotate({
      description:
        "The person's computers that the removed computer vouched for into their member list. They stay: removing a computer takes out only its own key, so the person removes each of these too when they mean to.",
    }),
  ),
})
export type ComputerRemoveResult = Schema.Schema.Type<
  typeof ComputerRemoveResultSchema
>

export const ComputerReleaseReportInputSchema = Schema.Struct({
  version: OuterReleaseSchema.fields.version,
  update: OuterReleaseSchema.fields.update,
})
export type ComputerReleaseReportInput = Schema.Schema.Type<
  typeof ComputerReleaseReportInputSchema
>

export const ComputerReleaseReportResultSchema = Schema.Struct({
  updateRequested: Schema.Boolean,
  checkRequested: Schema.Boolean,
})
export type ComputerReleaseReportResult = Schema.Schema.Type<
  typeof ComputerReleaseReportResultSchema
>

export const ComputerUpdateOuterInputSchema = Schema.Struct({
  computerId: GatewayNonEmptyStringSchema,
})
export type ComputerUpdateOuterInput = Schema.Schema.Type<
  typeof ComputerUpdateOuterInputSchema
>

export const ComputerUpdateOuterResultSchema = Schema.Struct({
  requested: Schema.Boolean,
})
export type ComputerUpdateOuterResult = Schema.Schema.Type<
  typeof ComputerUpdateOuterResultSchema
>

export const ComputerResyncInputSchema = Schema.Struct({
  computerId: GatewayNonEmptyStringSchema,
})
export type ComputerResyncInput = Schema.Schema.Type<
  typeof ComputerResyncInputSchema
>

export const ComputerResyncResultSchema = Schema.Struct({
  requested: Schema.Boolean,
})
export type ComputerResyncResult = Schema.Schema.Type<
  typeof ComputerResyncResultSchema
>

export const ComputerProvisionInputSchema = Schema.Union([
  Schema.Struct({ computer: ComputerPeerSchema }),
  Schema.Struct({
    address: GatewayNonEmptyStringSchema,
    computerId: GatewayNonEmptyStringSchema,
    optionId: Schema.optional(GatewayNonEmptyStringSchema),
  }),
])
export type ComputerProvisionInput = Schema.Schema.Type<
  typeof ComputerProvisionInputSchema
>

export const ComputerJoinInputSchema = Schema.Union([
  Schema.Struct({
    address: GatewayNonEmptyStringSchema,
    code: PairingCodeSchema,
  }),
  Schema.Struct({
    address: GatewayNonEmptyStringSchema,
    voucher: ComputerMemberVoucherSchema,
  }),
])
export type ComputerJoinInput = Schema.Schema.Type<
  typeof ComputerJoinInputSchema
>

export const ComputerJoinStartedSchema = Schema.Struct({
  pairId: ComputerPairIdSchema,
  address: GatewayNonEmptyStringSchema,
  status: ComputerPairRequestStatusSchema,
  expiresAt: ComputerPairingTimestampSchema,
  approver: ComputerPeerSchema,
})
export type ComputerJoinStarted = Schema.Schema.Type<
  typeof ComputerJoinStartedSchema
>

export const ComputerJoinStatusInputSchema = Schema.Struct({
  pairId: ComputerPairIdSchema,
  address: GatewayNonEmptyStringSchema,
})
export type ComputerJoinStatusInput = Schema.Schema.Type<
  typeof ComputerJoinStatusInputSchema
>

export const ComputerJoinStatusSchema = Schema.Struct({
  pairId: ComputerPairIdSchema,
  status: ComputerPairRequestStatusSchema,
  computer: Schema.NullOr(PairedComputerSchema),
})
export type ComputerJoinStatus = Schema.Schema.Type<
  typeof ComputerJoinStatusSchema
>

type ComputerPairingEffect<A> = GatewayServiceEffect<A>

export type ComputerPairingServiceApi = {
  readonly info: () => ComputerPairingEffect<ComputerPairingInfo>
  readonly infoForCode: (
    input: ComputerPairingCodeInput,
  ) => ComputerPairingEffect<ComputerPairingInfo>
  readonly whoAsks: ComputerPairingEffect<{
    readonly personId: string
    readonly owner: ContextIdentityRef
  }>
  readonly overview: (input: {
    readonly syncFaultTasksAfter?: string | null
    readonly requestOrigin: string | null
  }) => ComputerPairingEffect<ComputerPairingOverview>
  readonly createPairRequest: (
    input: ComputerPairRequestInput,
  ) => ComputerPairingEffect<ComputerPairRequestCreated>
  readonly pairRequestStatus: (
    input: ComputerPairStatusInput,
  ) => ComputerPairingEffect<ComputerPairStatus | null>
  readonly remove: (
    input: ComputerRemoveInput,
  ) => ComputerPairingEffect<ComputerRemoveResult>
  readonly removedByPeer: () => ComputerPairingEffect<ComputerRemoveResult>
  readonly takeHandover: (
    input: ComputerPairHandoverInput,
  ) => ComputerPairingEffect<ComputerPairHandoverResult>
  readonly reportRelease: (
    input: ComputerReleaseReportInput,
  ) => ComputerPairingEffect<ComputerReleaseReportResult>
  readonly updateOuter: (
    input: ComputerUpdateOuterInput,
  ) => ComputerPairingEffect<ComputerUpdateOuterResult>
  readonly checkOuter: (
    input: ComputerUpdateOuterInput,
  ) => ComputerPairingEffect<ComputerUpdateOuterResult>
  readonly resync: (
    input: ComputerResyncInput,
  ) => ComputerPairingEffect<ComputerResyncResult>
  readonly provision: (
    input: ComputerProvisionInput,
  ) => ComputerPairingEffect<PairedComputer>
  readonly accept: (
    input: SignedComputerPairApproval,
  ) => ComputerPairingEffect<ComputerPairAccepted>
  readonly join: (
    input: ComputerJoinInput,
  ) => ComputerPairingEffect<ComputerJoinStarted>
  readonly joinStatus: (
    input: ComputerJoinStatusInput,
  ) => ComputerPairingEffect<ComputerJoinStatus>
}

export class ComputerPairingService extends EffectContext.Service<
  ComputerPairingService,
  ComputerPairingServiceApi
>()("@outer/gate/ComputerPairingService") {}

export type { ComputerIdentity }
