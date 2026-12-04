import {
  type CurrentPreparedSkillRegistry,
  CurrentPreparedSkillRegistrySchema,
  SpaceCompositionResultSchema,
} from "@outer/gate"
import { Effect, Schema } from "effect"
const decodeProjectedSkillItem = Schema.decodeUnknownEffect(
  SpaceCompositionResultSchema.fields.skills.value,
)

export function projectPreparedSkills(input: CurrentPreparedSkillRegistry) {
  return Effect.gen(function* () {
    const registry = yield* Schema.decodeUnknownEffect(
      CurrentPreparedSkillRegistrySchema,
      { onExcessProperty: "error" },
    )(input)
    return {
      revision: registry.revision,
      diagnostics: registry.diagnostics,
      skills: yield* Effect.forEach(registry.entries, (entry) =>
        decodeProjectedSkillItem({
          id: entry.preparedSkill.skillId,
          displayName: entry.preparedSkill.display.name,
          description: entry.preparedSkill.display.description,
          image: null,
          enabled: entry.enabled,
          source:
            entry.selectionReason === "space_policy_enabled" ||
            entry.selectionReason === "space_policy_disabled"
              ? "binding"
              : "default",
          installed: true,
          packageSourceType: entry.source.kind,
          settings: null,
          disableModelInvocation:
            entry.preparedSkill.policy.disableModelInvocation,
          preparedIdentity: entry.preparedSkill.identity,
          preparedOwner: entry.preparedSkill.owner,
          preparedBundle: entry.preparedSkill.bundle,
          documentContentAddress: entry.preparedSkill.document.contentAddress,
          currentFingerprint: entry.preparedSkill.integrityFingerprint,
          bundleFingerprint: entry.source.bundleFingerprint,
          registryRevision: registry.revision,
          diagnostics: entry.diagnostics,
        }),
      ),
    }
  })
}
