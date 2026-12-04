import { Result, Schema } from "effect"
import * as Base64Url from "effect/encoding/Base64Url"

const PartitionNamespaceSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u),
)

const PartitionEncodedKeySchema = Schema.String.check(
  Schema.isMinLength(2),
  Schema.isMaxLength(342),
  Schema.makeFilter((encodedKey) =>
    Result.match(Base64Url.decode(encodedKey), {
      onFailure: () => "Expected canonical unpadded base64url",
      onSuccess: (bytes) =>
        bytes.length >= 1 &&
        bytes.length <= 256 &&
        Base64Url.encode(bytes) === encodedKey
          ? undefined
          : "Expected 1-256 canonical base64url bytes",
    }),
  ),
)

export const PartitionIdentitySchema = Schema.Struct({
  version: Schema.Literal(1),
  namespace: PartitionNamespaceSchema,
  encodedKey: PartitionEncodedKeySchema,
})
export type PartitionIdentity = Schema.Schema.Type<
  typeof PartitionIdentitySchema
>
