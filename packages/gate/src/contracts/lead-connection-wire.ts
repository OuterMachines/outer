import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import type {
  ContractDirection,
  ContractRule,
} from "@outer/gate/contracts/contract-rule"
import {
  type ContractChain,
  contractRevisionsChain,
  translateContractValue,
} from "@outer/gate/contracts/contract-translator"
import { LEAD_PROTOCOL } from "@outer/gate/contracts/lead"

export const LEAD_PROTOCOL_OLDEST = 5

export const LEAD_PROTOCOLS_SPOKEN = {
  oldest: LEAD_PROTOCOL_OLDEST,
  newest: LEAD_PROTOCOL,
} as const

export type LeadConnectionMessage =
  | "hello"
  | "append"
  | "write"
  | "read"
  | "watch"
  | "backfill"
  | "put"
  | "get"
  | "open"
  | "tail"

export type LeadConnectionRule = ContractRule & {
  readonly protocol: number
}

export const LEAD_CONNECTION_RULES: ReadonlyArray<LeadConnectionRule> = []

export const LEAD_SIGNED_BODIES = {
  hello: { request: [], response: [] },
  append: { request: [["records"]], response: [] },
  write: { request: [["write"]], response: [] },
  read: { request: [], response: [] },
  put: { request: [], response: [] },
  get: { request: [], response: [] },
  open: { request: [], response: [] },
  tail: {
    request: [
      ["items", "*", "record"],
      ["items", "*", "write"],
    ],
    response: [],
  },
  watch: {
    request: [],
    response: [
      ["entries", "*", "item", "record"],
      ["entries", "*", "item", "write"],
    ],
  },
  backfill: {
    request: [],
    response: [
      ["entries", "*", "item", "record"],
      ["entries", "*", "item", "write"],
    ],
  },
} as const satisfies Record<
  LeadConnectionMessage,
  Record<ContractDirection, ReadonlyArray<ReadonlyArray<string>>>
>

const chains = new Map<string, ContractChain | null>()

const chainOf = (
  message: LeadConnectionMessage,
  direction: ContractDirection,
  agreed: number,
  upward: boolean,
): ContractChain | null => {
  if (agreed >= LEAD_PROTOCOL) return null
  const route = `${message}\u0000${direction}\u0000${agreed}\u0000${upward}`
  const known = chains.get(route)
  if (known !== undefined) return known
  const rules = LEAD_CONNECTION_RULES.filter(
    (rule) =>
      rule.message === `lead:${message}` &&
      rule.direction === direction &&
      rule.protocol > agreed &&
      rule.protocol <= LEAD_PROTOCOL,
  )
  const protocols = [...new Set(rules.map((rule) => rule.protocol))].sort(
    (left, right) => (upward ? left - right : right - left),
  )
  const chain =
    protocols.length === 0
      ? null
      : contractRevisionsChain({
          revisions: protocols.map((protocol) =>
            rules.filter((rule) => rule.protocol === protocol),
          ),
          upward,
          signed: LEAD_SIGNED_BODIES[message][direction],
        })
  chains.set(route, chain)
  return chain
}

export const leadConnectionFromOlder = (
  message: LeadConnectionMessage,
  direction: ContractDirection,
  agreed: number,
  value: GatewayUnknownValue,
): GatewayUnknownValue => {
  const chain = chainOf(message, direction, agreed, true)
  return chain === null ? value : translateContractValue(chain, value)
}

export const leadConnectionForOlder = (
  message: LeadConnectionMessage,
  direction: ContractDirection,
  agreed: number,
  value: GatewayUnknownValue,
): GatewayUnknownValue => {
  const chain = chainOf(message, direction, agreed, false)
  return chain === null ? value : translateContractValue(chain, value)
}
