import http from "node:http"
import net from "node:net"
import tls from "node:tls"
import zlib from "node:zlib"
import type { SecureRouteAuthority } from "#environment-driver/extensions"
import {
  driverError,
  type DiscordControl,
  type GoogleControl,
  type LinqControlSchema,
  type McpEventsControl,
  type SlackControl,
  type TelegramControl,
} from "#environment-driver/contracts"
import { makeSiteMcp, siteMcpMethod } from "#environment-driver/mcp-site"
import { makeSiteMcpEvents } from "#environment-driver/mcp-events-site"
import { makeSiteOAuth } from "#environment-driver/site-oauth"
import {
  answerExe,
  isExeSite,
  recordedExeAuthorization,
} from "#environment-driver/exe-site"
import {
  githubMcpMethod,
  isGithubSite,
  makeGithubApps,
  makeGithubSite,
  recordedGithubAuthorization,
  seedGithubRepository,
} from "#environment-driver/github-site"
import { isGoogleSite, makeGoogleSite } from "#environment-driver/google-site"
import {
  isLinqSite,
  makeLinqSite,
  recordedLinqAuthorization,
  recordedLinqPath,
} from "#environment-driver/linq-site"
import { isSlackSite, makeSlackSite } from "#environment-driver/slack-site"
import {
  isDiscordSite,
  makeDiscordSite,
} from "#environment-driver/discord-site"
import {
  isTelegramSite,
  makeTelegramSite,
} from "#environment-driver/telegram-site"
import {
  textFrame,
  websocketAccept,
} from "#environment-driver/websocket-frames"
import { Effect, FileSystem, Path } from "effect"

const ROUTE_HOSTNAME = "localhost"
const SITE_BODY = "site-reached"
const SITE_CARD_PATH = "/card"
const SITE_CARD_IMAGE_PATH = "/card.png"
const SITE_CARD_GZIP_PATH = "/card-gzip"
const SITE_CARD_AVIF_PATH = "/card.avif"
const SITE_ICON_PAGE_PATH = "/no-image"
const SITE_TOUCH_ICON_PATH = "/apple-touch-icon.png"
const SITE_ICON_PATH = "/icon.png"
const SITE_ICON = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAeElEQVR42u2XwQ3AIAwDGaczsb+6RjsBCONYcQSW+HL3SpzWKuXtz7fyUqASGRZOSUTBtySi4ZCECr4koYZPJZAPRqEkGPCOCCyABhKIhsMS1gJsrsAVqC9wxhxIH8UllpF8HacXEotKZlFKLWq5xWFicZpZHKfq/OZZO0XXl5jJAAAAAElFTkSuQmCC",
  "base64",
)
const SITE_CARD_REFUSAL =
  '<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8" /><title>Attention Required!</title></head>\n<body><p>Sorry, you have been blocked.</p></body>\n</html>\n'
const SITE_CARD_IMAGE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAPAAAAB+CAIAAACVjQttAAACjklEQVR42u3SBVIQAABE0T2O3d3d3d0da3cLIogIIoKIYgc2diB2tyfSc+z8mXeCP18t/BeIIRIgauiW/gPEUCv/AWKotX8DMdTGv4AYautfQAy1808ghtr7BxBDHfwDiKGO/g7EUCd/B2Kos78BMdTFX4EY6uqvQAx18xcghrr7MxBDPfwZiKGe/gTEUC9/BGKotz8CMdTHH4AYDI2sofv6PRBD/fwOiKH+fgfE0AC/BWJooN8AMTTIb4AYGuzXQAwN8Ssghob6FRBDw9wMxNBwNwMxNMIvgRga6SYghka5CYih0X4BxNAYPwdiaKyfAzE0zs+AGBrvp0AMTfBTIMb/oZ8AMTTRT4AYmuTHQAxN9iMghqb4ERBDU/0QiKFpfgDE0HQ/AGJohu8DMTTTjUAMzXIjEEOzfQ+IoTm+B8TQXN8FYmie7wAxNN93gBha4NtADC30LSCGFvkWEEOLfROIoSW+AcRgaGQNvdQNQAwtcwMQQ8t9HYihFb4GxNBKXwNiaJWvAjG02leAGFrjK0AMrfVlIIbsy0AMrfMlIIbW+yIQQxt8EYihjb4AxNAmnwdiaLPPAzG0xeeAGNrqeiCGtrkeiKHtPgvEYGhkDb3DZ4AY2uk6IIZ2uQ6Iod0+DcTQHtcCMbTXtUAM7fMpIIb2uwaIoQOuAWLooKuBGCpwNRBDhT4JxNAhVwExVOQqIIYO+wQQQ8WuBGKoxJVADB3xcSCGSl0BxNBRVwAx/g9dDsRQmcuBGDrmY0AMlbsMiKEKlwExdNxHgRiqdCkQQydcCsRQlY8AMXTSJUAMVbsEiKEaFwMxdMrFQAzV+jAQQ6ddBMRQnYuAGDrjQ0AMnXUhEEP1LgRi6JwLgBj/AIEuUOLzZHXoAAAAAElFTkSuQmCC",
  "base64",
)
const SITE_CARD_AVIF = Buffer.from(
  "AAAAHGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZgAAANZtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAA5waXRtAAAAAAABAAAAImlsb2MAAAAAREAAAQABAAAAAAD6AAEAAAAAAAAAFwAAACNpaW5mAAAAAAABAAAAFWluZmUCAAAAAAEAAGF2MDEAAAAAVmlwcnAAAAA4aXBjbwAAAAxhdjFDgQANAAAAABRpc3BlAAAAAAAAAAEAAAABAAAAEHBpeGkAAAAAAwgICAAAABZpcG1hAAAAAAAAAAEAAQOBAgMAAAAfbWRhdBIACgY6J7+QggIaCgAAAAAAAAAAAAAAAA==",
  "base64",
)

function siteCardPage(hostname: string) {
  return `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8" /><title>${hostname}</title><meta property="og:title" content="${hostname} card" /><meta property="og:image" content="${SITE_CARD_IMAGE_PATH}" /></head>\n<body><p>${SITE_BODY}</p></body>\n</html>\n`
}

function siteIconPage(hostname: string) {
  return `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8" /><title>${hostname} without an image</title><link rel="icon" href="${SITE_ICON_PATH}" /><link rel="apple-touch-icon" href="${SITE_TOUCH_ICON_PATH}" /></head>\n<body><p>${SITE_BODY}</p></body>\n</html>\n`
}

function siteGzipCardPage(hostname: string) {
  return `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8" /><title>${hostname}</title><meta property="og:title" content="${hostname} > gzip card" /><meta property="og:image" content="${SITE_CARD_AVIF_PATH}" /></head>\n<body><p>${SITE_BODY}</p></body>\n</html>\n`
}
const SITE_SOCKET_TEXT = "site-socket-reached"

type IssuedAuthority = ReturnType<SecureRouteAuthority>

type SiteRequest = {
  readonly hostname: string
  readonly method: string
  readonly path: string
  readonly authorization: string | null
  readonly headers: Readonly<Record<string, string>>
  readonly mcpMethod: string | null
  readonly tool?: string | null
  readonly grantType?: string | null
  readonly client?: string | null
}

function recordedHeaders(headers: http.IncomingHttpHeaders) {
  return Object.fromEntries(
    Object.entries(headers).flatMap(([name, value]) =>
      value === undefined || name === "authorization"
        ? []
        : [[name, Array.isArray(value) ? value.join(", ") : value]],
    ),
  )
}

function listenOn(
  secureContext: tls.SecureContext,
  address: string,
  port: number,
  accept: (secure: tls.TLSSocket) => void,
  named: ReadonlyMap<string, tls.SecureContext> = new Map(),
) {
  return Effect.acquireRelease(
    Effect.callback<net.Server, ReturnType<typeof driverError>>((resume) => {
      const listening = net.createServer((socket) => {
        const secure = new tls.TLSSocket(socket, {
          isServer: true,
          secureContext,
          SNICallback: (servername, chosen) =>
            chosen(null, named.get(servername) ?? secureContext),
        })
        secure.on("error", () => secure.destroy())
        accept(secure)
      })
      listening.once("error", () =>
        resume(
          Effect.fail(
            driverError(
              "operation_failed",
              `The secure listener could not listen on ${address}.`,
            ),
          ),
        ),
      )
      listening.listen(port, address, () => resume(Effect.succeed(listening)))
    }),
    (listening) => Effect.sync(() => listening.close()),
  )
}

function listeningPort(listening: net.Server) {
  const address = listening.address()
  return address === null || typeof address === "string"
    ? driverError("operation_failed", "The secure listener has no port.")
    : Effect.succeed(address.port)
}

export function issueSecureRouteAuthority(input: {
  readonly authority: SecureRouteAuthority | undefined
  readonly certificateAuthorityFile: string
}) {
  return Effect.gen(function* () {
    if (input.authority === undefined)
      return yield* driverError(
        "unavailable",
        "This product gives the driver no authority to serve a secure route.",
      )
    const issued = input.authority()
    const fs = yield* FileSystem.FileSystem
    yield* fs
      .writeFileString(
        input.certificateAuthorityFile,
        issued.certificateAuthorityPem,
        { mode: 0o644 },
      )
      .pipe(
        Effect.mapError(() =>
          driverError(
            "operation_failed",
            "The secure route's certificate authority could not be written.",
          ),
        ),
      )
    return issued
  })
}

export function serveSecureRoute(input: {
  readonly issued: IssuedAuthority
  readonly gatewayPort: number
}) {
  return Effect.gen(function* () {
    const secureContext = input.issued.secureContextFor(ROUTE_HOSTNAME)
    const accept = (secure: tls.TLSSocket) => {
      const upstream = net.connect(input.gatewayPort, "127.0.0.1")
      const end = () => {
        secure.destroy()
        upstream.destroy()
      }
      upstream.on("error", end)
      secure.on("close", end)
      upstream.on("close", end)
      secure.pipe(upstream).pipe(secure)
    }
    const port = yield* listenOn(secureContext, "127.0.0.1", 0, accept).pipe(
      Effect.flatMap(listeningPort),
    )
    yield* listenOn(secureContext, "::1", port, accept)
    return { origin: `https://${ROUTE_HOSTNAME}:${port}` }
  })
}

export function serveSites(input: {
  readonly issued: IssuedAuthority
  readonly hostnames: ReadonlyArray<string>
  readonly folder: string
}) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const requests: Array<SiteRequest> = []
    const githubApps = makeGithubApps()
    const loopback = new Map([
      [ROUTE_HOSTNAME, input.issued.secureContextFor(ROUTE_HOSTNAME)],
    ])
    const linq = input.hostnames.some(isLinqSite) ? makeLinqSite() : undefined
    const slack = input.hostnames.some(isSlackSite)
      ? makeSlackSite()
      : undefined
    const discord = input.hostnames.some(isDiscordSite)
      ? makeDiscordSite()
      : undefined
    const telegram = input.hostnames.some(isTelegramSite)
      ? makeTelegramSite()
      : undefined
    const google = input.hostnames.some(isGoogleSite)
      ? makeGoogleSite()
      : undefined
    const mcpEvents = new Map<string, ReturnType<typeof makeSiteMcpEvents>>()
    const oauths = new Map<string, ReturnType<typeof makeSiteOAuth>>()
    const sites = yield* Effect.forEach(input.hostnames, (hostname, index) =>
      Effect.gen(function* () {
        const github = isGithubSite(hostname)
        const exe = isExeSite(hostname)
        const linqSite = isLinqSite(hostname) ? linq : undefined
        const slackSite = isSlackSite(hostname) ? slack : undefined
        const discordSite = isDiscordSite(hostname) ? discord : undefined
        const telegramSite = isTelegramSite(hostname) ? telegram : undefined
        const googleSite = isGoogleSite(hostname) ? google : undefined
        const recordedPath = (url: string | undefined) =>
          googleSite !== undefined
            ? googleSite.recordedPath(url)
            : slackSite !== undefined
              ? slackSite.recordedPath(url)
              : telegramSite !== undefined
                ? telegramSite.recordedPath(url)
                : linqSite === undefined
                  ? (url ?? "")
                  : recordedLinqPath(url ?? "")
        const folder = path.join(input.folder, hostname)
        if (hostname === "github.com") yield* seedGithubRepository(folder)
        const standIn = makeGithubSite({ hostname, folder, apps: githubApps })
        const mcp = makeSiteMcp()
        const events = makeSiteMcpEvents()
        const oauth = makeSiteOAuth()
        if (
          !github &&
          !exe &&
          linqSite === undefined &&
          slackSite === undefined &&
          discordSite === undefined &&
          telegramSite === undefined &&
          googleSite === undefined
        ) {
          mcpEvents.set(hostname, events)
          oauths.set(hostname, oauth)
        }
        const recordedAuthorization = (authorization: string | undefined) =>
          github
            ? recordedGithubAuthorization(authorization, githubApps)
            : exe
              ? recordedExeAuthorization(authorization)
              : linqSite !== undefined
                ? recordedLinqAuthorization(authorization)
                : slackSite !== undefined
                  ? slackSite.recordedAuthorization(authorization)
                  : discordSite !== undefined
                    ? discordSite.recordedAuthorization(authorization)
                    : googleSite !== undefined
                      ? googleSite.recordedAuthorization(authorization)
                      : (authorization ?? null)
        const server = http.createServer((request, response) => {
          const chunks: Array<Buffer> = []
          request.on("data", (chunk: Buffer) => chunks.push(chunk))
          request.once("end", () => {
            const raw = Buffer.concat(chunks)
            const body = raw.toString("utf8")
            const path = new URL(request.url ?? "/", "https://site").pathname
            const served = { hostname, request, response, path, body }
            const authorization = recordedAuthorization(
              request.headers.authorization,
            )
            requests.push({
              hostname,
              method: request.method ?? "",
              path: recordedPath(request.url),
              authorization,
              headers: recordedHeaders(request.headers),
              ...(googleSite !== undefined
                ? googleSite.recorded(served)
                : slackSite !== undefined
                  ? slackSite.recordedMcp(path, body)
                  : {
                      mcpMethod: github
                        ? githubMcpMethod(path, body)
                        : siteMcpMethod(path, body),
                    }),
            })
            if (googleSite !== undefined) {
              googleSite.answer(served)
              return
            }
            if (github) {
              standIn.answer({ request, response, body: raw })
              return
            }
            if (exe) {
              answerExe({ request, response, body })
              return
            }
            if (linqSite !== undefined) {
              linqSite.answer({ request, response, body: raw })
              return
            }
            if (slackSite !== undefined) {
              slackSite.answer({ hostname, request, response, body: raw })
              return
            }
            if (discordSite !== undefined) {
              discordSite.answer({ request, response, body: raw })
              return
            }
            if (telegramSite !== undefined) {
              telegramSite.answer({ request, response, body: raw })
              return
            }
            if (oauths.has(hostname) && oauth.answers(path)) {
              oauth.answer({ request, response, path, body })
              return
            }
            if (
              oauths.has(hostname) &&
              oauth.refuses({ request, response, path })
            )
              return
            if (mcpEvents.has(hostname) && events.answers(request, path)) {
              events.answer({ request, response, body })
              return
            }
            if (mcp.answers(path)) {
              mcp.answer({ request, response, path, body })
              return
            }
            if (
              (path === SITE_CARD_PATH ||
                path === SITE_CARD_IMAGE_PATH ||
                path === SITE_CARD_GZIP_PATH ||
                path === SITE_CARD_AVIF_PATH ||
                path === SITE_ICON_PAGE_PATH ||
                path === SITE_TOUCH_ICON_PATH ||
                path === SITE_ICON_PATH) &&
              (request.headers["user-agent"] ?? "").trim() === ""
            ) {
              response.writeHead(403, {
                "content-type": "text/html; charset=utf-8",
              })
              response.end(SITE_CARD_REFUSAL)
              return
            }
            if (path === SITE_CARD_PATH) {
              response.writeHead(200, {
                "content-type": "text/html; charset=utf-8",
              })
              response.end(siteCardPage(hostname))
              return
            }
            if (path === SITE_ICON_PAGE_PATH) {
              response.writeHead(200, {
                "content-type": "text/html; charset=utf-8",
              })
              response.end(siteIconPage(hostname))
              return
            }
            if (path === SITE_TOUCH_ICON_PATH || path === SITE_ICON_PATH) {
              response.writeHead(200, { "content-type": "image/png" })
              response.end(SITE_ICON)
              return
            }
            if (path === SITE_CARD_IMAGE_PATH) {
              response.writeHead(200, { "content-type": "image/png" })
              response.end(SITE_CARD_IMAGE)
              return
            }
            if (path === SITE_CARD_GZIP_PATH) {
              response.writeHead(200, {
                "content-type": "text/html; charset=utf-8",
                "content-encoding": "gzip",
              })
              response.end(
                zlib.gzipSync(Buffer.from(siteGzipCardPage(hostname))),
              )
              return
            }
            if (path === SITE_CARD_AVIF_PATH) {
              response.writeHead(200, { "content-type": "image/avif" })
              response.end(SITE_CARD_AVIF)
              return
            }
            response.writeHead(200, { "content-type": "text/plain" })
            response.end(SITE_BODY)
          })
        })
        server.on("upgrade", (request, socket, head: Buffer) => {
          requests.push({
            hostname,
            method: request.method ?? "",
            path: recordedPath(request.url),
            authorization: recordedAuthorization(request.headers.authorization),
            headers: recordedHeaders(request.headers),
            mcpMethod: null,
          })
          if (linqSite !== undefined) {
            linqSite.upgrade({ request, socket, head })
            return
          }
          if (slackSite !== undefined) {
            slackSite.upgrade({ request, socket, head })
            return
          }
          if (discordSite !== undefined) {
            discordSite.upgrade({ request, socket, head })
            return
          }
          if (googleSite !== undefined || telegramSite !== undefined) {
            socket.end("HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n")
            return
          }
          const key = request.headers["sec-websocket-key"]
          if (
            key === undefined ||
            request.headers.upgrade?.toLowerCase() !== "websocket"
          ) {
            socket.end("HTTP/1.1 400 Bad Request\r\nconnection: close\r\n\r\n")
            return
          }
          socket.on("error", () => socket.destroy())
          socket.write(
            `HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${websocketAccept(key)}\r\n\r\n`,
          )
          socket.write(textFrame(SITE_SOCKET_TEXT))
        })
        const port = yield* listenOn(
          input.issued.secureContextFor(hostname),
          "127.0.0.1",
          0,
          (secure) => server.emit("connection", secure),
          loopback,
        ).pipe(Effect.flatMap(listeningPort))
        return {
          hostname,
          address: `100::${index + 1}`,
          port,
          folder,
          origin: `https://${ROUTE_HOSTNAME}:${port}`,
        }
      }),
    )
    const linqOrigin = sites.find((site) => isLinqSite(site.hostname))?.origin
    const slackOrigin =
      sites.find((site) => site.hostname === "slack.com")?.origin ??
      sites.find((site) => isSlackSite(site.hostname))?.origin
    const discordOrigin =
      sites.find((site) => site.hostname === "discord.com")?.origin ??
      sites.find((site) => isDiscordSite(site.hostname))?.origin
    return {
      sites,
      requests: (hostname: string | undefined) =>
        requests.filter(
          (request) => hostname === undefined || request.hostname === hostname,
        ),
      mcpEvents: (control: McpEventsControl) => {
        const hostname = control.hostname ?? [...mcpEvents.keys()][0]
        const site =
          hostname === undefined ? undefined : mcpEvents.get(hostname)
        const signIn = hostname === undefined ? undefined : oauths.get(hostname)
        return site === undefined
          ? undefined
          : {
              hostname,
              ...site.control(control),
              oauth: signIn?.control(control.oauth),
            }
      },
      google:
        google === undefined
          ? undefined
          : (control: GoogleControl) => google.control(control),
      linq:
        linq === undefined || linqOrigin === undefined
          ? undefined
          : (control: typeof LinqControlSchema.Type) =>
              linq.control(control, linqOrigin),
      slack:
        slack === undefined || slackOrigin === undefined
          ? undefined
          : (control: SlackControl) => slack.control(control, slackOrigin),
      discord:
        discord === undefined || discordOrigin === undefined
          ? undefined
          : (control: DiscordControl) =>
              discord.control(control, discordOrigin),
      telegram:
        telegram === undefined
          ? undefined
          : (control: TelegramControl) => telegram.control(control),
    }
  })
}
