import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  type ContractRule,
  ContractRevisionSchema,
} from "@outer/gate/contracts/contract-rule"
import { CONTRACT_REVISIONS } from "@outer/gate/contracts/contract-revisions"
import { CONTRACT_RULES } from "@outer/gate/contracts/contract-rules"

export const CONTRACT_REVISION_HEADER = "x-outer-contract-revision"
export const CONTRACT_DIGEST_HEADER = "x-outer-contract-digest"
export const CONTRACT_REVISION_QUERY = "contractRevision"

const sealedRuleRevisions = new Map(
  CONTRACT_REVISIONS.flatMap((entry) =>
    entry.rules.map((rule) => [rule, entry.revision] as const),
  ),
)
const sealedRevision = CONTRACT_REVISIONS.at(-1)?.revision ?? 0

export const PENDING_CONTRACT_RULES: ReadonlyArray<ContractRule> =
  CONTRACT_RULES.filter((rule) => !sealedRuleRevisions.has(rule.id))

export const CONTRACT_REVISION =
  sealedRevision + (PENDING_CONTRACT_RULES.length > 0 ? 1 : 0)

export const CONTRACT_OLDEST_REVISION = CONTRACT_REVISIONS[0]?.revision ?? 0

const recordedRevision = CONTRACT_REVISIONS.at(-1)

export const CONTRACT_DIGEST: string | null =
  recordedRevision?.revision === CONTRACT_REVISION
    ? (recordedRevision.contract ?? null)
    : null

export function anotherBuildOfThisRevision(
  gatewayDigest: string | null | undefined,
): gatewayDigest is string {
  return (
    CONTRACT_DIGEST !== null &&
    typeof gatewayDigest === "string" &&
    gatewayDigest.length > 0 &&
    gatewayDigest !== CONTRACT_DIGEST
  )
}

const lastSealedRevision =
  CONTRACT_REVISIONS.filter((entry) => entry.sealed === true).at(-1)
    ?.revision ?? 0

export const CONTRACT_PLUGIN_REVISION =
  lastSealedRevision + (CONTRACT_REVISION > lastSealedRevision ? 1 : 0)

export function contractRuleRevision(rule: ContractRule): number {
  return sealedRuleRevisions.get(rule.id) ?? CONTRACT_REVISION
}

const ContractRevisionTextSchema = Schema.String.check(
  Schema.isPattern(/^(?:0|[1-9][0-9]{0,8})$/u),
)

export function parseContractRevision(
  value: string | null | undefined,
): Option.Option<number> {
  return value === null || value === undefined
    ? Option.none()
    : Option.map(
        Schema.decodeUnknownOption(ContractRevisionTextSchema)(value.trim()),
        Number,
      )
}

const ContractRevisionRefusalCodeSchema = Schema.Literals([
  "update_app",
  "update_gateway",
])

export const ContractRevisionRefusalSchema = Schema.Struct({
  code: ContractRevisionRefusalCodeSchema,
  message: Schema.String,
  appRevision: ContractRevisionSchema,
  gatewayRevision: ContractRevisionSchema,
  oldestRevision: ContractRevisionSchema,
})
export type ContractRevisionRefusal = typeof ContractRevisionRefusalSchema.Type

export const ContractRevisionRefusedBodySchema = Schema.Struct({
  _tag: Schema.Literal("OuterContractRevisionRefused"),
  name: Schema.Literal("OuterContractRevisionRefused"),
  code: ContractRevisionRefusalCodeSchema,
  data: ContractRevisionRefusalSchema,
})

export const CONTRACT_REVISION_REFUSED_STATUS = 426

type ContractRevisionVerdict =
  | { readonly kind: "same" }
  | { readonly kind: "translate"; readonly app: number }
  | { readonly kind: "refuse"; readonly refusal: ContractRevisionRefusal }

function contractRevisionRefusal(input: {
  readonly app: number
  readonly gateway: number
  readonly oldest: number
}): ContractRevisionRefusal | null {
  if (input.app >= input.oldest && input.app <= input.gateway) return null
  const code = input.app > input.gateway ? "update_gateway" : "update_app"
  return {
    code,
    message:
      code === "update_gateway"
        ? `This app speaks contract revision ${input.app} and the Gateway speaks revisions ${input.oldest} to ${input.gateway}; update the Gateway.`
        : `This app speaks contract revision ${input.app} and the Gateway speaks revisions ${input.oldest} to ${input.gateway}; update the app.`,
    appRevision: input.app,
    gatewayRevision: input.gateway,
    oldestRevision: input.oldest,
  }
}

export function contractRevisionVerdict(
  app: Option.Option<number>,
): ContractRevisionVerdict {
  if (Option.isNone(app) || app.value === CONTRACT_REVISION)
    return { kind: "same" }
  const refusal = contractRevisionRefusal({
    app: app.value,
    gateway: CONTRACT_REVISION,
    oldest: CONTRACT_OLDEST_REVISION,
  })
  return refusal === null
    ? { kind: "translate", app: app.value }
    : { kind: "refuse", refusal }
}
