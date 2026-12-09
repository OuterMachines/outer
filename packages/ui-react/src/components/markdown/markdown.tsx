import { styles as s0 } from "#components/markdown/markdown.stylex"
import * as stylex from "@stylexjs/stylex"
import { CopyCodeButton } from "#components/copyable-code/copyable-code"
import { Icon } from "#components/icon/icon"
import { splitMarkdownBlocks } from "#internal/markdown-blocks"
import { lexer, type MarkedToken, type Token, type Tokens } from "marked"
import {
  createContext,
  Fragment,
  memo,
  type ReactNode,
  useContext,
} from "react"

const SAFE_LINK = /^(?:https?:|mailto:)/iu
const SAFE_IMAGE =
  /^(?:https?:|data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml);)/iu

const isSafeLink = (href: string): boolean => SAFE_LINK.test(href.trim())
const isSafeImage = (href: string): boolean => SAFE_IMAGE.test(href.trim())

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

const MarkdownImage = ({
  href,
  text,
  title,
}: {
  readonly href: string
  readonly text: string
  readonly title: string | null | undefined
}) => {
  const source = useContext(MarkdownImageResolverContext)?.(href) ?? href
  return isSafeImage(source) ? (
    <img
      {...stylex.props(s0.image)}
      src={source}
      alt={text}
      title={title ?? undefined}
      loading="lazy"
    />
  ) : (
    text
  )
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

const MarkdownCodeBlock = ({
  text,
  language,
}: {
  readonly text: string
  readonly language: string | undefined
}) => (
  <div {...stylex.props(s0.codeBlockFrame, stylex.defaultMarker())}>
    <pre
      {...stylex.props(s0.codeBlock)}
      data-language={
        language === undefined || language === "" ? undefined : language
      }
    >
      <code>{text}</code>
    </pre>
    <CopyCodeButton
      text={text}
      label={COPY_CODE_LABEL}
      xstyle={s0.codeBlockCopy}
    />
  </div>
)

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

const renderBlockToken = (token: Token): ReactNode => {
  if (!isMarkedToken(token)) return token.raw
  switch (token.type) {
    case "space":
    case "def":
      return null
    case "paragraph":
      return <p {...stylex.props(s0.paragraph)}>{renderInline(token.tokens)}</p>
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

const MAX_TOKEN_CACHE_ENTRIES = 1024
const markdownTokenCache = new Map<string, ReadonlyArray<Token>>()

function lexMarkdownCached(source: string): ReadonlyArray<Token> {
  const cached = markdownTokenCache.get(source)
  if (cached !== undefined) {
    markdownTokenCache.delete(source)
    markdownTokenCache.set(source, cached)
    return cached
  }
  const tokens = lexer(source, { gfm: true, breaks: false })
  markdownTokenCache.set(source, tokens)
  if (markdownTokenCache.size > MAX_TOKEN_CACHE_ENTRIES) {
    const oldest = markdownTokenCache.keys().next().value
    if (oldest !== undefined) markdownTokenCache.delete(oldest)
  }
  return tokens
}

const MarkdownBlock = memo(function MarkdownBlock({
  source,
}: {
  readonly source: string
}) {
  return <>{renderBlocks(lexMarkdownCached(source))}</>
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
}: {
  readonly source: string
  readonly label?: string
  /** The copy has not been accepted yet: it renders in grey. */
  readonly pending?: boolean
  readonly variant?: "message" | "document"
  readonly resolveAppLink?: MarkdownAppLinkResolver
  readonly resolveImage?: MarkdownImageResolver
}) {
  const blocks = splitMarkdownBlocks(source)
  return (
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
  )
}
