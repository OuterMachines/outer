import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import type { EffectiveSkillManifest } from "@outer/gate/contracts"

import { Effect } from "effect"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const canonicalEffectiveSkillManifestJson = sharedCanonicalJson

export function effectiveSkillManifestDigest(
  manifest: Omit<EffectiveSkillManifest, "digest">,
) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest(
      "SHA-256",
      new TextEncoder().encode(canonicalEffectiveSkillManifestJson(manifest)),
    )
    return `sha256:${Hex.encode(digest)}` as const
  })
}
