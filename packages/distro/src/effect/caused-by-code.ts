import { Predicate } from "effect"

export function causedByCode(failure: Error, code: string) {
  const seen = new Set<object>()
  let link: unknown = failure
  while (Predicate.isObject(link) && !seen.has(link)) {
    if (Predicate.hasProperty(link, "code") && link.code === code) return true
    seen.add(link)
    link = Predicate.hasProperty(link, "cause") ? link.cause : undefined
  }
  return false
}
