import type { TaskEvidenceRef } from "@outer/gate/contracts/task"

export function evidenceRefKey(ref: TaskEvidenceRef) {
  return `${ref.taskId}:${ref.evidenceId}:${ref.kind}`
}

export function mergeEvidenceRefs(
  refs: ReadonlyArray<TaskEvidenceRef>,
  next: ReadonlyArray<TaskEvidenceRef>,
) {
  const seen = new Set(refs.map(evidenceRefKey))
  const output = [...refs]
  for (const ref of next) {
    const key = evidenceRefKey(ref)
    if (seen.has(key)) continue
    seen.add(key)
    output.push(ref)
  }
  return output
}

export function evidenceRefAliasKeys(ref: TaskEvidenceRef) {
  const taskIds = new Set([ref.taskId])
  if (ref.taskId.startsWith("task:")) {
    taskIds.add(ref.taskId.slice("task:".length))
  } else {
    taskIds.add(`task:${ref.taskId}`)
  }

  const evidenceIds = new Set([ref.evidenceId])
  const kindPrefix = `${ref.kind}:`
  if (ref.evidenceId.startsWith(kindPrefix)) {
    evidenceIds.add(ref.evidenceId.slice(kindPrefix.length))
  }
  const suffixIndex = ref.evidenceId.lastIndexOf(":")
  if (suffixIndex !== -1 && suffixIndex < ref.evidenceId.length - 1) {
    evidenceIds.add(ref.evidenceId.slice(suffixIndex + 1))
  }

  return [...taskIds].flatMap((taskId) =>
    [...evidenceIds].map((evidenceId) => `${ref.kind}:${taskId}:${evidenceId}`),
  )
}

export function modelOutputEvidenceRefLookup(
  knownRefs: ReadonlyArray<TaskEvidenceRef>,
) {
  const lookup = new Map<
    string,
    { readonly key: string; readonly ref: TaskEvidenceRef } | null
  >()
  for (const ref of knownRefs) {
    const canonicalKey = evidenceRefKey(ref)
    for (const alias of evidenceRefAliasKeys(ref)) {
      const existing = lookup.get(alias)
      if (existing === undefined) {
        lookup.set(alias, { key: canonicalKey, ref })
      } else if (existing !== null && existing.key !== canonicalKey) {
        lookup.set(alias, null)
      }
    }
  }
  return lookup
}

export function normalizeModelOutputEvidenceRefs(input: {
  readonly claimedRefs: ReadonlyArray<TaskEvidenceRef>
  readonly knownRefs: ReadonlyArray<TaskEvidenceRef>
}) {
  const lookup = modelOutputEvidenceRefLookup(input.knownRefs)
  const output: TaskEvidenceRef[] = []
  const seen = new Set<string>()
  for (const claimedRef of input.claimedRefs) {
    const resolved = lookup.get(
      `${claimedRef.kind}:${claimedRef.taskId}:${claimedRef.evidenceId}`,
    )
    if (!resolved) continue
    const key = evidenceRefKey(resolved.ref)
    if (seen.has(key)) continue
    seen.add(key)
    output.push(resolved.ref)
  }
  return output
}
