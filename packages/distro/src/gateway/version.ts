import { CONTRACT_REVISION } from "@outer/gate/contracts/contract-revision"
import { ContractRevisionSchema } from "@outer/gate/contracts/contract-rule"
import { Schema } from "effect"
import distroPackageJson from "../../package.json" with { type: "json" }

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const PositiveInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
const DistroPackageJsonSchema = Schema.Struct({
  version: NonEmptyString,
})

const GatewayVersionResponseSchema = Schema.Struct({
  version: NonEmptyString,
  contractRevision: ContractRevisionSchema,
  substrateEpoch: Schema.NullOr(PositiveInteger),
})
type GatewayVersionResponse = Schema.Schema.Type<
  typeof GatewayVersionResponseSchema
>

export const distroVersion = Schema.decodeUnknownSync(DistroPackageJsonSchema)(
  distroPackageJson,
).version

export function gatewayVersion(input: {
  readonly substrateEpoch?: number | null
}): GatewayVersionResponse {
  return Schema.decodeUnknownSync(GatewayVersionResponseSchema)({
    version: distroVersion,
    contractRevision: CONTRACT_REVISION,
    substrateEpoch: input.substrateEpoch ?? null,
  })
}
