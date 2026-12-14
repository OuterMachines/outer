import { compareCanonicalText } from "@outer/utils/canonical-json"
export function latestByComputer<
  Value extends { readonly computer: { readonly computerId: string } },
>(
  entries: ReadonlyArray<{
    readonly entryId: string
    readonly authoredAt: string
    readonly value: Value
  }>,
) {
  const latest = new Map<string, (typeof entries)[number]>()
  for (const entry of entries) {
    const prior = latest.get(entry.value.computer.computerId)
    if (
      prior === undefined ||
      prior.authoredAt < entry.authoredAt ||
      (prior.authoredAt === entry.authoredAt &&
        compareCanonicalText(prior.entryId, entry.entryId) < 0)
    )
      latest.set(entry.value.computer.computerId, entry)
  }
  return latest
}
