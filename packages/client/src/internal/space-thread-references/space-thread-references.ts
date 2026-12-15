import { taskLabel } from "@outer/gate/contracts/task"
import type { Types } from "effect"
import type {
  SpaceThreadCitation,
  SpaceThreadDelegation,
  SpaceThreadSpaceLink,
  SpaceThreadTaskLink,
} from "#internal/space-thread-contract"

const SPACE_THREAD_CITATION_PATTERN = /\[cite:([^\]#\s]+)(?:#([^\]\s]+))?\]/g

const TASK_LINK_SCHEME = "outer-task:"

const SPACE_THREAD_ATTEMPT_PATTERN =
  /(?<![\w:/(-])attempt:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\w-])/gu

const SPACE_THREAD_SPACE_LINK_PATTERN = /\[space:([^\]\s]+)\](?!\()/g

const SPACE_LINK_SCHEME = "outer-space:"

const SPACE_THREAD_FOLDER_LINK_PATTERN =
  /\[folder:([^\]/\s]+)(?:\/([^\]\r\n]+))?\](?!\()/g

const FOLDER_LINK_SCHEME = "outer-folder:"
const INLINE_FOLDER_LINK_SCHEME = "folder:"

const SPACE_THREAD_PLACE_LINK_PATTERN = /\[place:([^\]\s]+)\](?!\()/g

const PLACE_LINK_SCHEME = "outer-place:"

export interface SpaceThreadReferenceNames {
  readonly folders: ReadonlyMap<string, string>
  readonly places: ReadonlyMap<string, string>
}

const folderName = (
  handle: string,
  names: SpaceThreadReferenceNames | undefined,
) => {
  const exact = names?.folders.get(handle)
  if (exact !== undefined) return exact
  if (names !== undefined) {
    const lowered = handle.toLowerCase()
    for (const [key, value] of names.folders) {
      if (key.toLowerCase() === lowered || value.toLowerCase() === lowered)
        return value
    }
  }
  return `@${handle}`
}

const normalizeFolderLinkPath = (
  raw: string | undefined,
): { readonly path: string; readonly directory: boolean } | undefined => {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  const directory = trimmed.endsWith("/")
  const parts = trimmed.split("/").filter((part) => part.length > 0)
  if (parts.length === 0) return undefined
  if (parts.some((part) => part === "." || part === "..")) return undefined
  return { path: parts.join("/"), directory }
}

const encodeLinkComponent = (value: string): string =>
  encodeURIComponent(value).replace(/[()]/g, (character) =>
    character === "(" ? "%28" : "%29",
  )

const folderPathBaseName = (path: string): string => {
  const slash = path.lastIndexOf("/")
  return slash < 0 ? path : path.slice(slash + 1)
}

const environmentName = (
  placeId: string,
  names: SpaceThreadReferenceNames | undefined,
) => names?.places.get(placeId) ?? placeId

interface BodySegment {
  readonly code: boolean
  readonly text: string
}

const FENCE_OPENER_PATTERN = /^ {0,3}(`{3,}|~{3,})/
const FENCE_CLOSER_PATTERN = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?\n?$/
const BACKTICK_RUN_PATTERN = /`+/g

const inlineSegments = (text: string): ReadonlyArray<BodySegment> => {
  const segments: Array<BodySegment> = []
  let proseStart = 0
  let cursor = 0
  while (cursor < text.length) {
    BACKTICK_RUN_PATTERN.lastIndex = cursor
    const opener = BACKTICK_RUN_PATTERN.exec(text)
    if (opener === null) break
    const openerEnd = opener.index + opener[0].length
    const closer = new RegExp(`(?<!\`)\`{${opener[0].length}}(?!\`)`, "g")
    closer.lastIndex = openerEnd
    const closing = closer.exec(text)
    if (closing === null) {
      cursor = openerEnd
      continue
    }
    const spanEnd = closing.index + closing[0].length
    if (opener.index > proseStart)
      segments.push({ code: false, text: text.slice(proseStart, opener.index) })
    segments.push({ code: true, text: text.slice(opener.index, spanEnd) })
    proseStart = spanEnd
    cursor = spanEnd
  }
  if (proseStart < text.length)
    segments.push({ code: false, text: text.slice(proseStart) })
  return segments
}

const INDENTED_CODE_PATTERN = /^(?: {4}| {0,3}\t)/
const BLANK_LINE_PATTERN = /^[ \t]*\r?\n?$/
const LIST_ITEM_PATTERN = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|\r?\n?$)/

const bodySegments = (body: string): ReadonlyArray<BodySegment> => {
  const segments: Array<BodySegment> = []
  let prose = ""
  let fence: { readonly marker: string; readonly length: number } | null = null
  let indentedCode = false
  let afterBlank = true
  let inList = false
  const flush = () => {
    segments.push(...inlineSegments(prose))
    prose = ""
  }
  for (const line of body.split(/(?<=\n)/)) {
    if (fence !== null) {
      segments.push({ code: true, text: line })
      const closer = FENCE_CLOSER_PATTERN.exec(line)?.[1]
      if (
        closer !== undefined &&
        closer[0] === fence.marker &&
        closer.length >= fence.length
      ) {
        fence = null
        afterBlank = true
      }
      continue
    }
    const blank = BLANK_LINE_PATTERN.test(line)
    const indented = INDENTED_CODE_PATTERN.test(line)
    if (indentedCode && (blank || indented)) {
      segments.push({ code: true, text: line })
      continue
    }
    indentedCode = false
    if (blank) {
      prose += line
      afterBlank = true
      continue
    }
    if (indented && afterBlank && !inList) {
      flush()
      segments.push({ code: true, text: line })
      indentedCode = true
      continue
    }
    const opener = FENCE_OPENER_PATTERN.exec(line)?.[1]
    if (opener !== undefined) {
      flush()
      segments.push({ code: true, text: line })
      fence = { marker: opener[0] ?? "`", length: opener.length }
      continue
    }
    if (LIST_ITEM_PATTERN.test(line)) inList = true
    else if (!indented && afterBlank) inList = false
    afterBlank = false
    prose += line
  }
  flush()
  return segments
}

const proseOf = (body: string): ReadonlyArray<string> =>
  bodySegments(body).flatMap((segment) => (segment.code ? [] : [segment.text]))

export const citedTaskIds = (body: string): ReadonlyArray<string> => [
  ...new Set(
    proseOf(body).flatMap((text) =>
      [...text.matchAll(SPACE_THREAD_CITATION_PATTERN)].map(
        (match) => match[1] ?? "",
      ),
    ),
  ),
]

export const citedAttemptIds = (body: string): ReadonlyArray<string> => [
  ...new Set(
    proseOf(body).flatMap((text) =>
      [...text.matchAll(SPACE_THREAD_ATTEMPT_PATTERN)].map((match) => match[0]),
    ),
  ),
]

const attemptCitation = (
  citations: ReadonlyArray<SpaceThreadCitation> | undefined,
  attemptId: string,
) => citations?.find((entry) => entry.attemptIds?.includes(attemptId))

export const citationPlainText = (
  body: string,
  taskTitles: ReadonlyMap<string, string>,
  names?: SpaceThreadReferenceNames,
  spaceLinks?: ReadonlyArray<SpaceThreadSpaceLink>,
): string =>
  bodySegments(body)
    .map((segment) =>
      segment.code
        ? segment.text
        : segment.text
            .replace(
              SPACE_THREAD_CITATION_PATTERN,
              (_match: string, taskId: string) =>
                taskTitles.get(taskId) ?? "a task",
            )
            .replace(
              SPACE_THREAD_ATTEMPT_PATTERN,
              (attemptId: string) => taskTitles.get(attemptId) ?? attemptId,
            )
            .replace(
              SPACE_THREAD_FOLDER_LINK_PATTERN,
              (_match: string, handle: string, rawPath: string | undefined) => {
                const name = folderName(handle, names)
                const parsed = normalizeFolderLinkPath(rawPath)
                return parsed === undefined ? name : `${name}/${parsed.path}`
              },
            )
            .replace(
              SPACE_THREAD_PLACE_LINK_PATTERN,
              (_match: string, placeId: string) =>
                environmentName(placeId, names),
            )
            .replace(
              SPACE_THREAD_SPACE_LINK_PATTERN,
              (_match: string, spaceId: string) =>
                spaceLinks?.find((link) => link.spaceId === spaceId)?.name ??
                "Space",
            ),
    )
    .join("")

export const citedSpaceIds = (body: string): ReadonlyArray<string> => [
  ...new Set(
    proseOf(body).flatMap((text) =>
      [...text.matchAll(SPACE_THREAD_SPACE_LINK_PATTERN)].map(
        (match) => match[1] ?? "",
      ),
    ),
  ),
]

const escapeLinkText = (text: string): string =>
  text.replace(/[\\[\]]/g, (character) => `\\${character}`)

const SPACED_CITATION_PATTERN = new RegExp(
  `([ \\t]*)${SPACE_THREAD_CITATION_PATTERN.source}`,
  "g",
)

const citationLink =
  (citations: ReadonlyArray<SpaceThreadCitation> | undefined) =>
  (_: string, space: string, taskId: string) => {
    const citation = citations?.find((entry) => entry.taskId === taskId)
    return citation === undefined
      ? ""
      : `${space}[${escapeLinkText(taskLabel(citation))}](${TASK_LINK_SCHEME}${encodeURIComponent(taskId)})`
  }

const spaceLinkMarkdown = (
  spaceId: string,
  spaceLinks: ReadonlyArray<SpaceThreadSpaceLink> | undefined,
) => {
  const link = spaceLinks?.find((entry) => entry.spaceId === spaceId)
  return `[${escapeLinkText(link?.name ?? "Space")}](${SPACE_LINK_SCHEME}${encodeURIComponent(spaceId)})`
}

const REFERENCE_PATTERN = new RegExp(
  `${SPACED_CITATION_PATTERN.source}|${SPACE_THREAD_SPACE_LINK_PATTERN.source}`,
  "g",
)

const attemptReferenceMarkdown = (
  text: string,
  citations: ReadonlyArray<SpaceThreadCitation> | undefined,
) =>
  text.replace(SPACE_THREAD_ATTEMPT_PATTERN, (attemptId: string) => {
    const citation = attemptCitation(citations, attemptId)
    return citation === undefined
      ? attemptId
      : `[${escapeLinkText(taskLabel(citation))}](${TASK_LINK_SCHEME}${encodeURIComponent(citation.taskId)})`
  })

const namedReferenceMarkdown = (
  text: string,
  names: SpaceThreadReferenceNames | undefined,
) =>
  text
    .replace(
      SPACE_THREAD_FOLDER_LINK_PATTERN,
      (match: string, handle: string, rawPath: string | undefined) => {
        if (rawPath === undefined) {
          return `[${escapeLinkText(folderName(handle, names))}](${FOLDER_LINK_SCHEME}${encodeLinkComponent(handle)})`
        }
        const parsed = normalizeFolderLinkPath(rawPath)
        if (parsed === undefined) return match
        const label = folderPathBaseName(parsed.path)
        const encodedPath = encodeLinkComponent(
          parsed.directory ? `${parsed.path}/` : parsed.path,
        )
        return `[${escapeLinkText(label)}](${FOLDER_LINK_SCHEME}${encodeLinkComponent(handle)}/${encodedPath})`
      },
    )
    .replace(
      SPACE_THREAD_PLACE_LINK_PATTERN,
      (_match: string, placeId: string) =>
        `[${escapeLinkText(environmentName(placeId, names))}](${PLACE_LINK_SCHEME}${encodeLinkComponent(placeId)})`,
    )

type CitedFolderReference = {
  readonly kind: "folder"
  readonly key: string
  readonly name: string
  readonly path?: string
  readonly directory?: boolean
  readonly customLabel?: boolean
}

export const citedReference = (
  href: string,
  names: SpaceThreadReferenceNames | undefined,
):
  | CitedFolderReference
  | {
      readonly kind: "place"
      readonly key: string
      readonly name: string
    }
  | undefined => {
  const folderScheme = href.startsWith(FOLDER_LINK_SCHEME)
    ? FOLDER_LINK_SCHEME
    : href.startsWith(INLINE_FOLDER_LINK_SCHEME)
      ? INLINE_FOLDER_LINK_SCHEME
      : undefined
  if (folderScheme !== undefined) {
    try {
      const rest = href.slice(folderScheme.length)
      const slash = rest.indexOf("/")
      const rawKey = slash < 0 ? rest : rest.slice(0, slash)
      const key = decodeURIComponent(rawKey).trim()
      if (key.length === 0) return undefined
      const rawPath =
        slash < 0 ? undefined : decodeURIComponent(rest.slice(slash + 1))
      const parsed =
        rawPath === undefined || rawPath.trim() === ""
          ? undefined
          : normalizeFolderLinkPath(rawPath)
      if (
        rawPath !== undefined &&
        rawPath.trim() !== "" &&
        parsed === undefined
      )
        return undefined
      const reference: Types.Mutable<CitedFolderReference> = {
        kind: "folder",
        key,
        name: folderName(key, names),
      }
      if (parsed !== undefined) {
        reference.path = parsed.path
        if (parsed.directory) reference.directory = true
      }
      if (folderScheme === INLINE_FOLDER_LINK_SCHEME) {
        reference.customLabel = true
      }
      return reference
    } catch {
      return undefined
    }
  }
  if (!href.startsWith(PLACE_LINK_SCHEME)) return undefined
  try {
    const key = decodeURIComponent(href.slice(PLACE_LINK_SCHEME.length))
    return { kind: "place", key, name: environmentName(key, names) }
  } catch {
    return undefined
  }
}

export const citationMarkdown = (
  body: string,
  citations: ReadonlyArray<SpaceThreadCitation> | undefined,
  spaceLinks?: ReadonlyArray<SpaceThreadSpaceLink>,
  names?: SpaceThreadReferenceNames,
): string =>
  bodySegments(body)
    .map((segment) =>
      segment.code
        ? segment.text
        : attemptReferenceMarkdown(
            namedReferenceMarkdown(segment.text, names),
            citations,
          ).replace(
            REFERENCE_PATTERN,
            (
              match: string,
              space: string | undefined,
              taskId: string | undefined,
              _anchor: string | undefined,
              spaceId: string | undefined,
            ) =>
              spaceId !== undefined
                ? spaceLinkMarkdown(spaceId, spaceLinks)
                : citationLink(citations)(match, space ?? "", taskId ?? ""),
          ),
    )
    .join("")

export const citedSpaceLink = (
  href: string,
  spaceLinks: ReadonlyArray<SpaceThreadSpaceLink> | undefined,
): SpaceThreadSpaceLink | undefined => {
  if (!href.startsWith(SPACE_LINK_SCHEME)) return undefined
  try {
    const spaceId = decodeURIComponent(href.slice(SPACE_LINK_SCHEME.length))
    return spaceLinks?.find((entry) => entry.spaceId === spaceId) ?? { spaceId }
  } catch {
    return undefined
  }
}

export const citedTaskLink = (
  href: string,
  citations: ReadonlyArray<SpaceThreadCitation> | undefined,
): SpaceThreadCitation | undefined => {
  if (!href.startsWith(TASK_LINK_SCHEME)) return undefined
  const encoded = href.slice(TASK_LINK_SCHEME.length)
  try {
    const taskId = decodeURIComponent(encoded)
    return citations?.find((entry) => entry.taskId === taskId)
  } catch {
    return undefined
  }
}

export const taskLinkPath = (link: SpaceThreadTaskLink): string =>
  `/spaces/${encodeURIComponent(link.space)}/tasks/${encodeURIComponent(link.taskId)}`

const delegationVerbs = {
  create_task: "Started a Task in",
  add_task: "Added task in",
  steer_task: "Steered task in",
  answer_ask: "Answered a question in",
  cancel_task: "Canceled task in",
  interrupt_task: "Interrupted task in",
} as const satisfies Record<SpaceThreadDelegation["command"], string>

export const delegationAction = (delegation: SpaceThreadDelegation): string =>
  `${delegationVerbs[delegation.command]} ${delegation.spaceName}`
