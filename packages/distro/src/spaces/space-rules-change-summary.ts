import type { SpaceRules } from "@outer/gate/contracts/space-rules"

function added(
  before: ReadonlyArray<string> | undefined,
  after: ReadonlyArray<string> | undefined,
) {
  const had = new Set(before ?? [])
  return (after ?? []).filter((item) => !had.has(item))
}

export function spaceRulesChangeSummary(
  before: SpaceRules | null,
  after: SpaceRules,
): ReadonlyArray<string> {
  const skillsBefore = before?.policies.skills
  const skillsAfter = after.policies.skills
  const routeBefore =
    before?.policies.executionDefaults?.default?.modelRouteRef.routeId
  const routeAfter =
    after.policies.executionDefaults?.default?.modelRouteRef.routeId
  const intentsBefore = (before?.intents ?? []).map((intent) => intent.name)
  return [
    ...added(skillsBefore?.enabled, skillsAfter?.enabled).map(
      (skill) => `turn on the ${skill} skill`,
    ),
    ...added(skillsBefore?.disabled, skillsAfter?.disabled).map(
      (skill) => `turn off the ${skill} skill`,
    ),
    ...(routeAfter !== undefined && routeAfter !== routeBefore
      ? [`run its Tasks on ${routeAfter}`]
      : []),
    ...added(
      intentsBefore,
      after.intents.map((intent) => intent.name),
    ).map((intent) => `add the workflow ${intent}`),
  ]
}
