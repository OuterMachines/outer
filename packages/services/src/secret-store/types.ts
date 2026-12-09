import { GatewaySecretRefStringSchema as SecretStoreRefSchema } from "@outer/gate/contracts/common"
export { GatewaySecretRefStringSchema as SecretStoreRefSchema } from "@outer/gate/contracts/common"
import { Option, Schema } from "effect"

export type SecretStoreRef = Schema.Schema.Type<typeof SecretStoreRefSchema>

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const SecretStoreBoundaryValueSchema = Schema.Unknown
type SecretStoreBoundaryValue = Schema.Schema.Type<
  typeof SecretStoreBoundaryValueSchema
>
const SecretStoreBoundaryRecordSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)
type SecretStoreBoundaryRecord = Schema.Schema.Type<
  typeof SecretStoreBoundaryRecordSchema
>
const decodeSecretStoreBoundaryRecord = Schema.decodeUnknownOption(
  SecretStoreBoundaryRecordSchema,
)

export const SecretStoreScopeSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/),
)
export type SecretStoreScope = Schema.Schema.Type<typeof SecretStoreScopeSchema>

export const SecretRefObjectSchema = Schema.Struct({
  secretRef: SecretStoreRefSchema,
})
export type SecretRefObject = Schema.Schema.Type<typeof SecretRefObjectSchema>

export const SecretStoreReaderContextSchema = Schema.Struct({
  principal: NonEmptyTrimmedString,
  taskId: Schema.optional(NonEmptyTrimmedString),
  attemptId: Schema.optional(NonEmptyTrimmedString),
})
export type SecretStoreReaderContext = Schema.Schema.Type<
  typeof SecretStoreReaderContextSchema
>

export const SecretStoreGetInputSchema = Schema.Struct({
  ref: SecretStoreRefSchema,
  readerContext: Schema.optional(SecretStoreReaderContextSchema),
})
export type SecretStoreGetInput = Schema.Schema.Type<
  typeof SecretStoreGetInputSchema
>

export const SecretStoreSetInputSchema = Schema.Struct({
  ref: SecretStoreRefSchema,
  value: NonEmptyTrimmedString,
})
export type SecretStoreSetInput = Schema.Schema.Type<
  typeof SecretStoreSetInputSchema
>

export const SecretStoreRemoveInputSchema = Schema.Struct({
  ref: SecretStoreRefSchema,
})
export type SecretStoreRemoveInput = Schema.Schema.Type<
  typeof SecretStoreRemoveInputSchema
>

export const SecretStoreListInputSchema = Schema.Struct({
  scope: Schema.optional(SecretStoreScopeSchema),
  prefix: Schema.optional(Schema.String),
})
export type SecretStoreListInput = Schema.Schema.Type<
  typeof SecretStoreListInputSchema
>

export const SecretStoreGetOutputSchema = Schema.NullOr(
  Schema.Struct({
    ref: SecretStoreRefSchema,
    value: Schema.String,
  }),
)
export type SecretStoreGetOutput = Schema.Schema.Type<
  typeof SecretStoreGetOutputSchema
>

export const SecretStoreRefEntrySchema = Schema.Struct({
  ref: SecretStoreRefSchema,
  scope: SecretStoreScopeSchema,
  updatedAt: NonEmptyTrimmedString,
})
export type SecretStoreRefEntry = Schema.Schema.Type<
  typeof SecretStoreRefEntrySchema
>

export const SecretStoreListOutputSchema = Schema.Array(
  SecretStoreRefEntrySchema,
)
export type SecretStoreListOutput = Schema.Schema.Type<
  typeof SecretStoreListOutputSchema
>

export const decodeSecretStoreRef =
  Schema.decodeUnknownSync(SecretStoreRefSchema)
export const decodeSecretStoreScope = Schema.decodeUnknownSync(
  SecretStoreScopeSchema,
)
export const decodeSecretRefObject = Schema.decodeUnknownSync(
  SecretRefObjectSchema,
)

const decodeSecretRefObjectOption = Schema.decodeUnknownOption(
  SecretRefObjectSchema,
)

export function secretStoreScopeFromRef(ref: SecretStoreRef): SecretStoreScope {
  return decodeSecretStoreScope(ref.slice(0, ref.indexOf("/")))
}

function record(
  value: SecretStoreBoundaryValue,
): SecretStoreBoundaryRecord | null {
  return Option.getOrNull(decodeSecretStoreBoundaryRecord(value))
}

export function secretRefObjectFromUnknown(
  value: SecretStoreBoundaryValue,
): SecretRefObject | null {
  const decoded = decodeSecretRefObjectOption(value)
  return Option.isSome(decoded) ? decoded.value : null
}

export function collectSecretRefs(
  value: SecretStoreBoundaryValue,
): ReadonlyArray<SecretStoreRef> {
  const refs = new Set<SecretStoreRef>()
  const seen = new WeakSet<object>()

  const visit = (entry: SecretStoreBoundaryValue): void => {
    if (Array.isArray(entry)) {
      for (const item of entry) visit(item)
      return
    }
    const object = record(entry)
    if (!object) return
    if (seen.has(object)) return
    seen.add(object)

    const secretRef = secretRefObjectFromUnknown(object)
    if (secretRef) {
      refs.add(secretRef.secretRef)
    }
    for (const [key, nested] of Object.entries(object)) {
      if (key !== "secretRef") visit(nested)
    }
  }

  visit(value)
  return [...refs].sort()
}
