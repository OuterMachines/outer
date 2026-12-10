export interface MessageEmbedFile {
  readonly id?: string
  readonly name: string
  readonly sha256?: string
  readonly mediaType?: string
}

export type MessageEmbedScheme = "attachment" | "artifact"

export interface MessageEmbedItem<File extends MessageEmbedFile> {
  readonly scheme: MessageEmbedScheme
  readonly href: string
  readonly caption: string
  readonly file: File
}

export type MessageSegment<File extends MessageEmbedFile> =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "embed"; readonly item: MessageEmbedItem<File> }
  | {
      readonly kind: "compare"
      readonly title?: string
      readonly items: ReadonlyArray<MessageEmbedItem<File>>
    }

export interface ParsedMessageEmbeds<File extends MessageEmbedFile> {
  readonly segments: ReadonlyArray<MessageSegment<File>>
  readonly matchedFiles: ReadonlyArray<File>
  readonly unmatchedFiles: ReadonlyArray<File>
  readonly hasEmbeds: boolean
}

const EMBED_SCHEME_RE = /^(attachment|artifact):(.*)$/iu
const CODE_FENCE_RE = /^[ ]{0,3}(`{3,}|~{3,})/u
const COMPARE_OPEN_RE = /^[ ]{0,3}(:{3,})compare(?:\[([^\]]*)\])?[ \t]*$/iu
const DIRECTIVE_CLOSE_RE = /^[ ]{0,3}(:{3,})[ \t]*$/u
const STANDALONE_EMBED_RE =
  /^[ \t]*!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"\n]*")?\)[ \t]*$/u
const INLINE_EMBED_RE = /!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"\n]*")?\)/gu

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

const normalizeTextBlock = (lines: ReadonlyArray<string>): string =>
  lines
    .join("\n")
    .replace(/^\n+|\n+$/gu, "")
    .replace(/\n{3,}/gu, "\n\n")

/**
 * Parses Outer's inline Markdown embed syntax (`![caption](attachment:...)`,
 * `![label](artifact:...)`, and `:::compare[Title] ... :::`) against a
 * message's attached files, producing ordered narrative segments plus matched
 * and unmatched file sets for both in-app Unified Cards and external channels.
 */
export function parseMessageEmbeds<File extends MessageEmbedFile>(
  text: string,
  files: ReadonlyArray<File>,
): ParsedMessageEmbeds<File> {
  if (files.length === 0 || text.trim().length === 0) {
    return {
      segments: text.trim().length === 0 ? [] : [{ kind: "text", text }],
      matchedFiles: [],
      unmatchedFiles: [...files],
      hasEmbeds: false,
    }
  }

  const lines = text.replace(/\r\n/gu, "\n").split("\n")
  const segments: Array<MessageSegment<File>> = []
  const matchedSet = new Set<File>()
  const matchedFiles: Array<File> = []
  let textLines: Array<string> = []
  let activeFenceChar: "`" | "~" | undefined
  let activeFenceLen = 0

  const markMatched = (file: File) => {
    if (matchedSet.has(file)) return
    matchedSet.add(file)
    matchedFiles.push(file)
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

    if (activeFenceChar !== undefined) {
      textLines.push(line)
      const close = CODE_FENCE_RE.exec(line)
      const marker = close?.[1]
      if (
        marker !== undefined &&
        marker[0] === activeFenceChar &&
        marker.length >= activeFenceLen &&
        line.trim().slice(marker.length).trim().length === 0
      ) {
        activeFenceChar = undefined
        activeFenceLen = 0
      }
      continue
    }

    const fence = CODE_FENCE_RE.exec(line)
    if (fence !== null) {
      const marker = fence[1] ?? "```"
      activeFenceChar = marker[0] === "~" ? "~" : "`"
      activeFenceLen = marker.length
      textLines.push(line)
      continue
    }

    const compareOpen = COMPARE_OPEN_RE.exec(line)
    if (compareOpen !== null) {
      const colonLen = compareOpen[1]?.length ?? 3
      const title = compareOpen[2]?.trim() || undefined
      let closeIndex = -1
      for (let j = i + 1; j < lines.length; j += 1) {
        const closeMatch = DIRECTIVE_CLOSE_RE.exec(lines[j] ?? "")
        if (closeMatch !== null && (closeMatch[1]?.length ?? 0) >= colonLen) {
          closeIndex = j
          break
        }
      }
      if (closeIndex > i) {
        const body = lines.slice(i + 1, closeIndex).join("\n")
        const items: Array<MessageEmbedItem<File>> = []
        for (const match of body.matchAll(INLINE_EMBED_RE)) {
          const href = (match[2] ?? "").trim()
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

    const single = STANDALONE_EMBED_RE.exec(line)
    if (single !== null) {
      const href = (single[2] ?? "").trim()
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
    }

    textLines.push(line)
  }

  flushText()

  const unmatchedFiles = files.filter((file) => !matchedSet.has(file))
  return {
    segments,
    matchedFiles,
    unmatchedFiles,
    hasEmbeds: matchedFiles.length > 0,
  }
}
