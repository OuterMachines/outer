import { styles as s0 } from "#components/markdown/markdown.stylex"
import * as stylex from "@stylexjs/stylex"
import { CopyCodeButton } from "#components/copyable-code/copyable-code"
import { Icon } from "#components/icon/icon"
import {
  CompareEmbed,
  InlineArtifactStrip,
  InlineAudioEmbed,
  InlineImageEmbed,
  InlineLinkEmbed,
  InlineVideoEmbed,
  splitCompareLabel,
  type MarkdownArtifactPreview,
  type MarkdownArtifactPreviewLine,
  type MarkdownCompareSide,
  type MarkdownMediaEmbed,
} from "#components/markdown/markdown-embeds"
import {
  highlightDocument,
  type DocumentHighlight,
} from "#internal/document-highlight/document-highlight"
import { splitMarkdownBlocks } from "#internal/markdown-blocks"
import {
  isMediaImageDecoded,
  rememberDecodedMediaImage,
} from "#internal/media-preload-cache"
import { useInOutgoingBubble } from "#internal/presentation/outgoing-bubble"
import { Effect, Fiber } from "effect"
import {
  Marked,
  type MarkedToken,
  type Token,
  type TokenizerExtension,
  type Tokens,
} from "marked"
import {
  createContext,
  Fragment,
  isValidElement,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useState,
} from "react"

export type {
  MarkdownArtifactPreview,
  MarkdownArtifactPreviewLine,
  MarkdownCompareSide,
  MarkdownMediaEmbed,
}

const SAFE_LINK = /^(?:https?:|mailto:)/iu
const SAFE_IMAGE =
  /^(?:https?:|data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml);)/iu
const SAFE_MEDIA =
  /^(?:https?:|blob:|\/(?!\/)|data:(?:image|video|audio)\/[a-z0-9.+-]+;)/iu

const isSafeLink = (href: string): boolean => SAFE_LINK.test(href.trim())
const isSafeImage = (href: string): boolean => SAFE_IMAGE.test(href.trim())
const isSafeMedia = (href: string): boolean => SAFE_MEDIA.test(href.trim())

export type MarkdownAppLinkResolver = (
  href: string,
  children: ReactNode,
) => ReactNode | undefined

const MarkdownAppLinkResolverContext = createContext<
  MarkdownAppLinkResolver | undefined
>(undefined)

export type MarkdownFilePathResolver = (
  path: string,
  children: ReactNode,
) => ReactNode

export const MarkdownFilePathContext = createContext<
  MarkdownFilePathResolver | undefined
>(undefined)

const PATH_SEGMENT = "[^\\s/`\"'<>\\[\\]{}()|*,;]+"
const FILE_PATH_IN_TEXT = new RegExp(
  `(?<![^\\s(\\["'“‘])(?:~(?:/${PATH_SEGMENT})+|(?:/${PATH_SEGMENT}){2,})/?`,
  "gu",
)
const FILE_PATH_WHOLE = /^(?:~\/|\/[^/\s]+\/)[^\n]*$/u
const FILE_URL_PREFIX = /^file:\/\/(?:localhost)?/iu
const FILE_PATH_HREF = /^(?:~\/|\/[^/])/u
const TRAILING_PUNCTUATION = /[.:!?…”’]+$/u
const LINE_SUFFIX = /(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/u

const filePathOf = (written: string): string => written.replace(LINE_SUFFIX, "")

const filePathOfHref = (href: string): string | undefined => {
  const target = href.trim().replace(FILE_URL_PREFIX, "")
  return FILE_PATH_HREF.test(target) ? filePathOf(target) : undefined
}

export const MarkdownFileLink = ({
  label,
  onReveal,
  children,
}: {
  readonly label: string
  readonly onReveal: () => void
  readonly children: ReactNode
}) => (
  <span
    {...stylex.props(s0.link, s0.fileLink)}
    role="button"
    tabIndex={0}
    title={label}
    onClick={onReveal}
    onKeyDown={(event) => {
      if (event.key !== "Enter" && event.key !== " ") return
      event.preventDefault()
      onReveal()
    }}
  >
    {children}
  </span>
)

export type MarkdownImageResolver = (href: string) => string | undefined

const MarkdownImageResolverContext = createContext<
  MarkdownImageResolver | undefined
>(undefined)

export type MarkdownEmbedResolver = (
  href: string,
  text: string,
  title?: string | null,
) => MarkdownMediaEmbed | ReactNode | undefined

const MarkdownEmbedResolverContext = createContext<
  MarkdownEmbedResolver | undefined
>(undefined)

const isMarkdownMediaEmbed = (
  value: MarkdownMediaEmbed | ReactNode | undefined,
): value is MarkdownMediaEmbed =>
  typeof value === "object" &&
  value !== null &&
  !isValidElement(value) &&
  "kind" in value &&
  (value.kind === "image" ||
    value.kind === "video" ||
    value.kind === "audio" ||
    value.kind === "artifact" ||
    value.kind === "link")

const renderResolvedEmbed = (
  resolved: MarkdownMediaEmbed | ReactNode,
  fallbackText: string,
): ReactNode => {
  if (!isMarkdownMediaEmbed(resolved)) return resolved
  switch (resolved.kind) {
    case "image":
      return isSafeMedia(resolved.src) ? (
        <InlineImageEmbed embed={resolved} />
      ) : (
        fallbackText
      )
    case "video":
      return isSafeMedia(resolved.src) ? (
        <InlineVideoEmbed embed={resolved} />
      ) : (
        fallbackText
      )
    case "audio":
      return isSafeMedia(resolved.src) ? (
        <InlineAudioEmbed embed={resolved} />
      ) : (
        fallbackText
      )
    case "artifact":
      return <InlineArtifactStrip embed={resolved} />
    case "link":
      return <InlineLinkEmbed embed={resolved} />
    default:
      return fallbackText
  }
}

const MarkdownImage = ({
  href,
  text,
  title,
}: {
  readonly href: string
  readonly text: string
  readonly title: string | null | undefined
}) => {
  const resolveImage = useContext(MarkdownImageResolverContext)
  const resolved = resolveImage?.(href)
  const source = resolved ?? href
  const allowed =
    resolved !== undefined ? isSafeMedia(source) : isSafeImage(source)
  const [loaded, setLoaded] = useState(() => isMediaImageDecoded(source))
  const bindImage = useCallback(
    (element: HTMLImageElement | null) => {
      if (
        element !== null &&
        !loaded &&
        element.complete &&
        element.naturalWidth > 0
      ) {
        rememberDecodedMediaImage(
          source,
          element.naturalWidth,
          element.naturalHeight,
        )
        setLoaded(true)
      }
    },
    [loaded, source],
  )
  return allowed ? (
    <span {...stylex.props(s0.imageFrame)}>
      <img
        ref={bindImage}
        {...stylex.props(s0.image, !loaded && s0.imageLoading)}
        src={source}
        alt={text}
        title={title ?? undefined}
        decoding="async"
        onLoad={(event) => {
          const element = event.currentTarget
          rememberDecodedMediaImage(
            source,
            element.naturalWidth,
            element.naturalHeight,
          )
          if (!loaded) setLoaded(true)
        }}
        onError={() => setLoaded(true)}
      />
    </span>
  ) : (
    text
  )
}

const MarkdownBlockEmbed = ({
  href,
  text,
  title,
}: {
  readonly href: string
  readonly text: string
  readonly title: string | null | undefined
}) => {
  const resolveEmbed = useContext(MarkdownEmbedResolverContext)
  const resolved = resolveEmbed?.(href, text, title)
  if (resolved !== undefined) return renderResolvedEmbed(resolved, text)
  return (
    <p {...stylex.props(s0.paragraph)}>
      <MarkdownImage href={href} text={text} title={title} />
    </p>
  )
}

interface CompareImageItem {
  readonly href: string
  readonly text: string
  readonly title?: string
}

interface CompareBlockToken {
  readonly type: "outer_compare"
  readonly raw: string
  readonly title?: string
  readonly items: ReadonlyArray<CompareImageItem>
}

const isCompareBlockToken = (token: Token): token is CompareBlockToken =>
  token.type === "outer_compare"

const MarkdownCompareBlock = ({
  token,
}: {
  readonly token: CompareBlockToken
}) => {
  const resolveEmbed = useContext(MarkdownEmbedResolverContext)
  const resolveImage = useContext(MarkdownImageResolverContext)
  const sides: Array<MarkdownCompareSide> = []
  for (let index = 0; index < token.items.length; index += 1) {
    const item = token.items[index]!
    const fallbackBadge = index === 0 ? "Before" : "After"
    const embed = resolveEmbed?.(item.href, item.text, item.title)
    if (isMarkdownMediaEmbed(embed) && embed.kind === "image") {
      if (!isSafeMedia(embed.src)) continue
      const parsedLabel = splitCompareLabel(
        embed.caption ?? item.text,
        fallbackBadge,
      )
      sides.push({
        src: embed.src,
        alt: embed.alt ?? (item.text || parsedLabel.badge),
        badge: embed.badge ?? parsedLabel.badge,
        caption: parsedLabel.caption,
        width: embed.width,
        height: embed.height,
        onOpen: embed.onOpen,
      })
      continue
    }
    const parsedLabel = splitCompareLabel(item.text, fallbackBadge)
    const resolvedImage = resolveImage?.(item.href)
    const imageSrc = resolvedImage ?? item.href
    const allowed =
      resolvedImage !== undefined
        ? isSafeMedia(imageSrc)
        : isSafeImage(imageSrc)
    if (!allowed) continue
    sides.push({
      src: imageSrc,
      alt: item.text || parsedLabel.badge,
      badge: parsedLabel.badge,
      caption: parsedLabel.caption,
    })
  }
  const [before, after] = sides
  if (before === undefined || after === undefined) {
    return (
      <>
        {token.items.map((item, index) => (
          <MarkdownBlockEmbed
            key={index}
            href={item.href}
            text={item.text}
            title={item.title}
          />
        ))}
      </>
    )
  }
  return <CompareEmbed title={token.title} before={before} after={after} />
}

const MarkdownLink = ({
  href,
  title,
  children,
}: {
  readonly href: string
  readonly title: string | null | undefined
  readonly children: ReactNode
}) => {
  const resolved = useContext(MarkdownAppLinkResolverContext)?.(href, children)
  const resolveFilePath = useContext(MarkdownFilePathContext)
  if (resolved !== undefined) return resolved
  const filePath = filePathOfHref(href)
  if (resolveFilePath !== undefined && filePath !== undefined)
    return resolveFilePath(filePath, children)
  return isSafeLink(href) ? (
    <a
      {...stylex.props(s0.link)}
      href={href}
      title={title ?? undefined}
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
    </a>
  ) : (
    children
  )
}

const REDACTED_SECRET = "[redacted]"

const RedactedSecret = () => (
  <span
    {...stylex.props(s0.redacted)}
    role="img"
    aria-label="Hidden secret"
    title="This secret is hidden"
  >
    <span {...stylex.props(s0.redactedMark)}>
      <Icon name="lock" size={12} tone="inherit" />
    </span>
    <span {...stylex.props(s0.redactedLabel)} aria-hidden="true">
      Secret
    </span>
  </span>
)

const withRedactions = (text: string): ReactNode =>
  text.includes(REDACTED_SECRET)
    ? text.split(REDACTED_SECRET).map((part, index) => (
        <Fragment key={index}>
          {index === 0 ? null : <RedactedSecret />}
          {part}
        </Fragment>
      ))
    : text

const withFilePaths = (
  text: string,
  resolveFilePath: MarkdownFilePathResolver,
): ReactNode => {
  const pieces: Array<ReactNode> = []
  let reached = 0
  for (const match of text.matchAll(FILE_PATH_IN_TEXT)) {
    const written = match[0].replace(TRAILING_PUNCTUATION, "")
    pieces.push(
      <Fragment key={match.index}>
        {withRedactions(text.slice(reached, match.index))}
        {resolveFilePath(filePathOf(written), written)}
      </Fragment>,
    )
    reached = match.index + written.length
  }
  return reached === 0 ? (
    withRedactions(text)
  ) : (
    <>
      {pieces}
      {withRedactions(text.slice(reached))}
    </>
  )
}

const MarkdownText = ({ text }: { readonly text: string }) => {
  const resolveFilePath = useContext(MarkdownFilePathContext)
  return resolveFilePath === undefined
    ? withRedactions(text)
    : withFilePaths(text, resolveFilePath)
}

const MarkdownLinkTextContext = createContext(false)

const COPY_CODE_LABEL = "Copy code"

const MarkdownCodespan = ({ text }: { readonly text: string }) => {
  const resolveFilePath = useContext(MarkdownFilePathContext)
  const insideLink = useContext(MarkdownLinkTextContext)
  const code = <code {...stylex.props(s0.codespanText)}>{text}</code>
  return (
    <span {...stylex.props(s0.codespan, !insideLink && s0.copyableCodespan)}>
      {resolveFilePath !== undefined && FILE_PATH_WHOLE.test(text)
        ? resolveFilePath(filePathOf(text), code)
        : code}
      {insideLink ? null : (
        <CopyCodeButton
          text={text}
          label={COPY_CODE_LABEL}
          xstyle={s0.codespanCopy}
        />
      )}
    </span>
  )
}

const CODE_HIGHLIGHTS_KEPT = 256
const bubbleTokenColor = (color: string) =>
  `oklch(from ${color} calc(var(--outer-bubble-code-token-floor, 0.84) + l * var(--outer-bubble-code-token-span, 0.16)) min(c, var(--outer-bubble-code-token-chroma, 0.12)) h)`
const codeHighlights = new Map<string, DocumentHighlight>()

const lineTokensOf = (
  highlight: DocumentHighlight | undefined,
  index: number,
  line: string,
) => {
  const tokens = highlight?.[index]
  if (tokens === undefined || tokens.length === 0) return undefined
  let written = ""
  for (const token of tokens) written += token.content
  return written === line ? tokens : undefined
}

const MarkdownCodeBlock = ({
  text,
  language,
}: {
  readonly text: string
  readonly language: string | undefined
}) => {
  const inOutgoingBubble = useInOutgoingBubble()
  const name = language?.trim().split(/\s+/u)[0]?.toLowerCase() ?? ""
  const key = `${name}\n${text}`
  const [latest, setLatest] = useState<DocumentHighlight>()
  const highlight = codeHighlights.get(key) ?? latest
  const load = useCallback(
    (element: HTMLPreElement | null) => {
      if (element === null || name === "" || codeHighlights.has(key))
        return undefined
      const fiber = Effect.runFork(
        highlightDocument(text, name).pipe(
          Effect.match({
            onSuccess: (tokens) => {
              if (tokens === undefined) return
              if (codeHighlights.size >= CODE_HIGHLIGHTS_KEPT)
                codeHighlights.clear()
              codeHighlights.set(key, tokens)
              setLatest(tokens)
            },
            onFailure: () => undefined,
          }),
        ),
      )
      return () => {
        Effect.runFork(Fiber.interrupt(fiber))
      }
    },
    [key, name, text],
  )
  const lines = text.split("\n")
  return (
    <div {...stylex.props(s0.codeBlockFrame, stylex.defaultMarker())}>
      <pre
        ref={load}
        {...stylex.props(
          s0.codeBlock,
          inOutgoingBubble && s0.outgoingCodeBlock,
        )}
        data-language={name === "" ? undefined : name}
      >
        <code>
          {lines.map((line, index) => {
            const tokens = lineTokensOf(highlight, index, line)
            return (
              <Fragment key={index}>
                {tokens === undefined
                  ? line
                  : tokens.map((token) => (
                      <span
                        key={token.offset}
                        {...stylex.props(
                          s0.codeToken(
                            token.color === undefined
                              ? "inherit"
                              : inOutgoingBubble
                                ? bubbleTokenColor(token.color)
                                : token.color,
                          ),
                          token.italic && s0.codeTokenItalic,
                          token.bold && s0.codeTokenBold,
                        )}
                      >
                        {token.content}
                      </span>
                    ))}
                {index === lines.length - 1 ? null : "\n"}
              </Fragment>
            )
          })}
        </code>
      </pre>
      <CopyCodeButton
        text={text}
        label={COPY_CODE_LABEL}
        xstyle={s0.codeBlockCopy}
      />
    </div>
  )
}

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

// marked's `Token` union includes a generic catch-all for extension tokens
// whose `type` is any string. Narrowing on the built-in type names first lets
// every renderer below switch on a closed discriminated union.
const isMarkedToken = (token: Token): token is MarkedToken =>
  MARKED_TOKEN_TYPES.has(token.type)

const alignment = (
  align: "left" | "center" | "right" | null,
): stylex.StyleXStyles | false =>
  align === "center"
    ? s0.alignCenter
    : align === "right"
      ? s0.alignRight
      : align === "left"
        ? s0.alignLeft
        : false

const headingStyle = (depth: number) =>
  depth <= 1 ? s0.heading1 : depth === 2 ? s0.heading2 : s0.heading3

const renderInline = (tokens: ReadonlyArray<Token>): ReactNode =>
  tokens.map((token, index) => (
    <Fragment key={index}>{renderInlineToken(token)}</Fragment>
  ))

const renderInlineToken = (token: Token): ReactNode => {
  if (!isMarkedToken(token)) return token.raw
  switch (token.type) {
    case "text":
      return token.tokens === undefined ? (
        <MarkdownText text={token.text} />
      ) : (
        renderInline(token.tokens)
      )
    case "escape":
      return token.text
    case "strong":
      return (
        <strong {...stylex.props(s0.strong)}>
          {renderInline(token.tokens)}
        </strong>
      )
    case "em":
      return (
        <em {...stylex.props(s0.emphasis)}>{renderInline(token.tokens)}</em>
      )
    case "del":
      return (
        <del {...stylex.props(s0.deleted)}>{renderInline(token.tokens)}</del>
      )
    case "codespan":
      return <MarkdownCodespan text={token.text} />
    case "br":
      return <br />
    case "link":
      return (
        <MarkdownLink href={token.href} title={token.title}>
          <MarkdownLinkTextContext value>
            {renderInline(token.tokens)}
          </MarkdownLinkTextContext>
        </MarkdownLink>
      )
    case "image":
      return (
        <MarkdownImage
          href={token.href}
          text={token.text}
          title={token.title}
        />
      )
    case "html":
      // Raw HTML never reaches the DOM as markup; it stays visible as text.
      return token.raw
    case "checkbox":
      return null
    default:
      return token.raw
  }
}

const renderBlocks = (tokens: ReadonlyArray<Token>): ReactNode =>
  tokens.map((token, index) => (
    <Fragment key={index}>{renderBlockToken(token)}</Fragment>
  ))

const inlineTokensOf = (token: Token): ReadonlyArray<Token> =>
  isMarkedToken(token) &&
  (token.type === "text" || token.type === "paragraph") &&
  token.tokens !== undefined
    ? token.tokens
    : []

const renderListItem = (item: Tokens.ListItem): ReactNode => {
  const inlineOnly = item.tokens.every(
    (token) => token.type === "text" || token.type === "paragraph",
  )
  const content = inlineOnly ? (
    renderInline(item.tokens.flatMap(inlineTokensOf))
  ) : (
    <div {...stylex.props(s0.itemBlocks)}>{renderBlocks(item.tokens)}</div>
  )
  return item.task ? (
    <li {...stylex.props(s0.listItem, s0.taskItem)}>
      <input
        {...stylex.props(s0.checkbox)}
        type="checkbox"
        checked={item.checked === true}
        disabled
        readOnly
        aria-label={item.checked === true ? "Completed" : "Not completed"}
      />
      <span>{content}</span>
    </li>
  ) : (
    <li {...stylex.props(s0.listItem)}>{content}</li>
  )
}

const standaloneImageToken = (
  tokens: ReadonlyArray<Token> | undefined,
): Tokens.Image | undefined => {
  if (tokens === undefined) return undefined
  let found: Tokens.Image | undefined
  for (const child of tokens) {
    if (child.type === "text" && child.raw.trim().length === 0) continue
    if (isMarkedToken(child) && child.type === "image" && found === undefined) {
      found = child
      continue
    }
    return undefined
  }
  return found
}

const renderBlockToken = (token: Token): ReactNode => {
  if (isCompareBlockToken(token)) {
    return <MarkdownCompareBlock token={token} />
  }
  if (!isMarkedToken(token)) return token.raw
  switch (token.type) {
    case "space":
    case "def":
      return null
    case "paragraph": {
      const onlyImage = standaloneImageToken(token.tokens)
      if (onlyImage !== undefined) {
        return (
          <MarkdownBlockEmbed
            href={onlyImage.href}
            text={onlyImage.text}
            title={onlyImage.title}
          />
        )
      }
      return <p {...stylex.props(s0.paragraph)}>{renderInline(token.tokens)}</p>
    }
    case "text":
      return (
        <p {...stylex.props(s0.paragraph)}>
          {token.tokens === undefined ? (
            <MarkdownText text={token.text} />
          ) : (
            renderInline(token.tokens)
          )}
        </p>
      )
    case "heading": {
      const Tag = token.depth <= 1 ? "h1" : token.depth === 2 ? "h2" : "h3"
      return (
        <Tag {...stylex.props(s0.heading, headingStyle(token.depth))}>
          {renderInline(token.tokens)}
        </Tag>
      )
    }
    case "code":
      return <MarkdownCodeBlock text={token.text} language={token.lang} />
    case "blockquote":
      return (
        <blockquote {...stylex.props(s0.blockquote)}>
          {renderBlocks(token.tokens)}
        </blockquote>
      )
    case "list": {
      const task = token.items.some((item) => item.task)
      const items = token.items.map((item, index) => (
        <Fragment key={index}>{renderListItem(item)}</Fragment>
      ))
      return token.ordered ? (
        <ol
          {...stylex.props(s0.list, s0.orderedList, task && s0.taskList)}
          start={typeof token.start === "number" ? token.start : undefined}
        >
          {items}
        </ol>
      ) : (
        <ul {...stylex.props(s0.list, s0.unorderedList, task && s0.taskList)}>
          {items}
        </ul>
      )
    }
    case "list_item":
      return renderListItem(token)
    case "hr":
      return <hr {...stylex.props(s0.rule)} />
    case "table":
      return (
        <div {...stylex.props(s0.tableWrap)}>
          <table {...stylex.props(s0.table)}>
            <thead>
              <tr>
                {token.header.map((cell, index) => (
                  <th
                    key={index}
                    {...stylex.props(
                      s0.cell,
                      s0.headerCell,
                      alignment(cell.align),
                    )}
                    scope="col"
                  >
                    {renderInline(cell.tokens)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {token.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td
                      key={cellIndex}
                      {...stylex.props(s0.cell, alignment(cell.align))}
                    >
                      {renderInline(cell.tokens)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case "html":
      // Block HTML is shown as literal text rather than injected as markup.
      return <p {...stylex.props(s0.paragraph)}>{token.raw}</p>
    default:
      return renderInlineToken(token)
  }
}

const plainTextOf = (tokens: ReadonlyArray<Token>): string =>
  tokens.map(plainTextOfToken).join("")

const plainTextOfToken = (token: Token): string => {
  if (isCompareBlockToken(token)) {
    const parts = [
      ...(token.title ? [token.title] : []),
      ...token.items.map((item) => item.text),
    ]
    return ` ${parts.join(" ")} `
  }
  if (!isMarkedToken(token)) return token.raw
  switch (token.type) {
    case "text":
      return token.tokens === undefined ? token.text : plainTextOf(token.tokens)
    case "strong":
    case "em":
    case "del":
    case "link":
      return plainTextOf(token.tokens)
    case "paragraph":
    case "heading":
    case "blockquote":
    case "list_item":
      return ` ${plainTextOf(token.tokens)} `
    case "list":
      return token.items.map(plainTextOfToken).join("")
    case "codespan":
    case "code":
    case "escape":
    case "image":
    case "html":
      return token.text
    default:
      return " "
  }
}

const COMPARE_BLOCK_RE =
  /^[ ]{0,3}:{3,}compare(?:\[([^\]]*)\])?[ \t]*\n([\s\S]*?)\n[ ]{0,3}:{3,}[ \t]*(?:\n+|$)/iu
const COMPARE_IMAGE_RE = /!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"([^"\n]*)")?\)/gu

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
      const href = imageMatch[2]?.trim()
      if (!href) continue
      items.push({
        text: imageMatch[1] ?? "",
        href,
        title: imageMatch[3] || undefined,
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

function lexMarkdownCached(source: string): ReadonlyArray<Token> {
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

const collectEmbedHrefs = (
  tokens: ReadonlyArray<Token>,
  out: Set<string>,
): void => {
  for (const token of tokens) {
    if (isCompareBlockToken(token)) {
      for (const item of token.items) out.add(item.href.trim())
      continue
    }
    if (!isMarkedToken(token)) continue
    switch (token.type) {
      case "image":
        out.add(token.href.trim())
        break
      case "paragraph":
      case "blockquote":
      case "heading":
      case "strong":
      case "em":
      case "del":
      case "link":
      case "list_item":
        if (token.tokens !== undefined) collectEmbedHrefs(token.tokens, out)
        break
      case "list":
        for (const item of token.items) collectEmbedHrefs(item.tokens, out)
        break
      default:
        break
    }
  }
}

/**
 * Returns every image/embed href referenced by Markdown media or `:::compare`
 * blocks so callers can omit already-embedded attachments from a separate tray.
 */
export const extractMarkdownEmbedHrefs = (
  source: string,
): ReadonlySet<string> => {
  const hrefs = new Set<string>()
  for (const block of splitMarkdownBlocks(source)) {
    collectEmbedHrefs(lexMarkdownCached(block), hrefs)
  }
  return hrefs
}

/**
 * Reports whether a Markdown message embeds rich media or comparison blocks.
 */
export const hasMarkdownRichEmbeds = (source: string): boolean =>
  extractMarkdownEmbedHrefs(source).size > 0

const escapeHtmlText = (value: string): string =>
  value.includes("&") || value.includes("<") || value.includes(">")
    ? value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
    : value

const escapeHtmlAttribute = (value: string): string =>
  value.includes("&") || value.includes('"') || value.includes("<")
    ? value
        .replaceAll("&", "&amp;")
        .replaceAll('"', "&quot;")
        .replaceAll("<", "&lt;")
    : value

const classAttribute = (className: string | undefined): string =>
  className === undefined || className.length === 0
    ? ""
    : ` class="${escapeHtmlAttribute(className)}"`

const hasFilePathMatch = (text: string): boolean => {
  FILE_PATH_IN_TEXT.lastIndex = 0
  return FILE_PATH_IN_TEXT.test(text)
}

interface StaticHtmlMode {
  readonly hasAppLinkResolver: boolean
  readonly hasFilePathResolver: boolean
}

const isStaticInlineToken = (token: Token, mode: StaticHtmlMode): boolean => {
  if (!isMarkedToken(token)) return true
  switch (token.type) {
    case "text":
      if (token.tokens !== undefined)
        return token.tokens.every((child) => isStaticInlineToken(child, mode))
      if (token.text.includes(REDACTED_SECRET)) return false
      if (mode.hasFilePathResolver && hasFilePathMatch(token.text)) return false
      return true
    case "escape":
    case "br":
    case "html":
    case "checkbox":
      return true
    case "strong":
    case "em":
    case "del":
      return token.tokens.every((child) => isStaticInlineToken(child, mode))
    case "link":
      if (mode.hasAppLinkResolver) return false
      if (mode.hasFilePathResolver && filePathOfHref(token.href) !== undefined)
        return false
      return token.tokens.every((child) => isStaticInlineToken(child, mode))
    case "codespan":
    case "image":
      return false
    default:
      return true
  }
}

const isStaticBlockToken = (token: Token, mode: StaticHtmlMode): boolean => {
  if (isCompareBlockToken(token)) return false
  if (!isMarkedToken(token)) return true
  switch (token.type) {
    case "space":
    case "def":
    case "hr":
    case "html":
      return true
    case "paragraph":
      if (standaloneImageToken(token.tokens) !== undefined) return false
      return token.tokens.every((child) => isStaticInlineToken(child, mode))
    case "text":
      return isStaticInlineToken(token, mode)
    case "heading":
      return token.tokens.every((child) => isStaticInlineToken(child, mode))
    case "blockquote":
      return token.tokens.every((child) => isStaticBlockToken(child, mode))
    case "list":
      return token.items.every((item) =>
        item.tokens.every((child) => isStaticBlockToken(child, mode)),
      )
    case "list_item":
      return token.tokens.every((child) => isStaticBlockToken(child, mode))
    case "table":
      return (
        token.header.every((cell) =>
          cell.tokens.every((child) => isStaticInlineToken(child, mode)),
        ) &&
        token.rows.every((row) =>
          row.every((cell) =>
            cell.tokens.every((child) => isStaticInlineToken(child, mode)),
          ),
        )
      )
    case "code":
      return false
    default:
      return isStaticInlineToken(token, mode)
  }
}

const serializeInlineTokens = (tokens: ReadonlyArray<Token>): string => {
  let html = ""
  for (const token of tokens) html += serializeInlineToken(token)
  return html
}

const serializeInlineToken = (token: Token): string => {
  if (!isMarkedToken(token)) return escapeHtmlText(token.raw)
  switch (token.type) {
    case "text":
      return token.tokens === undefined
        ? escapeHtmlText(token.text)
        : serializeInlineTokens(token.tokens)
    case "escape":
      return escapeHtmlText(token.text)
    case "strong":
      return `<strong${classAttribute(stylex.props(s0.strong).className)}>${serializeInlineTokens(token.tokens)}</strong>`
    case "em":
      return `<em${classAttribute(stylex.props(s0.emphasis).className)}>${serializeInlineTokens(token.tokens)}</em>`
    case "del":
      return `<del${classAttribute(stylex.props(s0.deleted).className)}>${serializeInlineTokens(token.tokens)}</del>`
    case "br":
      return "<br />"
    case "link": {
      const inner = serializeInlineTokens(token.tokens)
      if (!isSafeLink(token.href)) return inner
      const titleAttr =
        token.title === null || token.title === undefined
          ? ""
          : ` title="${escapeHtmlAttribute(token.title)}"`
      return `<a${classAttribute(stylex.props(s0.link).className)} href="${escapeHtmlAttribute(token.href)}"${titleAttr} target="_blank" rel="noopener noreferrer">${inner}</a>`
    }
    case "html":
      return escapeHtmlText(token.raw)
    case "checkbox":
      return ""
    default:
      return escapeHtmlText(token.raw)
  }
}

const serializeListItem = (item: Tokens.ListItem): string => {
  const inlineOnly = item.tokens.every(
    (token) => token.type === "text" || token.type === "paragraph",
  )
  const content = inlineOnly
    ? serializeInlineTokens(item.tokens.flatMap(inlineTokensOf))
    : `<div${classAttribute(stylex.props(s0.itemBlocks).className)}>${serializeBlockTokens(item.tokens)}</div>`
  if (item.task) {
    const checked = item.checked === true
    const checkedAttr = checked ? " checked" : ""
    const ariaLabel = checked ? "Completed" : "Not completed"
    return `<li${classAttribute(stylex.props(s0.listItem, s0.taskItem).className)}><input${classAttribute(stylex.props(s0.checkbox).className)} type="checkbox"${checkedAttr} disabled readonly aria-label="${ariaLabel}" /><span>${content}</span></li>`
  }
  return `<li${classAttribute(stylex.props(s0.listItem).className)}>${content}</li>`
}

const serializeBlockTokens = (tokens: ReadonlyArray<Token>): string => {
  let html = ""
  for (const token of tokens) html += serializeBlockToken(token)
  return html
}

const serializeBlockToken = (token: Token): string => {
  if (!isMarkedToken(token)) return escapeHtmlText(token.raw)
  switch (token.type) {
    case "space":
    case "def":
      return ""
    case "paragraph":
      return `<p${classAttribute(stylex.props(s0.paragraph).className)}>${serializeInlineTokens(token.tokens)}</p>`
    case "text":
      return `<p${classAttribute(stylex.props(s0.paragraph).className)}>${
        token.tokens === undefined
          ? escapeHtmlText(token.text)
          : serializeInlineTokens(token.tokens)
      }</p>`
    case "heading": {
      const tag = token.depth <= 1 ? "h1" : token.depth === 2 ? "h2" : "h3"
      return `<${tag}${classAttribute(stylex.props(s0.heading, headingStyle(token.depth)).className)}>${serializeInlineTokens(token.tokens)}</${tag}>`
    }
    case "blockquote":
      return `<blockquote${classAttribute(stylex.props(s0.blockquote).className)}>${serializeBlockTokens(token.tokens)}</blockquote>`
    case "list": {
      const task = token.items.some((item) => item.task)
      let itemsHtml = ""
      for (const item of token.items) itemsHtml += serializeListItem(item)
      if (token.ordered) {
        const startAttr = Number.isInteger(token.start)
          ? ` start="${token.start}"`
          : ""
        return `<ol${classAttribute(stylex.props(s0.list, s0.orderedList, task && s0.taskList).className)}${startAttr}>${itemsHtml}</ol>`
      }
      return `<ul${classAttribute(stylex.props(s0.list, s0.unorderedList, task && s0.taskList).className)}>${itemsHtml}</ul>`
    }
    case "list_item":
      return serializeListItem(token)
    case "hr":
      return `<hr${classAttribute(stylex.props(s0.rule).className)} />`
    case "table": {
      let headerHtml = ""
      for (const cell of token.header) {
        headerHtml += `<th${classAttribute(stylex.props(s0.cell, s0.headerCell, alignment(cell.align)).className)} scope="col">${serializeInlineTokens(cell.tokens)}</th>`
      }
      let bodyHtml = ""
      for (const row of token.rows) {
        let cellsHtml = ""
        for (const cell of row) {
          cellsHtml += `<td${classAttribute(stylex.props(s0.cell, alignment(cell.align)).className)}>${serializeInlineTokens(cell.tokens)}</td>`
        }
        bodyHtml += `<tr>${cellsHtml}</tr>`
      }
      return `<div${classAttribute(stylex.props(s0.tableWrap).className)}><table${classAttribute(stylex.props(s0.table).className)}><thead><tr>${headerHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`
    }
    case "html":
      return `<p${classAttribute(stylex.props(s0.paragraph).className)}>${escapeHtmlText(token.raw)}</p>`
    default:
      return serializeInlineToken(token)
  }
}

const MAX_STATIC_HTML_CACHE_CHARS = 500_000
const STATIC_HTML_ENTRY_OVERHEAD = 160
const staticBlockHtmlCache = new Map<string, string | null>()
let staticBlockHtmlCachedChars = 0

const staticBlockHtmlOf = (
  source: string,
  tokens: ReadonlyArray<Token>,
  mode: StaticHtmlMode,
): string | null => {
  const modeKey = `${mode.hasAppLinkResolver ? 1 : 0}${mode.hasFilePathResolver ? 1 : 0}`
  const cacheKey = `${modeKey}\u0000${source}`
  const cached = staticBlockHtmlCache.get(cacheKey)
  if (cached !== undefined) {
    staticBlockHtmlCache.delete(cacheKey)
    staticBlockHtmlCache.set(cacheKey, cached)
    return cached
  }
  const html = tokens.every((token) => isStaticBlockToken(token, mode))
    ? serializeBlockTokens(tokens)
    : null
  const cost =
    cacheKey.length + (html?.length ?? 0) + STATIC_HTML_ENTRY_OVERHEAD
  if (cost <= MAX_STATIC_HTML_CACHE_CHARS / 4) {
    staticBlockHtmlCache.set(cacheKey, html)
    staticBlockHtmlCachedChars += cost
    for (const [oldestKey, oldestValue] of staticBlockHtmlCache) {
      if (staticBlockHtmlCachedChars <= MAX_STATIC_HTML_CACHE_CHARS) break
      staticBlockHtmlCache.delete(oldestKey)
      staticBlockHtmlCachedChars -=
        oldestKey.length +
        (oldestValue?.length ?? 0) +
        STATIC_HTML_ENTRY_OVERHEAD
    }
  }
  return html
}

const MarkdownBlock = memo(function MarkdownBlock({
  source,
}: {
  readonly source: string
}) {
  const hasAppLinkResolver =
    useContext(MarkdownAppLinkResolverContext) !== undefined
  const hasFilePathResolver = useContext(MarkdownFilePathContext) !== undefined
  const tokens = lexMarkdownCached(source)
  const staticHtml = staticBlockHtmlOf(source, tokens, {
    hasAppLinkResolver,
    hasFilePathResolver,
  })
  if (staticHtml !== null) {
    return (
      <div
        {...stylex.props(s0.staticBlock)}
        dangerouslySetInnerHTML={{ __html: staticHtml }}
      />
    )
  }
  return <>{renderBlocks(tokens)}</>
})

export const markdownPlainText = (source: string): string =>
  plainTextOf(lexMarkdownCached(source)).replace(/\s+/gu, " ").trim()

export function Markdown({
  source,
  label,
  pending = false,
  variant = "message",
  resolveAppLink,
  resolveImage,
  resolveEmbed,
}: {
  readonly source: string
  readonly label?: string
  /** The copy has not been accepted yet: it renders in grey. */
  readonly pending?: boolean
  readonly variant?: "message" | "document"
  readonly resolveAppLink?: MarkdownAppLinkResolver
  readonly resolveImage?: MarkdownImageResolver
  readonly resolveEmbed?: MarkdownEmbedResolver
}) {
  const blocks = splitMarkdownBlocks(source)
  return (
    <MarkdownEmbedResolverContext value={resolveEmbed}>
      <MarkdownImageResolverContext value={resolveImage}>
        <MarkdownAppLinkResolverContext value={resolveAppLink}>
          <div
            {...stylex.props(
              s0.root,
              variant === "document" && s0.document,
              pending && s0.pending,
            )}
            aria-label={label}
          >
            {blocks.map((block, index) => (
              <MarkdownBlock key={index} source={block} />
            ))}
          </div>
        </MarkdownAppLinkResolverContext>
      </MarkdownImageResolverContext>
    </MarkdownEmbedResolverContext>
  )
}
