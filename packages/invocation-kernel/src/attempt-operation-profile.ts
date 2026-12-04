import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { Effect } from "effect"

import { durableIdentityDigest } from "@outer/invocation-kernel/durable-identity"

export const canonicalAttemptOperationJson = sharedCanonicalJson

export function attemptCanonicalDigest(
  namespace: string,
  value: GatewayUnknownValue,
) {
  return durableIdentityDigest(namespace, [
    canonicalAttemptOperationJson(value),
  ]).pipe(Effect.map((digest) => `sha256:${digest}` as const))
}
