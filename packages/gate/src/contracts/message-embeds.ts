export interface MessageEmbedFile {
  readonly id?: string
  readonly name: string
  readonly sha256?: string
  readonly mediaType?: string
}

export interface MessageEmbedLink {
  readonly id?: string
  readonly kind?: "web" | "port"
  readonly url?: string
  readonly port?: number | { readonly port: number }
  readonly title?: string | null
}

export type MessageEmbedScheme = "attachment" | "artifact"

export interface MessageEmbedItem<File extends MessageEmbedFile> {
  readonly scheme: MessageEmbedScheme
  readonly href: string
  readonly caption: string
  readonly file: File
}

export interface MessageLinkEmbedItem<Link extends MessageEmbedLink> {
  readonly href: string
  readonly caption: string
  readonly link: Link
}

export type MessageSegment<
  File extends MessageEmbedFile,
  Link extends MessageEmbedLink = MessageEmbedLink,
> =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "embed"; readonly item: MessageEmbedItem<File> }
  | { readonly kind: "link"; readonly item: MessageLinkEmbedItem<Link> }
  | {
      readonly kind: "compare"
      readonly title?: string
      readonly items: ReadonlyArray<MessageEmbedItem<File>>
    }

export interface ParsedMessageEmbeds<
  File extends MessageEmbedFile,
  Link extends MessageEmbedLink = MessageEmbedLink,
> {
  readonly segments: ReadonlyArray<MessageSegment<File, Link>>
  readonly matchedFiles: ReadonlyArray<File>
  readonly unmatchedFiles: ReadonlyArray<File>
  readonly matchedLinks: ReadonlyArray<Link>
  readonly unmatchedLinks: ReadonlyArray<Link>
  readonly hasEmbeds: boolean
}

const EMBED_SCHEME_RE = /^(attachment|artifact):(.*)$/iu
const LINK_SCHEME_RE = /^link:(.*)$/iu
const CODE_FENCE_RE = /^[ ]{0,3}(`{3,}|~{3,})/u
const COMPARE_OPEN_RE = /^[ ]{0,3}(:{3,})compare(?:\[([^\]]*)\])?[ \t]*$/iu
const DIRECTIVE_CLOSE_RE = /^[ ]{0,3}(:{3,})[ \t]*$/u
const STANDALONE_EMBED_RE =
  /^[ \t]*!\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"\n]*")?\)[ \t]*$/u
const INLINE_EMBED_RE =
  /!\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"\n]*")?\)/gu

const decodeHrefTarget = (raw: string): string => {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

const basenameOf = (fileName: string): string => {
  const slash = Math.max(fileName.lastIndexOf("/"), fileName.lastIndexOf("\\"))
  return slash >= 0 ? fileName.slice(slash + 1) : fileName
}

const stripSha256Prefix = (value: string): string =>
  value.toLowerCase().replace(/^sha256:/u, "")

const parseScheme = (
  href: string,
):
  | { readonly scheme: MessageEmbedScheme; readonly key: string }
  | undefined => {
  const match = EMBED_SCHEME_RE.exec(href.trim())
  if (match === null) return undefined
  const rawScheme = match[1]?.toLowerCase()
  const scheme: MessageEmbedScheme =
    rawScheme === "artifact" ? "artifact" : "attachment"
  const key = decodeHrefTarget((match[2] ?? "").trim())
  return key.length === 0 ? undefined : { scheme, key }
}

/**
 * Resolves an `attachment:<ref>` or `artifact:<ref>` Markdown href against a
 * message's attached files by id, filename, basename, or sha256 digest.
 */
export function resolveMessageEmbedFile<File extends MessageEmbedFile>(
  files: ReadonlyArray<File>,
  href: string,
): { readonly scheme: MessageEmbedScheme; readonly file: File } | undefined {
  const parsed = parseScheme(href)
  if (parsed === undefined) return undefined
  const { scheme, key } = parsed
  const lower = key.toLowerCase()
  const digest = stripSha256Prefix(key)

  const matches = (file: File): boolean => {
    if (file.id !== undefined) {
      if (file.id === key || file.id.toLowerCase() === lower) return true
    }
    if (file.name === key || file.name.toLowerCase() === lower) return true
    const base = basenameOf(file.name)
    if (base === key || base.toLowerCase() === lower) return true
    if (file.sha256 !== undefined) {
      const fileDigest = stripSha256Prefix(file.sha256)
      if (fileDigest === digest) return true
    }
    return false
  }

  const found = files.find(matches)
  return found === undefined ? undefined : { scheme, file: found }
}

const normalizeUrlKey = (value: string): string | undefined => {
  if (!URL.canParse(value)) return undefined
  const parsed = new URL(value)
  const pathname =
    parsed.pathname.length > 1 && parsed.pathname.endsWith("/")
      ? parsed.pathname.slice(0, -1)
      : parsed.pathname
  return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${pathname}${parsed.search}${parsed.hash}`
}

const portNumberOf = (link: MessageEmbedLink): number | undefined =>
  typeof link.port === "number" ? link.port : link.port?.port

/**
 * Resolves a `link:<ref>` Markdown href against a message's links by id, URL,
 * served port number, title, or 1-based index.
 */
export function resolveMessageEmbedLink<Link extends MessageEmbedLink>(
  links: ReadonlyArray<Link>,
  href: string,
): Link | undefined {
  if (links.length === 0) return undefined
  const match = LINK_SCHEME_RE.exec(href.trim())
  if (match === null) return undefined
  const rawKey = (match[1] ?? "").trim()
  if (rawKey.length === 0) return undefined
  const decodedKey = decodeHrefTarget(rawKey).trim()
  const lower = decodedKey.toLowerCase()
  const rawNormalizedUrl = normalizeUrlKey(rawKey)
  const decodedNormalizedUrl = normalizeUrlKey(decodedKey)

  const byId = links.find(
    (link) =>
      link.id !== undefined &&
      (link.id === rawKey ||
        link.id === decodedKey ||
        link.id.toLowerCase() === lower),
  )
  if (byId !== undefined) return byId

  const byUrl = links.find((link) => {
    if (link.url === undefined) return false
    if (link.url === rawKey || link.url === decodedKey) return true
    const normalized = normalizeUrlKey(link.url)
    return (
      normalized !== undefined &&
      (normalized === rawNormalizedUrl || normalized === decodedNormalizedUrl)
    )
  })
  if (byUrl !== undefined) return byUrl

  const portMatch = /^(?:port:)?(\d+)$/iu.exec(decodedKey)
  if (portMatch !== null) {
    const num = Number.parseInt(portMatch[1] ?? "", 10)
    const byPort = links.find((link) => portNumberOf(link) === num)
    if (byPort !== undefined) return byPort
  }

  const byTitle = links.find(
    (link) =>
      typeof link.title === "string" &&
      link.title.trim().toLowerCase() === lower,
  )
  if (byTitle !== undefined) return byTitle

  if (/^\d+$/u.test(decodedKey)) {
    const oneBased = Number.parseInt(decodedKey, 10)
    if (oneBased >= 1 && oneBased <= links.length) {
      return links[oneBased - 1]
    }
  }

  return undefined
}

const BLOCKQUOTE_PREFIX_RE = /^(?:[ ]{0,3}>[ \t]?)+/u
const stripBlockquotePrefix = (line: string): string =>
  line.replace(BLOCKQUOTE_PREFIX_RE, "")

const normalizeTextBlock = (lines: ReadonlyArray<string>): string =>
  lines
    .join("\n")
    .replace(/^\n+|\n+$/gu, "")
    .replace(/\n{3,}/gu, "\n\n")

/**
 * Parses Outer's inline Markdown embed syntax (`![caption](attachment:...)`,
 * `![label](artifact:...)`, `![caption](link:...)`, and
 * `:::compare[Title] ... :::`) against a message's attached files and links,
 * producing ordered narrative segments plus matched and unmatched sets for both
 * in-app Unified Cards and external channels.
 */
export function parseMessageEmbeds<
  File extends MessageEmbedFile,
  Link extends MessageEmbedLink = MessageEmbedLink,
>(
  text: string,
  files: ReadonlyArray<File>,
  links: ReadonlyArray<Link> = [],
): ParsedMessageEmbeds<File, Link> {
  if ((files.length === 0 && links.length === 0) || text.trim().length === 0) {
    return {
      segments: text.trim().length === 0 ? [] : [{ kind: "text", text }],
      matchedFiles: [],
      unmatchedFiles: [...files],
      matchedLinks: [],
      unmatchedLinks: [...links],
      hasEmbeds: false,
    }
  }

  const lines = text.replace(/\r\n/gu, "\n").split("\n")
  const segments: Array<MessageSegment<File, Link>> = []
  const matchedSet = new Set<File>()
  const matchedFiles: Array<File> = []
  const matchedLinkSet = new Set<Link>()
  const matchedLinks: Array<Link> = []
  let textLines: Array<string> = []
  let activeFenceChar: "`" | "~" | undefined
  let activeFenceLen = 0

  const markMatched = (file: File) => {
    if (matchedSet.has(file)) return
    matchedSet.add(file)
    matchedFiles.push(file)
  }

  const markMatchedLink = (link: Link) => {
    if (matchedLinkSet.has(link)) return
    matchedLinkSet.add(link)
    matchedLinks.push(link)
  }

  const flushText = () => {
    const block = normalizeTextBlock(textLines)
    textLines = []
    if (block.length === 0) return
    const previous = segments.at(-1)
    if (previous !== undefined && previous.kind === "text") {
      segments[segments.length - 1] = {
        kind: "text",
        text: `${previous.text}\n\n${block}`,
      }
      return
    }
    segments.push({ kind: "text", text: block })
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ""
    const unquoted = stripBlockquotePrefix(line)

    if (activeFenceChar !== undefined) {
      textLines.push(line)
      const close = CODE_FENCE_RE.exec(unquoted)
      const marker = close?.[1]
      if (
        marker !== undefined &&
        marker[0] === activeFenceChar &&
        marker.length >= activeFenceLen &&
        unquoted.trim().slice(marker.length).trim().length === 0
      ) {
        activeFenceChar = undefined
        activeFenceLen = 0
      }
      continue
    }

    const fence = CODE_FENCE_RE.exec(unquoted)
    if (fence !== null) {
      const marker = fence[1] ?? "```"
      activeFenceChar = marker[0] === "~" ? "~" : "`"
      activeFenceLen = marker.length
      textLines.push(line)
      continue
    }

    const compareOpen = COMPARE_OPEN_RE.exec(unquoted)
    if (compareOpen !== null) {
      const colonLen = compareOpen[1]?.length ?? 3
      const title = compareOpen[2]?.trim() || undefined
      let closeIndex = -1
      for (let j = i + 1; j < lines.length; j += 1) {
        const closeMatch = DIRECTIVE_CLOSE_RE.exec(
          stripBlockquotePrefix(lines[j] ?? ""),
        )
        if (closeMatch !== null && (closeMatch[1]?.length ?? 0) >= colonLen) {
          closeIndex = j
          break
        }
      }
      if (closeIndex > i) {
        const body = lines
          .slice(i + 1, closeIndex)
          .map(stripBlockquotePrefix)
          .join("\n")
        const items: Array<MessageEmbedItem<File>> = []
        for (const match of body.matchAll(INLINE_EMBED_RE)) {
          const href = (match[2] ?? match[3] ?? "").trim()
          const resolved = resolveMessageEmbedFile(files, href)
          if (resolved === undefined) continue
          markMatched(resolved.file)
          items.push({
            scheme: resolved.scheme,
            href,
            caption: (match[1] ?? "").trim(),
            file: resolved.file,
          })
        }
        if (items.length > 0) {
          flushText()
          segments.push({ kind: "compare", title, items })
          i = closeIndex
          continue
        }
      }
    }

    const single = STANDALONE_EMBED_RE.exec(unquoted)
    if (single !== null) {
      const href = (single[2] ?? single[3] ?? "").trim()
      const resolved = resolveMessageEmbedFile(files, href)
      if (resolved !== undefined) {
        flushText()
        markMatched(resolved.file)
        segments.push({
          kind: "embed",
          item: {
            scheme: resolved.scheme,
            href,
            caption: (single[1] ?? "").trim(),
            file: resolved.file,
          },
        })
        continue
      }
      const resolvedLink = resolveMessageEmbedLink(links, href)
      if (resolvedLink !== undefined) {
        flushText()
        markMatchedLink(resolvedLink)
        segments.push({
          kind: "link",
          item: {
            href,
            caption: (single[1] ?? "").trim(),
            link: resolvedLink,
          },
        })
        continue
      }
    }

    textLines.push(line)
  }

  flushText()

  const unmatchedFiles = files.filter((file) => !matchedSet.has(file))
  const unmatchedLinks = links.filter((link) => !matchedLinkSet.has(link))
  return {
    segments,
    matchedFiles,
    unmatchedFiles,
    matchedLinks,
    unmatchedLinks,
    hasEmbeds: matchedFiles.length > 0 || matchedLinks.length > 0,
  }
}
