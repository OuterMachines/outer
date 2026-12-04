import { createPrivateKey } from "node:crypto"
import {
  type ContextIdentityRef,
  currentComputerMember,
  personRef,
} from "@outer/gate/contracts/context-identity"
import {
  PLUGIN_ACCOUNT_SEALED_SCHEMA_VERSION,
  PluginAccountSealedSchema,
} from "@outer/gate/contracts/journal-command-kinds"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Data, Effect, Schema } from "effect"
import {
  openRecipientEnvelope,
  recipientPublicKeyFromSpki,
  sealRecipientEnvelope,
} from "#outer/crypto/recipient-sealed-envelope"
import {
  JournalCommandRelayError,
  type JournalCommandReceiveInput,
} from "#outer/fleet/journal-command-relay"
import { PersonMembers } from "#outer/fleet/person-members"
import { personCommandRequestedKind } from "#outer/journal/command-kinds"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"

export class PluginAccountCopyError extends Data.TaggedError(
  "PluginAccountCopyError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

type PluginAccountSealed = Schema.Schema.Type<typeof PluginAccountSealedSchema>

export function accountComputers(personId: string) {
  return Effect.gen(function* () {
    const local = yield* (yield* LocalComputerIdentity).current()
    const view = yield* (yield* PersonMembers).view(personRef(personId)).pipe(
      Effect.mapError(
        (cause) =>
          new PluginAccountCopyError({
            message: "The person's members could not be read on this computer.",
            cause,
          }),
      ),
    )
    return (yield* (yield* OuterComputerPairingRepository).listActivePairedComputers(
      {
        personId,
      },
    )).filter(
      (pair) =>
        pair.peer.computerId !== local.computerId &&
        currentComputerMember(view, pair.peer.computerId)?.key.keyId ===
          pair.peerKey.keyId,
    )
  })
}

function binding(input: {
  readonly commandId: string
  readonly person: ContextIdentityRef
  readonly recipient: string
  readonly accountId: string
  readonly parameters: PluginAccountSealed["parameters"]
}) {
  return new TextEncoder().encode(
    canonicalJson({
      schemaVersion: PLUGIN_ACCOUNT_SEALED_SCHEMA_VERSION,
      commandId: input.commandId,
      person: input.person.contextIdentityId,
      recipient: input.recipient,
      accountId: input.accountId,
      parameters: input.parameters,
    }),
  )
}

export function sealForComputer(input: {
  readonly recipientKeySpki: string
  readonly recipient: string
  readonly commandId: string
  readonly person: ContextIdentityRef
  readonly accountId: string
  readonly info: Uint8Array
  readonly plaintext: string
}) {
  return Effect.gen(function* () {
    const plaintext = new TextEncoder().encode(input.plaintext)
    const sealed = yield* sealRecipientEnvelope({
      destinationPublicKey: yield* recipientPublicKeyFromSpki(
        input.recipientKeySpki,
      ),
      plaintext,
      keyDerivationInfo: input.info,
      authenticatedData: (parameters) => binding({ ...input, parameters }),
    }).pipe(Effect.ensuring(Effect.sync(() => plaintext.fill(0))))
    const held: PluginAccountSealed = {
      schemaVersion: PLUGIN_ACCOUNT_SEALED_SCHEMA_VERSION,
      parameters: sealed.parameters,
      ciphertext: sealed.ciphertext,
    }
    return held
  })
}

export function openSealedForThisComputer(input: {
  readonly sealed: unknown
  readonly commandId: string
  readonly person: ContextIdentityRef
  readonly accountId: string
  readonly info: Uint8Array
}) {
  return Effect.gen(function* () {
    const sealed = yield* Schema.decodeUnknownEffect(PluginAccountSealedSchema)(
      input.sealed,
      { onExcessProperty: "error" },
    )
    const local = yield* (yield* LocalComputerIdentity).current()
    const recipient = yield* (yield* ComputerKeyService).recipientKeyPair()
    const opened = yield* openRecipientEnvelope({
      destinationPrivateKey: yield* Effect.try(() =>
        createPrivateKey({
          key: Buffer.from(recipient.privateKeyPkcs8Base64Url, "base64url"),
          format: "der",
          type: "pkcs8",
        }),
      ),
      parameters: sealed.parameters,
      ciphertext: sealed.ciphertext,
      keyDerivationInfo: input.info,
      authenticatedData: binding({
        ...input,
        recipient: local.computerId,
        parameters: sealed.parameters,
      }),
    })
    const text = new TextDecoder().decode(opened)
    opened.fill(0)
    return text
  })
}

export function addressedByPersonComputer(
  input: JournalCommandReceiveInput,
  payload: {
    readonly commandId: string
    readonly person: ContextIdentityRef
    readonly holder: { readonly computerId: string }
    readonly pairId: string
  },
) {
  return Effect.gen(function* () {
    const local = yield* (yield* LocalComputerIdentity).current()
    if (
      input.sourceEntry.kind !== personCommandRequestedKind.kind ||
      input.sourceEntry.subject !== payload.commandId ||
      input.command.commandId !== payload.commandId ||
      input.command.target !== payload.holder.computerId ||
      input.target.subject !== payload.holder.computerId ||
      input.target.spaceId !== null ||
      input.target.computer.computerId !== payload.holder.computerId ||
      payload.holder.computerId !== local.computerId
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message:
          "The account command changed its signed source entry or the computer it names.",
      })
    if (
      !ownerPrincipalRefsEqual(payload.person, input.sourceOwner) ||
      !ownerPrincipalRefsEqual(payload.person, input.target.owner)
    )
      return undefined
    return (yield* accountComputers(payload.person.contextIdentityId)).find(
      (pair) =>
        pair.pairId === payload.pairId &&
        pair.peer.computerId === input.sourceComputer.computerId,
    )
  })
}
