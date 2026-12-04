import type { DesktopShellConnectOuterInput } from "@outer/client/desktop-shell-contract"
import {
  onboardingContractUpdateMessage,
  type OnboardingResult,
} from "@outer/client/onboarding-host"
import { parseDevicePairingLink } from "@outer/gate/contracts/device-pairing"
import { ComputerJoinStartedSchema } from "@outer/gate/contracts/computer-pairing"
import { GatewayLoginResultSchema } from "@outer/gate/contracts/users-auth"
import {
  OuterContractUpdateRequired,
  createOuterGatewayFetch,
} from "@outer/sdk/gate/client"
import { Data, Effect, Option, Schema } from "effect"
import type {
  RemoteOuter,
  SaveRemoteOuterInput,
} from "@main/services/server-core"
import { OUTER_GATEWAY_DEFAULT_PORT } from "@/shared/network-host"
import {
  enteredOuter,
  type OuterAddress,
  outerAddressesInOrder,
} from "@/shared/outer-addresses"

export const SIGN_IN_COOKIE = "outer_web_sign_in"
export const SIGN_IN_COOKIE_PATH = "/__outer/web/client-live/sessions"
export const SIGN_IN_COOKIE_DAYS = 30
const LOCAL_TOKEN_ROUTE = "/__outer/web/local-token/refresh"
const CURRENT_USER_ROUTE = "/gateway/v1/internal/users/me"
const DEFAULT_SPACE_WITHIN_MS = 30_000
const DEFAULT_SPACE_EVERY = "500 millis"
const LOCAL_BOOTSTRAP_SECRET_HEADER = "x-outer-local-bootstrap-secret"
const CERTIFICATE_PIN = /^[a-f0-9]{64}$/u

const LocalOwnerTokenSchema = Schema.Struct({
  token: Schema.String,
  authUserId: Schema.String,
})

const CurrentUserSchema = Schema.Struct({
  user: Schema.NullOr(
    Schema.Struct({
      defaultSpaceSlug: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
})

class OuterConnectionError extends Data.TaggedError("OuterConnectionError")<{
  readonly message: string
  readonly reached: boolean
}> {}

const failure = (message: string) =>
  new OuterConnectionError({ message, reached: true })

const unreached = (message: string) =>
  new OuterConnectionError({ message, reached: false })

const GatewayRefusalSchema = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
})

const okData = <A>(schema: Schema.Decoder<A>) =>
  Schema.Struct({ ok: Schema.Literal(true), data: schema })

const hostOf = (origin: string) =>
  URL.canParse(origin) ? new URL(origin).host : origin

const transportFailure = (origin: string, pinned: boolean, cause: unknown) =>
  !String(cause).includes("ERR_CERT")
    ? unreached(`Could not reach ${hostOf(origin)}.`)
    : pinned
      ? unreached(
          `${hostOf(origin)} showed a certificate other than the one in its link.`,
        )
      : unreached(
          `${hostOf(origin)} showed a certificate this app cannot check. Paste the App link from Connect a device on that computer, which carries its certificate.`,
        )

const joinAddress = (value: string) => {
  const trimmed = value.trim()
  if (parseDevicePairingLink(trimmed) !== undefined) return Option.some(trimmed)
  const typed = /^https?:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`
  if (!URL.canParse(typed)) return Option.none<string>()
  const url = new URL(typed)
  const pin = url.searchParams.get("pin")
  const pinned = pin !== null && CERTIFICATE_PIN.test(pin)
  return url.username ||
    url.password ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.pathname !== "/" ||
    url.hash !== "" ||
    (url.search !== "" && !(pinned && url.searchParams.size === 1))
    ? Option.none<string>()
    : Option.some(
        pinned && url.protocol === "https:"
          ? `${url.origin}/?pin=${pin}`
          : url.origin,
      )
}

interface OuterConnectionDependencies {
  readonly localGatewayUrl: () => Promise<string>
  readonly builtOnTailnetAddress: () => string | undefined
  readonly localBootstrapSecret: () => string | null
  readonly ownAddresses: () => ReadonlyArray<string>
  readonly fetch: typeof fetch
  readonly remoteOuters: () => ReadonlyArray<RemoteOuter>
  readonly withPendingPins: <A, E, R>(
    addresses: ReadonlyArray<OuterAddress>,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
  readonly refreshOuter: (profileId: string) => Effect.Effect<void>
  readonly proxyOptions: () => ReadonlyArray<string>
  readonly withRoute: <A, E, R>(
    route: { readonly origin: string; readonly optionId: string },
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
  readonly setSignInCookie: (input: {
    readonly origin: string
    readonly token: string
    readonly secure: boolean
    readonly path: string
    readonly expirationDate: number
  }) => Promise<void>
  readonly saveOuter: (input: SaveRemoteOuterInput) => string
  readonly openOuter: (origin: string) => void
}

export const makeOuterConnection = (
  dependencies: OuterConnectionDependencies,
) => {
  const gatewayFetch = createOuterGatewayFetch({ fetch: dependencies.fetch })
  const request = <A>(
    origin: string,
    route: string,
    schema: Schema.Decoder<A>,
    body?: unknown,
    headers: Readonly<Record<string, string>> = {},
    pinned = false,
  ) =>
    Effect.tryPromise({
      try: async (signal) => {
        const response = await gatewayFetch(new URL(route, origin), {
          method: body === undefined ? "GET" : "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
          redirect: "error",
          signal,
        })
        const payload = await response.json().catch(() => null)
        if (!response.ok) {
          const refusal =
            Schema.decodeUnknownOption(GatewayRefusalSchema)(payload)
          throw failure(
            refusal._tag === "Some"
              ? refusal.value.message
              : response.status === 401 || response.status === 403
                ? "That username and password did not match."
                : `${hostOf(origin)} refused the request.`,
          )
        }
        return payload
      },
      catch: (cause) =>
        cause instanceof OuterConnectionError
          ? cause
          : cause instanceof OuterContractUpdateRequired
            ? failure(
                onboardingContractUpdateMessage({
                  update: cause.code,
                  computer: hostOf(origin),
                }),
              )
            : transportFailure(origin, pinned, cause),
    }).pipe(
      Effect.timeout("30 seconds"),
      Effect.flatMap(Schema.decodeUnknownEffect(okData(schema))),
      Effect.map((response) => response.data),
      Effect.mapError((error) =>
        error instanceof OuterConnectionError
          ? error
          : error._tag === "TimeoutError"
            ? unreached(`${hostOf(origin)} did not answer.`)
            : failure(`${hostOf(origin)} answered in an unexpected way.`),
      ),
    )

  const localOrigin = Effect.tryPromise({
    try: () => dependencies.localGatewayUrl(),
    catch: () => failure("This computer's Outer is not running."),
  }).pipe(Effect.map((url) => new URL(url).origin))

  const saveSignIn = (origin: string, token: string) =>
    Effect.tryPromise({
      try: () =>
        dependencies.setSignInCookie({
          origin,
          token,
          secure: new URL(origin).protocol === "https:",
          path: SIGN_IN_COOKIE_PATH,
          expirationDate:
            Math.floor(Date.now() / 1000) + SIGN_IN_COOKIE_DAYS * 86_400,
        }),
      catch: () => failure("Could not save the sign-in on this computer."),
    })

  const signInToThisComputer = (local: string) =>
    Effect.gen(function* () {
      const secret = dependencies.localBootstrapSecret()
      if (secret === null)
        return yield* failure("This computer's Outer has no local secret.")
      const owner = yield* Effect.tryPromise({
        try: async (signal) => {
          const response = await gatewayFetch(
            new URL(LOCAL_TOKEN_ROUTE, local),
            {
              method: "POST",
              headers: { [LOCAL_BOOTSTRAP_SECRET_HEADER]: secret },
              redirect: "error",
              signal,
            },
          )
          if (!response.ok) throw failure("This computer's Outer refused.")
          return await response.json()
        },
        catch: () => failure("This computer's Outer did not sign you in."),
      }).pipe(
        Effect.timeout("30 seconds"),
        Effect.flatMap(Schema.decodeUnknownEffect(LocalOwnerTokenSchema)),
        Effect.mapError(() =>
          failure("This computer's Outer did not sign you in."),
        ),
      )
      const created = yield* request(
        local,
        `/gateway/v1/internal/users/${encodeURIComponent(owner.authUserId)}/auth/tokens`,
        Schema.Struct({ token: Schema.String }),
        { name: "Desktop" },
        { authorization: `Bearer ${owner.token}` },
      )
      yield* saveSignIn(local, created.token)
      return created.token
    })

  const defaultSpaceKnown = (local: string, token: string) =>
    request(local, CURRENT_USER_ROUTE, CurrentUserSchema, undefined, {
      authorization: `Bearer ${token}`,
    }).pipe(
      Effect.map((answer) => (answer.user?.defaultSpaceSlug ?? null) !== null),
      Effect.orElseSucceed(() => false),
    )

  const untilDefaultSpaceArrives = (local: string, token: string) =>
    Effect.gen(function* () {
      const deadline = Date.now() + DEFAULT_SPACE_WITHIN_MS
      while (Date.now() < deadline) {
        if (yield* defaultSpaceKnown(local, token)) return
        yield* Effect.sleep(DEFAULT_SPACE_EVERY)
      }
    })

  const signInAt = (
    addresses: ReadonlyArray<OuterAddress>,
    credentials: { readonly userId: string; readonly password: string },
  ) =>
    Effect.gen(function* () {
      const tried: Array<string> = []
      const login = (address: OuterAddress) =>
        request(
          address.url,
          "/gateway/v1/auth/login",
          GatewayLoginResultSchema,
          { ...credentials, name: "Desktop" },
          {},
          address.trust === "pinned-certificate",
        ).pipe(
          Effect.map((answer) => Option.some(answer.token)),
          Effect.catchIf(
            (error) => !error.reached,
            (error) =>
              Effect.sync(() => {
                tried.push(error.message)
                return Option.none<string>()
              }),
          ),
        )
      const ordered = outerAddressesInOrder(addresses, null)
      for (const address of ordered) {
        const signedIn = yield* login(address)
        if (Option.isSome(signedIn)) return { address, token: signedIn.value }
      }
      for (const address of ordered) {
        if (address.optionId !== undefined) continue
        for (const optionId of dependencies.proxyOptions()) {
          const signedIn = yield* dependencies.withRoute(
            { origin: address.url, optionId },
            login(address),
          )
          if (Option.isSome(signedIn))
            return { address: { ...address, optionId }, token: signedIn.value }
        }
      }
      return yield* failure(
        tried.length === 0
          ? "That Outer offered no address this app may use."
          : [...new Set(tried)].join(" "),
      )
    })

  const signIn = (
    input: Extract<DesktopShellConnectOuterInput, { readonly kind: "sign-in" }>,
  ) =>
    Effect.gen(function* () {
      const entered = enteredOuter(input.url)
      if (entered.kind === "refused") return yield* failure(entered.message)
      const signedIn = yield* dependencies.withPendingPins(
        entered.addresses,
        Effect.gen(function* () {
          const reached = yield* signInAt(entered.addresses, {
            userId: input.userId,
            password: input.password,
          })
          const origin = reached.address.url
          yield* saveSignIn(origin, reached.token)
          const profileId = dependencies.saveOuter({
            name: hostOf(origin),
            url: origin,
            addresses: entered.addresses.map((address) =>
              address.url === origin ? reached.address : address,
            ),
            computer: null,
          })
          yield* dependencies.refreshOuter(profileId)
          return origin
        }),
      )
      dependencies.openOuter(signedIn)
      return {
        kind: "starting",
        message: `Opening ${hostOf(signedIn)}…`,
      } satisfies OnboardingResult
    })

  const join = (
    input: Extract<DesktopShellConnectOuterInput, { readonly kind: "join" }>,
  ) =>
    Effect.gen(function* () {
      const linked = parseDevicePairingLink(input.address.trim())
      const address = Option.getOrUndefined(joinAddress(input.address))
      if (address === undefined)
        return yield* failure(
          "Enter your other computer’s address, or paste its link.",
        )
      const code = input.code.trim() || linked?.code || ""
      if (code === "")
        return yield* failure(
          "Enter the code that Connect a device shows on your other computer.",
        )
      const local = yield* localOrigin
      const host = hostOf(linked?.gateways[0] ?? linked?.origin ?? address)
      const started = yield* request(
        local,
        "/gateway/v1/computers/pair/join",
        ComputerJoinStartedSchema,
        { address, code },
      ).pipe(
        Effect.mapError((error) =>
          failure(`This computer could not join ${host}: ${error.message}`),
        ),
      )
      if (started.status !== "approved")
        return yield* failure(
          `${host} did not add this computer. Make a new code and try again.`,
        )
      const token = yield* signInToThisComputer(local).pipe(Effect.option)
      if (Option.isSome(token))
        yield* untilDefaultSpaceArrives(local, token.value)
      dependencies.openOuter(local)
      return {
        kind: "starting",
        message: `Joining ${host}…`,
      } satisfies OnboardingResult
    })

  const connect = (input: DesktopShellConnectOuterInput) =>
    (input.kind === "join" ? join(input) : signIn(input)).pipe(
      Effect.catch(
        (error): Effect.Effect<OnboardingResult> =>
          Effect.succeed({ kind: "failed", message: error.message }),
      ),
    )

  const status = Effect.succeed<OnboardingResult | null>(null)

  const savedEncryptedAddress = () => {
    const outers = dependencies
      .remoteOuters()
      .toSorted((left, right) => Number(right.active) - Number(left.active))
    for (const outer of outers) {
      const address = outerAddressesInOrder(outer.addresses, outer.url).find(
        (candidate) => candidate.trust !== "none",
      )
      if (address !== undefined)
        return address.trust === "pinned-certificate"
          ? `${address.url}/?pin=${address.certificateSha256}`
          : address.url
    }
    return null
  }

  const suggestedAddress = Effect.sync(() => {
    const saved = savedEncryptedAddress()
    if (saved !== null) return saved
    const address = dependencies.builtOnTailnetAddress()
    return address === undefined ||
      dependencies.ownAddresses().includes(address)
      ? null
      : `http://${address}:${OUTER_GATEWAY_DEFAULT_PORT}`
  })

  return { connect, status, suggestedAddress }
}
