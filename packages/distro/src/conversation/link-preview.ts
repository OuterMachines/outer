import { randomUUID } from "node:crypto"
import {
  EXECUTION_EGRESS_SCHEMA_VERSION,
  ExecutionDestinationPolicySchema,
} from "@outer/gate/contracts/execution-egress"
import type { StoredMessageFile } from "@outer/gate/contracts/task-files"
import { Effect, Option, Predicate, Result, Schema } from "effect"
import { HostHttpFetch } from "#outer/egress/host-http-fetch"
import { MessageFileStore } from "#outer/conversation/message-file-store"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { attemptPlacePermission } from "#outer/runtime/services/permission-authorization"

const LINK_PAGE_MOST_BYTES = 4 * 1024 * 1024
const LINK_IMAGE_MOST_BYTES = 5 * 1024 * 1024
const LINK_ICON_MOST_BYTES = 512 * 1024
const LINK_FETCH_MOST_MS = 8_000
const LINK_PREVIEW_USER_AGENT = "Mozilla/5.0 (compatible; OuterLinkPreview/1.0)"

const PREVIEW_IMAGE_TYPES: ReadonlyMap<string, string> = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/avif", "avif"],
])

const SITE_ICON_TYPES: ReadonlyMap<string, string> = new Map([
  ...PREVIEW_IMAGE_TYPES,
  ["image/x-icon", "ico"],
])

const previewPolicy = Schema.decodeUnknownSync(
  ExecutionDestinationPolicySchema,
)({
  schemaVersion: EXECUTION_EGRESS_SCHEMA_VERSION,
  policyId: "destination-policy:message-link-preview",
  version: 1,
  publicDestinations: "allow",
  allowedSchemes: ["http", "https"],
  allowedPorts: [80, 443],
  controlPlaneHostnames: [],
  mixedAddressSets: "deny",
  redirectLimit: 5,
})

type LinkPreview = {
  readonly title: string | null
  readonly image: StoredMessageFile | null
  readonly icon: StoredMessageFile | null
}

const NO_PREVIEW: LinkPreview = { title: null, image: null, icon: null }

const ENTITIES: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["#39", "'"],
  ["nbsp", " "],
])

function decodeEntities(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/giu, (whole, name) => {
    const lower = String(name).toLowerCase()
    const named = ENTITIES.get(lower)
    if (named !== undefined) return named
    const code = lower.startsWith("#x")
      ? Number.parseInt(lower.slice(2), 16)
      : lower.startsWith("#")
        ? Number.parseInt(lower.slice(1), 10)
        : Number.NaN
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : whole
  })
}

function tagAttributes(tag: string) {
  const attributes = new Map<string, string>()
  for (const match of tag.matchAll(
    /([a-z:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/giu,
  ))
    attributes.set(
      String(match[1]).toLowerCase(),
      decodeEntities(match[2] ?? match[3] ?? match[4] ?? ""),
    )
  return attributes
}

function isSvgIcon(attributes: ReadonlyMap<string, string>, href: string) {
  return (
    attributes.get("type")?.toLowerCase() === "image/svg+xml" ||
    /\.svg(?:[?#]|$)/iu.test(href)
  )
}

function siteIcons(head: string) {
  let touchIcon: string | undefined
  let icon: string | undefined
  for (const tag of head.match(/<link\b(?:[^>"']|"[^"]*"|'[^']*')*>/giu) ??
    []) {
    const attributes = tagAttributes(tag)
    const rel = (attributes.get("rel") ?? "").toLowerCase().split(/\s+/u)
    const href = attributes.get("href")?.trim()
    if (href === undefined || href === "" || isSvgIcon(attributes, href))
      continue
    if (
      rel.includes("apple-touch-icon") ||
      rel.includes("apple-touch-icon-precomposed")
    )
      touchIcon ??= href
    else if (rel.includes("icon")) icon ??= href
  }
  return [
    ...new Set(
      [touchIcon, icon, "/favicon.ico"].filter((href) => href !== undefined),
    ),
  ]
}

function pageMetadata(html: string) {
  const head = html.slice(0, 512 * 1024)
  const meta = new Map<string, string>()
  for (const tag of head.match(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/giu) ??
    []) {
    const attributes = tagAttributes(tag)
    const key = (
      attributes.get("property") ?? attributes.get("name")
    )?.toLowerCase()
    const content = attributes.get("content")?.trim()
    if (key === undefined || content === undefined || content === "") continue
    if (!meta.has(key)) meta.set(key, content)
  }
  const titleTag = head.match(/<title\b[^>]*>([^<]*)<\/title>/iu)?.[1]
  const title =
    meta.get("og:title") ??
    meta.get("twitter:title") ??
    (titleTag === undefined
      ? undefined
      : decodeEntities(titleTag).replace(/\s+/gu, " ").trim())
  return {
    title: title === undefined || title === "" ? null : title.slice(0, 300),
    image:
      meta.get("og:image:secure_url") ??
      meta.get("og:image") ??
      meta.get("og:image:url") ??
      meta.get("twitter:image") ??
      meta.get("twitter:image:src") ??
      null,
    icons: siteIcons(head),
  }
}

function asciiFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  )
}

function isAvifBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false
  if (asciiFourCC(bytes, 4) !== "ftyp") return false
  const major = asciiFourCC(bytes, 8)
  if (major === "avif" || major === "avis") return true
  const rawBoxSize =
    ((bytes[0] ?? 0) << 24) |
    ((bytes[1] ?? 0) << 16) |
    ((bytes[2] ?? 0) << 8) |
    (bytes[3] ?? 0)
  const boxEnd = Math.min(
    bytes.byteLength,
    rawBoxSize > 16 ? rawBoxSize : 64,
    256,
  )
  for (let at = 16; at + 4 <= boxEnd; at += 4) {
    const brand = asciiFourCC(bytes, at)
    if (brand === "avif" || brand === "avis") return true
  }
  return false
}

function imageKind(bytes: Uint8Array): string | undefined {
  const starts = (...prefix: ReadonlyArray<number>) =>
    prefix.every((byte, at) => bytes[at] === byte)
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png"
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg"
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif"
  if (
    starts(0x52, 0x49, 0x46, 0x46) &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
    return "image/webp"
  if (isAvifBytes(bytes)) return "image/avif"
  if (starts(0x00, 0x00, 0x01, 0x00) && bytes.byteLength > 6)
    return "image/x-icon"
  return undefined
}

type WebAccessReading =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly why: string }

function webAccessOf(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly spaceId: string
}): Effect.Effect<WebAccessReading> {
  return Effect.gen(function* () {
    const authority = yield* Effect.serviceOption(TaskPlaceAuthority)
    const rules = yield* Effect.serviceOption(SpaceRulesStore)
    if (Option.isNone(authority) || Option.isNone(rules))
      return {
        allowed: false,
        why: "the Task's place cannot be read on this computer",
      } as const
    const permission = yield* attemptPlacePermission(input).pipe(
      Effect.provideService(TaskPlaceAuthority, authority.value),
      Effect.provideService(SpaceRulesStore, rules.value),
    )
    if (permission.kind !== "resolved")
      return { allowed: false, why: permission.message } as const
    if (!permission.settings.webAccess.enabled)
      return {
        allowed: false,
        why: `web access is off for ${permission.place.placeId}`,
      } as const
    return { allowed: true } as const
  }).pipe(
    Effect.catch((cause) =>
      Effect.succeed({
        allowed: false,
        why: `the Task's place could not be read: ${"message" in cause ? cause.message : String(cause)}`,
      } as const),
    ),
  )
}

export function fetchLinkPreview(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly toolCallId?: string
  readonly spaceId: string
  readonly url: string
  readonly index: number
}) {
  return Effect.gen(function* () {
    const http = yield* Effect.serviceOption(HostHttpFetch)
    const store = yield* Effect.serviceOption(MessageFileStore)
    if (Option.isNone(http) || Option.isNone(store)) {
      yield* Effect.logInfo(
        "A message's link was sent without its page's preview, since link preview services are unavailable on this computer.",
        {
          code: "message_link_preview_skipped",
          taskId: input.taskId,
          why: Option.isNone(http)
            ? "HostHttpFetch is unavailable"
            : "MessageFileStore is unavailable",
        },
      )
      return NO_PREVIEW
    }
    const access = yield* webAccessOf(input)
    if (!access.allowed) {
      yield* Effect.logInfo(
        "A message's link was sent without its page's preview, since the Task's place may not reach the web.",
        {
          code: "message_link_preview_skipped",
          taskId: input.taskId,
          why: access.why,
        },
      )
      return NO_PREVIEW
    }
    const callPart =
      input.toolCallId === undefined ? "" : `${input.toolCallId}:`
    const get = (url: string, accept: string, mostBytes: number, at: string) =>
      http.value.fetch({
        taskId: input.taskId,
        attemptId: input.attemptId,
        cellId: `message-link:${input.taskId}`,
        egressAttemptId: `message-link:${input.attemptId}:${callPart}${input.index}:${at}:${randomUUID()}`,
        url,
        method: "GET",
        headers: {
          accept,
          "accept-encoding": "gzip, deflate, br",
          "accept-language": "en-US,en;q=0.9",
          "user-agent": LINK_PREVIEW_USER_AGENT,
        },
        policy: previewPolicy,
        enforcement: "cooperative",
        allowCompressedResponse: true,
        limits: {
          requestBytes: 64 * 1024,
          responseBytes: mostBytes,
          durationMilliseconds: LINK_FETCH_MOST_MS,
        },
      })
    const withoutPreview = (
      preview: LinkPreview,
      part: "page" | "image",
      url: string,
      reason: string,
    ) =>
      Effect.logInfo(
        "A message's link was sent without its page's preview: the page or its image could not be used.",
        {
          code: "message_link_preview_failed",
          taskId: input.taskId,
          part,
          origin: URL.canParse(url) ? new URL(url).origin : url,
          reason,
        },
      ).pipe(Effect.as(preview))
    const page = yield* get(
      input.url,
      "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
      LINK_PAGE_MOST_BYTES,
      "page",
    )
    const pageType = (page.headers["content-type"] ?? "").toLowerCase()
    if (page.status < 200 || page.status >= 300)
      return yield* withoutPreview(
        NO_PREVIEW,
        "page",
        page.finalUrl,
        `the page answered ${page.status}`,
      )
    if (!pageType.includes("html"))
      return yield* withoutPreview(
        NO_PREVIEW,
        "page",
        page.finalUrl,
        `the page is ${pageType === "" ? "of no stated type" : pageType}, not HTML`,
      )
    const metadata = pageMetadata(new TextDecoder().decode(page.body))
    const titledOnly: LinkPreview = {
      title: metadata.title,
      image: null,
      icon: null,
    }
    const iconAt = (href: string) =>
      Effect.gen(function* () {
        if (!URL.canParse(href, page.finalUrl))
          return "its address cannot be read"
        const iconUrl = new URL(href, page.finalUrl)
        if (iconUrl.protocol !== "http:" && iconUrl.protocol !== "https:")
          return `its address is ${iconUrl.protocol}, not http or https`
        const icon = yield* get(
          iconUrl.href,
          "image/avif,image/webp,image/png,image/x-icon,image/*;q=0.8,*/*;q=0.5",
          LINK_ICON_MOST_BYTES,
          "icon",
        ).pipe(Effect.result)
        if (Result.isFailure(icon)) return icon.failure.message
        if (icon.success.status < 200 || icon.success.status >= 300)
          return `it answered ${icon.success.status}`
        const mediaType = imageKind(icon.success.body)
        const extension =
          mediaType === undefined ? undefined : SITE_ICON_TYPES.get(mediaType)
        if (mediaType === undefined || extension === undefined)
          return "it is not PNG, JPEG, GIF, WebP, AVIF or ICO"
        const stored = yield* store.value.put({
          mediaType,
          bytes: icon.success.body,
        })
        return {
          name: `icon.${extension}`,
          mediaType,
          sizeBytes: stored.sizeBytes,
          sha256: stored.sha256,
        } satisfies StoredMessageFile
      })
    const siteIcon = Effect.gen(function* () {
      const reasons: Array<string> = []
      for (const href of metadata.icons) {
        const read = yield* iconAt(href)
        if (!Predicate.isString(read)) return read
        reasons.push(`${href}: ${read}`)
      }
      yield* Effect.logInfo(
        "A message's link was sent without its site's icon: none of the page's icons could be used.",
        {
          code: "message_link_icon_failed",
          taskId: input.taskId,
          origin: URL.canParse(page.finalUrl)
            ? new URL(page.finalUrl).origin
            : page.finalUrl,
          reasons,
        },
      )
      return null
    })
    if (metadata.image === null)
      return yield* withoutPreview(
        { ...titledOnly, icon: yield* siteIcon },
        "page",
        page.finalUrl,
        "the page names no preview image",
      )
    if (!URL.canParse(metadata.image, page.finalUrl))
      return yield* withoutPreview(
        titledOnly,
        "page",
        page.finalUrl,
        "the page's preview image address cannot be read",
      )
    const imageUrl = new URL(metadata.image, page.finalUrl)
    if (imageUrl.protocol !== "http:" && imageUrl.protocol !== "https:")
      return yield* withoutPreview(
        titledOnly,
        "image",
        imageUrl.href,
        `the image's address is ${imageUrl.protocol}, not http or https`,
      )
    const image = yield* get(
      imageUrl.href,
      "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.8",
      LINK_IMAGE_MOST_BYTES,
      "image",
    ).pipe(Effect.result)
    if (Result.isFailure(image))
      return yield* withoutPreview(
        titledOnly,
        "image",
        imageUrl.href,
        image.failure.message,
      )
    if (image.success.status < 200 || image.success.status >= 300)
      return yield* withoutPreview(
        titledOnly,
        "image",
        imageUrl.href,
        `the image answered ${image.success.status}`,
      )
    const mediaType = imageKind(image.success.body)
    const extension =
      mediaType === undefined ? undefined : PREVIEW_IMAGE_TYPES.get(mediaType)
    if (mediaType === undefined || extension === undefined)
      return yield* withoutPreview(
        titledOnly,
        "image",
        imageUrl.href,
        "the image is not PNG, JPEG, GIF, WebP or AVIF",
      )
    const stored = yield* store.value.put({
      mediaType,
      bytes: image.success.body,
    })
    return {
      title: metadata.title,
      image: {
        name: `preview.${extension}`,
        mediaType,
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
      },
      icon: null,
    }
  }).pipe(
    Effect.catch((cause) =>
      Effect.logInfo(
        "A message's link was sent without its page's preview: the page or its image could not be read.",
        {
          code: "message_link_preview_failed",
          taskId: input.taskId,
          cause: "message" in cause ? cause.message : String(cause),
        },
      ).pipe(Effect.as(NO_PREVIEW)),
    ),
  )
}
