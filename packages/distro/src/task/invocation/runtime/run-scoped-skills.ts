import type { SandboxRunInput } from "@outer/services/sandbox"

export function runScopedSkillsOf(
  manifest: SandboxRunInput["effectiveSkillManifest"],
): NonNullable<SandboxRunInput["runScopedSkills"]> {
  return manifest.entries.map(({ preparedSkill }) => ({
    skillId: preparedSkill.skillId,
    preparedIdentity: preparedSkill.identity,
    description: preparedSkill.display.description,
    documentContentAddress: preparedSkill.document.contentAddress,
    packageFingerprint: preparedSkill.package.fingerprint,
    disableModelInvocation: preparedSkill.policy.disableModelInvocation,
  }))
}
