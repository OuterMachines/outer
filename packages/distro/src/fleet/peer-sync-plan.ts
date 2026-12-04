import type { FleetSpaceReplicationRule } from "@outer/gate/contracts/fleet-replication-law"
import { canonicalJson } from "#outer/space-lanes/canonical-json"

export type FleetPeerSyncPlanEntry = {
  readonly localRule: FleetSpaceReplicationRule
  readonly peerRule: FleetSpaceReplicationRule
  readonly authorComputerId: string
  readonly formerAuthor: boolean
  readonly additionalVersions: ReadonlyArray<{
    readonly ruleId: string
    readonly recordSchemaVersion: string
  }>
}

export function peerSyncPlan(input: {
  readonly replication: ReadonlyArray<FleetSpaceReplicationRule>
  readonly localRules: ReadonlyArray<FleetSpaceReplicationRule>
  readonly computerId: string
  readonly at: string
  readonly formerAuthors?: ReadonlyArray<string>
  readonly unpairedAuthors?: ReadonlyArray<string>
}): Array<FleetPeerSyncPlanEntry> {
  const { replication, computerId, at } = input
  const ownerKeys = new Map<FleetSpaceReplicationRule, string>()
  const ownerKeyOf = (rule: FleetSpaceReplicationRule) => {
    const known = ownerKeys.get(rule)
    if (known !== undefined) return known
    const key = canonicalJson(rule.subject.owner)
    ownerKeys.set(rule, key)
    return key
  }
  const familyKey = (
    ownerKey: string,
    recordFamily: string,
    recordSchemaVersion: string,
  ) => JSON.stringify([ownerKey, recordFamily, recordSchemaVersion])
  const readableByFamily = new Map<string, Array<FleetSpaceReplicationRule>>()
  const authoringComputers = new Map<string, Set<string>>()
  for (const rule of replication) {
    if (!rule.actions.includes("read") || rule.expiresAt <= at) continue
    const key = familyKey(
      ownerKeyOf(rule),
      rule.recordFamily,
      rule.recordSchemaVersion,
    )
    readableByFamily.set(key, [...(readableByFamily.get(key) ?? []), rule])
    if (rule.actions.includes("author"))
      authoringComputers.set(
        key,
        (authoringComputers.get(key) ?? new Set()).add(
          rule.subject.computer.computerId,
        ),
      )
  }
  const readable = (
    localRule: FleetSpaceReplicationRule,
    recordSchemaVersion: string,
  ) =>
    readableByFamily.get(
      familyKey(
        ownerKeyOf(localRule),
        localRule.recordFamily,
        recordSchemaVersion,
      ),
    ) ?? []
  const holds = (
    computerRef: string,
    localRule: FleetSpaceReplicationRule,
    recordSchemaVersion: string,
    action: "read" | "author",
  ) =>
    action === "read"
      ? readable(localRule, recordSchemaVersion).some(
          (rule) => rule.subject.computer.computerId === computerRef,
        )
      : (
          authoringComputers.get(
            familyKey(
              ownerKeyOf(localRule),
              localRule.recordFamily,
              recordSchemaVersion,
            ),
          ) ?? new Set<string>()
        ).has(computerRef)
  const families = new Map<string, Array<FleetSpaceReplicationRule>>()
  for (const localRule of input.localRules) {
    const key = JSON.stringify([ownerKeyOf(localRule), localRule.recordFamily])
    families.set(key, [...(families.get(key) ?? []), localRule])
  }
  return [...families.values()].flatMap(
    (familyRules): Array<FleetPeerSyncPlanEntry> => {
      const versions = familyRules.toSorted((left, right) =>
        left.recordSchemaVersion < right.recordSchemaVersion ? -1 : 1,
      )
      const [localRule] = versions
      if (localRule === undefined) return []
      const peerRules = readable(
        localRule,
        localRule.recordSchemaVersion,
      ).filter((rule) => rule.subject.computer.computerId !== computerId)
      const currentAuthors = [
        ...new Set(
          peerRules
            .filter((rule) => rule.actions.includes("author"))
            .map((rule) => rule.subject.computer.computerId),
        ),
      ]
      const lawful = new Set(
        replication.map((rule) => rule.subject.computer.computerId),
      )
      const unpaired = [...new Set(input.unpairedAuthors ?? [])]
        .filter((authorComputerId) => authorComputerId !== computerId)
        .filter((authorComputerId) => !lawful.has(authorComputerId))
        .sort()
      const authors = [
        ...currentAuthors.map((authorComputerId) => ({
          authorComputerId,
          formerAuthor: false,
          unlisted: false,
        })),
        ...unpaired.map((authorComputerId) => ({
          authorComputerId,
          formerAuthor: false,
          unlisted: true,
        })),
        ...[...new Set(input.formerAuthors ?? [])]
          .filter((authorComputerId) => authorComputerId !== computerId)
          .filter((authorComputerId) => !lawful.has(authorComputerId))
          .filter((authorComputerId) => !unpaired.includes(authorComputerId))
          .sort()
          .map((authorComputerId) => ({
            authorComputerId,
            formerAuthor: true,
            unlisted: false,
          })),
      ]
      const siblings = versions.filter((version) => version !== localRule)
      return peerRules.flatMap((peerRule) =>
        authors.map(({ authorComputerId, formerAuthor, unlisted }) => ({
          localRule,
          peerRule,
          authorComputerId,
          formerAuthor,
          additionalVersions: siblings
            .filter(
              (sibling) =>
                holds(
                  peerRule.subject.computer.computerId,
                  localRule,
                  sibling.recordSchemaVersion,
                  "read",
                ) &&
                (formerAuthor ||
                  unlisted ||
                  holds(
                    authorComputerId,
                    localRule,
                    sibling.recordSchemaVersion,
                    "author",
                  )),
            )
            .map((sibling) => ({
              ruleId: sibling.ruleId,
              recordSchemaVersion: sibling.recordSchemaVersion,
            })),
        })),
      )
    },
  )
}
