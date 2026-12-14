import {
  Marked,
  type MarkedToken,
  type Token,
  type TokenizerExtension,
} from "marked"
export { splitMarkdownBlocks } from "#internal/markdown-blocks"

interface CompareImageItem {
  readonly href: string
  readonly text: string
  readonly title?: string
}

export interface CompareBlockToken {
  readonly type: "outer_compare"
  readonly raw: string
  readonly title?: string
  readonly items: ReadonlyArray<CompareImageItem>
}

export const isCompareBlockToken = (token: Token): token is CompareBlockToken =>
  token.type === "outer_compare"

const MARKED_TOKEN_TYPES: ReadonlySet<string> = new Set<MarkedToken["type"]>([
  "blockquote",
  "br",
  "checkbox",
  "code",
  "codespan",
  "def",
  "del",
  "em",
  "escape",
  "heading",
  "hr",
  "html",
  "image",
  "link",
  "list",
  "list_item",
  "paragraph",
  "space",
  "strong",
  "table",
  "text",
])

export const isMarkedToken = (token: Token): token is MarkedToken =>
  MARKED_TOKEN_TYPES.has(token.type)

interface MarkdownCompareLabel {
  readonly badge: string
  readonly caption?: string
}

export function splitCompareLabel(
  text: string,
  fallbackBadge: string,
): MarkdownCompareLabel {
  const trimmed = text.trim()
  if (trimmed.length === 0) return { badge: fallbackBadge }
  const separator =
    /^(Before|After|Old|New|Light|Dark)\s*(?:—|--|:|-)\s*(.+)$/iu
  const match = separator.exec(trimmed)
  if (match !== null) {
    return {
      badge: match[1] ?? fallbackBadge,
      caption: match[2]?.trim() || undefined,
    }
  }
  if (trimmed.length <= 16) return { badge: trimmed }
  return { badge: fallbackBadge, caption: trimmed }
}

const COMPARE_BLOCK_RE =
  /^[ ]{0,3}:{3,}compare(?:\[([^\]]*)\])?[ \t]*\n([\s\S]*?)\n[ ]{0,3}:{3,}[ \t]*(?:\n+|$)/iu
const COMPARE_IMAGE_RE =
  /!\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+"([^"\n]*)")?\)/gu

const compareBlockExtension: TokenizerExtension = {
  name: "outer_compare",
  level: "block",
  start(src: string) {
    return src.search(/^[ ]{0,3}:{3,}compare\b/imu)
  },
  tokenizer(src: string) {
    const match = COMPARE_BLOCK_RE.exec(src)
    if (match === null) return undefined
    const title = match[1]?.trim() || undefined
    const body = match[2] ?? ""
    const items: Array<CompareImageItem> = []
    for (const imageMatch of body.matchAll(COMPARE_IMAGE_RE)) {
      const href = (imageMatch[2] ?? imageMatch[3] ?? "").trim()
      if (!href) continue
      items.push({
        text: imageMatch[1] ?? "",
        href,
        title: imageMatch[4] || undefined,
      })
    }
    if (items.length === 0) return undefined
    return {
      type: "outer_compare",
      raw: match[0],
      title,
      items,
    }
  },
}

const outerMarked = new Marked({ gfm: true, breaks: false }).use({
  extensions: [compareBlockExtension],
})

const MAX_TOKEN_CACHE_ENTRIES = 1024
const markdownTokenCache = new Map<string, ReadonlyArray<Token>>()

export function lexMarkdownCached(source: string): ReadonlyArray<Token> {
  const cached = markdownTokenCache.get(source)
  if (cached !== undefined) {
    markdownTokenCache.delete(source)
    markdownTokenCache.set(source, cached)
    return cached
  }
  const tokens = outerMarked.lexer(source)
  markdownTokenCache.set(source, tokens)
  if (markdownTokenCache.size > MAX_TOKEN_CACHE_ENTRIES) {
    const oldest = markdownTokenCache.keys().next().value
    if (oldest !== undefined) markdownTokenCache.delete(oldest)
  }
  return tokens
}
