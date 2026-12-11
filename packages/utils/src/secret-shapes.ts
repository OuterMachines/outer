const OPENROUTER_SECRET_PREFIX = ["sk", "or"].join("-")

export const SECRET_SHAPED_PATTERNS = [
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._+/=-]{8,}/i,
  /(^|[^A-Za-z0-9_:/.-])\d{8,12}:[A-Za-z0-9_-]{33,}(?=$|[^A-Za-z0-9_-])/,
  new RegExp(
    `\\b${escapeRegex(OPENROUTER_SECRET_PREFIX)}-[A-Za-z0-9._-]{8,}\\b`,
  ),
  /\bapi[_-]?key[\s"'_:/=-]+[A-Za-z0-9._+/=-]{8,}/i,
  /\b(?:secret|token|password|credential|authorization)[\s"'_:/=-]+[A-Za-z0-9._+/=-]{8,}/i,
  /\bhttps?:\/\/(?:localhost|\[::1\]|0\.0\.0\.0|127(?:\.\d{1,3}){3}|10(?:\.\d{1,3}){3}|169\.254(?:\.\d{1,3}){2}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2}|[^/\s?#]+(?:\.internal|\.local))(?::\d+)?(?:[/?#][^\s]*)?/i,
  /\bhttps?:\/\/[^\s?#]+[/?#][^\s]*(?:token|secret|signature|credential|password)=/i,
]

export function hasSecretShapedText(value: string): boolean {
  return SECRET_SHAPED_PATTERNS.some((pattern) => pattern.test(value))
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
