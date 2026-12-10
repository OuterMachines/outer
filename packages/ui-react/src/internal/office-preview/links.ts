// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import type { WordLink } from "#internal/office-preview/word-protocol"

/** Only safe external schemes are opened; javascript:, file:, etc. remain inert text. */
const ALLOWED_SCHEMES = new Set(["http:", "https:", "mailto:"])

export function externalUrl(href: string): string | undefined {
  const trimmed = href.trim()
  if (trimmed.length === 0) return undefined
  try {
    const url = new URL(trimmed)
    return ALLOWED_SCHEMES.has(url.protocol) ? url.href : undefined
  } catch {
    return undefined
  }
}

export function wordLink(href: string | undefined): WordLink | undefined {
  if (!href) return undefined
  if (href.startsWith("#")) {
    return href.length > 1
      ? { kind: "internal", bookmark: href.slice(1) }
      : undefined
  }
  const url = externalUrl(href)
  return url ? { kind: "external", url } : undefined
}
