export const ARTIFACTS_DIRECTORY = ".outer/artifacts" as const

export const ARTIFACT_MEDIA_TYPE =
  "application/vnd.outer.artifact+html" as const

export const ARTIFACT_DOCUMENT_MAX_BYTES = 16 * 1024 * 1024

export const ARTIFACT_DOCUMENT_HEAD =
  '<!doctype html><html lang="en" data-theme="auto">' as const

export const ARTIFACT_DOCUMENT_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ")

export type ArtifactTheme = "light" | "dark"

export const isArtifactMediaType = (mediaType: string | undefined) =>
  mediaType === ARTIFACT_MEDIA_TYPE

export const ARTIFACT_HOST_COLORS = [
  "background",
  "surface",
  "text",
  "muted",
  "faint",
  "border",
  "positive",
  "attention",
  "critical",
] as const

export type ArtifactHostColor = (typeof ARTIFACT_HOST_COLORS)[number]

export type ArtifactHostColors = Partial<Record<ArtifactHostColor, string>>

const CSS_COLOR = /^[#\w\s(),.%-]{1,200}$/u

const hostColorStyle = (colors: ArtifactHostColors) => {
  const declarations = ARTIFACT_HOST_COLORS.flatMap((name) => {
    const value = colors[name]?.trim()
    return value !== undefined && value.length > 0 && CSS_COLOR.test(value)
      ? [`--host-${name}:${value}`]
      : []
  })
  return declarations.length === 0
    ? ""
    : `<style>:root{${declarations.join(";")}}</style>`
}

export const artifactDocumentInTheme = (
  document: string,
  theme: ArtifactTheme,
  colors: ArtifactHostColors = {},
) =>
  document.startsWith(`${ARTIFACT_DOCUMENT_HEAD}<head>`)
    ? `${ARTIFACT_DOCUMENT_HEAD.replace('data-theme="auto"', `data-theme="${theme}"`)}<head>${hostColorStyle(colors)}${document.slice(ARTIFACT_DOCUMENT_HEAD.length + "<head>".length)}`
    : document

const FILE_NAME_UNSAFE = '/\\:*?"<>|'

export const artifactFileName = (title: string) => {
  const cleaned = Array.from(title, (character) =>
    character.charCodeAt(0) < 32 || FILE_NAME_UNSAFE.includes(character)
      ? " "
      : character,
  )
    .join("")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 120)
    .trim()
  return `${cleaned.length === 0 ? "Artifact" : cleaned}.html`
}

export const artifactOf = (path: string) => {
  const [folderName, outer, artifacts, slug] = path
    .split("/")
    .filter((part) => part !== "" && part !== ".")
  return folderName === undefined ||
    slug === undefined ||
    `${outer}/${artifacts}` !== ARTIFACTS_DIRECTORY
    ? undefined
    : { folderName, slug }
}
