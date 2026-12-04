import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { Effect } from "effect"
import { sha256Base64Url, sha256Hex } from "#sha256"

export function durableIdentityDigest(
  namespace: string,
  parts: ReadonlyArray<string>,
) {
  return sha256Hex(sharedCanonicalJson([namespace, ...parts]))
}

export function durableIdentityBase64Url(
  namespace: string,
  parts: ReadonlyArray<string>,
) {
  return sha256Base64Url(sharedCanonicalJson([namespace, ...parts]))
}

export function durableIdentityPathSegment(
  kind: string,
  namespace: string,
  parts: ReadonlyArray<string>,
) {
  return durableIdentityDigest(namespace, parts).pipe(
    Effect.map((digest) => `${kind}-sha256-${digest}`),
  )
}
