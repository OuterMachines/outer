import type { EffectiveSkillManifest } from "@outer/gate/contracts/prepared-skill"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { Effect } from "effect"
import { sha256Hex } from "#outer/crypto/hash"

export function preparedSkillsDigest(manifest: EffectiveSkillManifest) {
  const skills = manifest.entries
    .map(
      (entry) =>
        [
          entry.preparedSkill.skillId,
          entry.preparedSkill.package.fingerprint,
        ] as const,
    )
    .sort(([left], [right]) => compareCanonicalText(left, right))
  return sha256Hex([
    canonicalJson(["outer.prepared-skills-folder.v1", skills]),
  ]).pipe(Effect.map((hex) => `sha256:${hex}`))
}
