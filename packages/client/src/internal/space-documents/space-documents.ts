import type {
  SpaceThreadDocument,
  SpaceThreadDocumentPerson,
  SpaceThreadDocuments,
} from "#internal/space-thread-contract"

export const SPACE_MAIN_DOCUMENT = "index.md"

const PERSON_LINK_SCHEME = "outer-person:"
const SPACE_DOCUMENT_SCHEME = "space:"
const ICON_LINE = /^icon:[ \t]*(\S+)[ \t]*$/u
const TITLE_LINE = /^#[ \t]+(.+?)[ \t]*#*[ \t]*$/u
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})/u

type ParsedSpaceDocument = {
  readonly icon?: string
  readonly title: string
  readonly body: string
}

const stemOf = (path: string) => path.replace(/\.md$/u, "")

const fileTitle = (path: string) => {
  const name = stemOf(path).split("/").at(-1) ?? path
  const spaced = name.replace(/[-_]+/gu, " ").trim()
  return spaced.length === 0
    ? path
    : `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`
}

export const parseSpaceDocument = (
  document: Pick<SpaceThreadDocument, "path" | "content">,
): ParsedSpaceDocument => {
  const lines = document.content.replace(/^﻿/u, "").split(/\r?\n/u)
  let index = 0
  const skipBlank = () => {
    while (index < lines.length && (lines[index] ?? "").trim() === "") index++
  }
  skipBlank()
  const icon = ICON_LINE.exec(lines[index] ?? "")?.[1]
  if (icon !== undefined) {
    index++
    skipBlank()
  }
  const title = TITLE_LINE.exec(lines[index] ?? "")?.[1]
  if (title !== undefined) index++
  return {
    ...(icon === undefined ? {} : { icon }),
    title: title ?? fileTitle(document.path),
    body: lines.slice(index).join("\n").trim(),
  }
}

export const spaceDocumentTitle = (
  documents: SpaceThreadDocuments,
  path: string,
) => {
  const found = documents.documents.find((document) => document.path === path)
  return found === undefined ? fileTitle(path) : parseSpaceDocument(found).title
}

export const spaceDocumentParents = (path: string) => {
  const parts = stemOf(path).split("/")
  return parts
    .slice(0, -1)
    .map((_, index) => `${parts.slice(0, index + 1).join("/")}.md`)
}

export const spaceDocumentChildren = (
  documents: SpaceThreadDocuments,
  path: string,
) => {
  const prefix = path === SPACE_MAIN_DOCUMENT ? "" : `${stemOf(path)}/`
  return documents.documents
    .map((document) => document.path)
    .filter(
      (candidate) =>
        candidate !== path &&
        candidate !== SPACE_MAIN_DOCUMENT &&
        candidate.startsWith(prefix) &&
        !candidate.slice(prefix.length).includes("/"),
    )
    .sort((left, right) =>
      spaceDocumentTitle(documents, left).localeCompare(
        spaceDocumentTitle(documents, right),
      ),
    )
}

const normalizedPath = (base: string, relative: string) => {
  const parts = base.split("/").slice(0, -1)
  for (const part of relative.split("/")) {
    if (part === "" || part === ".") continue
    if (part === "..") parts.pop()
    else parts.push(part)
  }
  return parts.join("/")
}

type SpaceDocumentTarget =
  | { readonly kind: "document"; readonly path: string }
  | {
      readonly kind: "space-document"
      readonly space: string
      readonly path: string
    }
  | { readonly kind: "person"; readonly personId: string }

export const spaceDocumentTarget = (
  from: string,
  href: string,
): SpaceDocumentTarget | undefined => {
  const target = href.trim()
  if (target.startsWith(PERSON_LINK_SCHEME))
    return {
      kind: "person",
      personId: decodeURIComponent(target.slice(PERSON_LINK_SCHEME.length)),
    }
  if (target.startsWith(SPACE_DOCUMENT_SCHEME)) {
    const [space = "", ...rest] = target
      .slice(SPACE_DOCUMENT_SCHEME.length)
      .split("/")
    const path = rest.join("/") || SPACE_MAIN_DOCUMENT
    return space.length === 0
      ? undefined
      : { kind: "space-document", space, path }
  }
  if (/^[a-z][a-z0-9+.-]*:/iu.test(target) || !target.endsWith(".md"))
    return undefined
  return { kind: "document", path: normalizedPath(from, target) }
}

const decodedPath = (path: string) => {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

export const spaceDocumentImage = (
  documents: SpaceThreadDocuments,
  from: string,
  href: string,
) => {
  const target = decodedPath(href.trim().split(/[?#]/u, 1)[0] ?? "")
  if (target.length === 0 || /^[a-z][a-z0-9+.-]*:/iu.test(target))
    return undefined
  const directory = documents.directory ?? ""
  const path =
    directory.length > 0 && target.startsWith(directory)
      ? target.slice(directory.length)
      : target.startsWith("/")
        ? normalizedPath("", target)
        : normalizedPath(from, target)
  return documents.images[path]
}

const escapePattern = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")

const mentionLink = (people: ReadonlyArray<SpaceThreadDocumentPerson>) => {
  const named = people
    .flatMap((person) =>
      person.name === null ? [] : [{ id: person.id, name: person.name }],
    )
    .sort((left, right) => right.name.length - left.name.length)
  if (named.length === 0) return (text: string) => text
  const pattern = new RegExp(
    `(^|[^\\w@\\]])@(${named.map((person) => escapePattern(person.name)).join("|")})(?![\\w])`,
    "giu",
  )
  return (text: string) =>
    text.replace(pattern, (whole, lead: string, name: string) => {
      const person = named.find(
        (candidate) => candidate.name.toLowerCase() === name.toLowerCase(),
      )
      return person === undefined
        ? whole
        : `${lead}[@${person.name}](${PERSON_LINK_SCHEME}${encodeURIComponent(person.id)})`
    })
}

export const mentionMarkdown = (
  body: string,
  people: ReadonlyArray<SpaceThreadDocumentPerson>,
) => {
  const link = mentionLink(people)
  let fence: string | undefined
  return body
    .split("\n")
    .map((line) => {
      const marker = FENCE_LINE.exec(line)?.[1]
      if (fence !== undefined) {
        if (marker !== undefined && marker[0] === fence) fence = undefined
        return line
      }
      if (marker !== undefined) {
        fence = marker[0]
        return line
      }
      return line
        .split(/(`+[^`]*`+)/u)
        .map((part) => (part.startsWith("`") ? part : link(part)))
        .join("")
    })
    .join("\n")
}

export const mentionsViewer = (documents: SpaceThreadDocuments) => {
  const viewer = documents.people.find((person) => person.isViewer)
  if (viewer?.name === null || viewer?.name === undefined) return false
  const encoded = `${PERSON_LINK_SCHEME}${encodeURIComponent(viewer.id)}`
  return documents.documents.some((document) =>
    mentionMarkdown(document.content, documents.people).includes(encoded),
  )
}
