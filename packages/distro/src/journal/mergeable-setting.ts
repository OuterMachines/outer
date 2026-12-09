import { compareCanonicalText } from "@outer/utils/canonical-json"

interface MergeableSettingVersion {
  readonly revision: number
  readonly entryId: string
}

export function mergeableSettingOutranks(
  left: MergeableSettingVersion,
  right: MergeableSettingVersion,
) {
  return (
    left.revision > right.revision ||
    (left.revision === right.revision &&
      compareCanonicalText(left.entryId, right.entryId) > 0)
  )
}

export function replacesPreviousRevision(
  replacedRevision: number | null | undefined,
  revision: number,
) {
  return replacedRevision === revision - 1
}
