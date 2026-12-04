import { Schema } from "effect"

export const SHARE_DISCLOSURE_TIERS = [
  "exists",
  "status",
  "activity-narrative",
  "artifacts",
] as const

export const ShareDisclosureTierSchema = Schema.Literals(SHARE_DISCLOSURE_TIERS)
export type ShareDisclosureTier = Schema.Schema.Type<
  typeof ShareDisclosureTierSchema
>

const SHARE_DISCLOSURE_TIER_RANK = new Map<ShareDisclosureTier, number>(
  SHARE_DISCLOSURE_TIERS.map((tier, rank) => [tier, rank]),
)

export function shareDisclosureTierRank(tier: ShareDisclosureTier): number {
  return SHARE_DISCLOSURE_TIER_RANK.get(tier) ?? -1
}
