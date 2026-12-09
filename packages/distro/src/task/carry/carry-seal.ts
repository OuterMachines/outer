import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
} from "node:crypto"
import {
  TASK_CARRY_KEY_INFO,
  type TaskCarryKeySealed,
} from "@outer/gate/contracts/task-carry"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Data, Effect, Option } from "effect"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { FleetSpaceCredentialRecipientKey } from "#outer/fleet/space-credential-recipient-key"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  openForRecipient,
  sealForRecipient,
} from "#outer/crypto/recipient-sealed-envelope"

const IV_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32

export const sealedPieceSize = (size: number) => IV_BYTES + size + TAG_BYTES

export class CarrySealError extends Data.TaggedError("CarrySealError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const sealFailed = (message: string) => (cause: unknown) =>
  new CarrySealError({ message, cause })

export const carryAddressOf = (bytes: Uint8Array) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`

export const plainDigestOf = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex")

export const associatedOf = (taskId: string) =>
  new TextEncoder().encode(`outer.task-carry.piece.v1\n${taskId}`)

export const newCarryKey = Effect.sync(() =>
  Uint8Array.from(randomBytes(KEY_BYTES)),
)

export const sealPiece = (
  key: Uint8Array,
  plaintext: Uint8Array,
  associated: Uint8Array,
) =>
  Effect.try({
    try: () => {
      const iv = randomBytes(IV_BYTES)
      const cipher = createCipheriv("aes-256-gcm", key, iv)
      cipher.setAAD(associated)
      const body = Buffer.concat([cipher.update(plaintext), cipher.final()])
      return Uint8Array.from(Buffer.concat([iv, body, cipher.getAuthTag()]))
    },
    catch: sealFailed("A piece of a Task's carry could not be sealed."),
  })

export type PieceKeys = {
  readonly seal: Uint8Array
  readonly nonce: Uint8Array
}

const derived = (taskKey: Uint8Array, info: string) =>
  Uint8Array.from(
    Buffer.from(hkdfSync("sha256", taskKey, new Uint8Array(), info, KEY_BYTES)),
  )

export const pieceKeysOf = (taskKey: Uint8Array): PieceKeys => ({
  seal: derived(taskKey, "outer.task-carry.piece-seal.v1"),
  nonce: derived(taskKey, "outer.task-carry.piece-nonce.v1"),
})

export const sealPieceFor = (
  keys: PieceKeys,
  plaintext: Uint8Array,
  associated: Uint8Array,
) =>
  Effect.try({
    try: () => {
      const iv = createHmac("sha256", keys.nonce)
        .update(associated)
        .update(plaintext)
        .digest()
        .subarray(0, IV_BYTES)
      const cipher = createCipheriv("aes-256-gcm", keys.seal, iv)
      cipher.setAAD(associated)
      const body = Buffer.concat([cipher.update(plaintext), cipher.final()])
      return Uint8Array.from(Buffer.concat([iv, body, cipher.getAuthTag()]))
    },
    catch: sealFailed("A piece of a Task's carry could not be sealed."),
  })

export const openPiece = (
  key: Uint8Array,
  sealed: Uint8Array,
  associated: Uint8Array,
) =>
  Effect.try({
    try: () => {
      const iv = sealed.subarray(0, IV_BYTES)
      const tag = sealed.subarray(sealed.byteLength - TAG_BYTES)
      const decipher = createDecipheriv("aes-256-gcm", key, iv)
      decipher.setAAD(associated)
      decipher.setAuthTag(tag)
      return Uint8Array.from(
        Buffer.concat([
          decipher.update(
            sealed.subarray(IV_BYTES, sealed.byteLength - TAG_BYTES),
          ),
          decipher.final(),
        ]),
      )
    },
    catch: sealFailed(
      "A piece of a Task's carry could not be opened with its key.",
    ),
  })

const keyBinding = (input: {
  readonly taskId: string
  readonly from: string
  readonly computer: string
  readonly packs: ReadonlyArray<string>
}) =>
  new TextEncoder().encode(
    canonicalJson({
      schema: TASK_CARRY_KEY_INFO,
      taskId: input.taskId,
      from: input.from,
      computer: input.computer,
      packs: input.packs,
    }),
  )

export const ownersComputers = (personId: string | null) =>
  Effect.gen(function* () {
    const computer = (yield* (yield* LocalComputerIdentity).current())
      .computerId
    if (personId === null) return new Set([computer])
    const members = yield* (yield* FleetSpaceCredentialRecipientKey).computers(
      personRef(personId),
    )
    return new Set([computer, ...members])
  })

export const ownersComputerKeys = (personId: string | null) =>
  Effect.gen(function* () {
    const here = yield* (yield* ComputerKeyService).recipientKeyPair()
    const computer = (yield* (yield* LocalComputerIdentity).current())
      .computerId
    if (personId === null) return [{ computer, key: here.publicKey }]
    const keys = yield* FleetSpaceCredentialRecipientKey
    const owner = personRef(personId)
    const others: Array<{ readonly computer: string; readonly key: string }> =
      []
    for (const recipient of yield* keys.recipients(owner)) {
      if (recipient.computer.computerId === computer) continue
      const record = yield* keys.resolve(owner, recipient).pipe(Effect.option)
      if (Option.isSome(record))
        others.push({
          computer: recipient.computer.computerId,
          key: record.value.publicKey,
        })
    }
    return [{ computer, key: here.publicKey }, ...others]
  })

export const sealCarryKey = (input: {
  readonly key: Uint8Array
  readonly taskId: string
  readonly from: string
  readonly packs: ReadonlyArray<string>
  readonly recipients: ReadonlyArray<{
    readonly computer: string
    readonly key: string
  }>
}) =>
  Effect.forEach(input.recipients, (recipient) =>
    Effect.gen(function* () {
      const sealed = yield* sealForRecipient({
        recipientKey: recipient.key,
        plaintext: input.key,
        keyDerivationInfo: new TextEncoder().encode(TASK_CARRY_KEY_INFO),
        authenticatedData: () =>
          keyBinding({
            taskId: input.taskId,
            from: input.from,
            computer: recipient.computer,
            packs: input.packs,
          }),
      })
      return {
        computer: recipient.computer,
        parameters: sealed.parameters,
        ciphertext: sealed.ciphertext,
      } satisfies TaskCarryKeySealed
    }).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning(
          "A computer's recipient key could not seal a Task's carry key, so that computer cannot open this carry.",
          {
            code: "task_carry_recipient_dropped",
            taskId: input.taskId,
            computer: recipient.computer,
            cause,
          },
        ),
      ),
      Effect.option,
    ),
  ).pipe(Effect.map((sealed) => sealed.flatMap(Option.toArray)))

export const openCarryKey = (input: {
  readonly keys: ReadonlyArray<TaskCarryKeySealed>
  readonly taskId: string
  readonly from: string
  readonly packs: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const recipient = yield* (yield* ComputerKeyService).recipientKeyPair()
    const computer = (yield* (yield* LocalComputerIdentity).current())
      .computerId
    const mine = input.keys.find((sealed) => sealed.computer === computer)
    if (mine === undefined)
      return yield* new CarrySealError({
        message:
          "The Task's carry was not sealed for this computer, which had no recipient key its owner's other computers knew when it was released.",
      })
    return yield* openForRecipient({
      privateKey: recipient.privateKey,
      parameters: mine.parameters,
      ciphertext: mine.ciphertext,
      keyDerivationInfo: new TextEncoder().encode(TASK_CARRY_KEY_INFO),
      authenticatedData: keyBinding({
        taskId: input.taskId,
        from: input.from,
        computer,
        packs: input.packs,
      }),
    }).pipe(
      Effect.mapError(
        sealFailed(
          "The Task's carry key could not be opened on this computer.",
        ),
      ),
    )
  })
