import {
  JOIN_DEFAULT_PORT,
  JoinedPlaceListSchema,
  JoinedPlaceViewSchema,
  JoinTokenCreatedSchema,
  JoinTokenListSchema,
  JoinTokenViewSchema,
  type JoinedPlaceView,
  type JoinTokenView,
} from "@outer/gate/contracts/joined-place"
import { Effect, Schema } from "effect"
import { cliError, writeJson, writeOut } from "#cli/output"
import { decodeData, loadSession, type SessionOptions } from "#cli/session"

type CliEnvironment = Readonly<Record<string, string | undefined>>

type Common = {
  readonly session: SessionOptions
  readonly json: boolean
  readonly environment: CliEnvironment
  readonly space: string | undefined
}

const MeSchema = Schema.Struct({
  user: Schema.Struct({
    defaultSpaceSlug: Schema.optional(Schema.NullOr(Schema.String)),
  }),
})

const PlacesSchema = Schema.Struct({
  places: Schema.Array(
    Schema.Struct({
      placeId: Schema.String,
      name: Schema.String,
      displayName: Schema.String,
      computer: Schema.Struct({
        computerId: Schema.String,
        name: Schema.String,
      }),
      attached: Schema.Boolean,
      isDefault: Schema.Boolean,
      joined: Schema.optional(
        Schema.Struct({
          labels: Schema.Record(Schema.String, Schema.String),
          state: Schema.String,
        }),
      ),
    }),
  ),
})

const openSpace = (common: Common) =>
  Effect.gen(function* () {
    const active = yield* loadSession({
      options: common.session,
      environment: common.environment,
    })
    if (common.space !== undefined) return { active, spaceSlug: common.space }
    const me = yield* decodeData(MeSchema, yield* active.call("users.me.get"))
    const slug = me.user.defaultSpaceSlug
    if (slug === undefined || slug === null)
      return yield* cliError(
        "invalid_arguments",
        "Name the Space with --space; you have no Main Space.",
      )
    return { active, spaceSlug: slug }
  })

const usesText = (token: JoinTokenView) =>
  token.usesAllowed === null
    ? `${String(token.usesSpent)} use${token.usesSpent === 1 ? "" : "s"}, reusable`
    : `${String(token.usesSpent)} of ${String(token.usesAllowed)} use${token.usesAllowed === 1 ? "" : "s"}`

const day = (iso: string) => iso.slice(0, 16).replace("T", " ")

const tokenLine = (token: JoinTokenView) =>
  `${token.tokenId}  ${token.state.padEnd(8)} made ${day(token.madeAt)}  ${token.state === "revoked" && token.revokedAt !== null ? `revoked ${day(token.revokedAt)}` : `expires ${day(token.expiresAt)}`}  ${usesText(token)}  ${String(token.placesJoined)} joined, ${String(token.placesRunning)} running  ${token.address}`

const labelsText = (labels: Readonly<Record<string, string>>) =>
  Object.entries(labels)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ")

const placeLine = (place: JoinedPlaceView) =>
  `${place.placeId}  ${place.state.padEnd(7)} ${place.name}  ${place.platform}/${place.architecture}${place.state === "gone" && place.goneReason !== null ? `  (${place.goneReason})` : ""}${Object.keys(place.labels).length === 0 ? "" : `  ${labelsText(place.labels)}`}`

export function placeTokenCreate(
  common: Common & {
    readonly expiresInDays: number | undefined
    readonly uses: number | undefined
    readonly address: string | undefined
    readonly port: number | undefined
  },
) {
  return Effect.gen(function* () {
    const { active, spaceSlug } = yield* openSpace(common)
    const body: Record<string, Schema.Json> = {}
    if (common.expiresInDays !== undefined)
      body["expiresInDays"] = common.expiresInDays
    if (common.uses !== undefined) body["uses"] = common.uses
    if (common.address !== undefined) body["address"] = common.address
    if (common.port !== undefined) body["port"] = common.port
    const made = yield* decodeData(
      JoinTokenCreatedSchema,
      yield* active.call("users.me.spaces.placeTokens.create", {
        path: { spaceSlug },
        body,
      }),
    )
    if (common.json) {
      yield* writeJson(made)
      return
    }
    yield* writeOut(
      `Made ${made.token.tokenId} for ${spaceSlug}: ${usesText(made.token)}, expires ${day(made.token.expiresAt)}, joins at ${made.token.address}.`,
    )
    yield* writeOut("The secret is shown this once:")
    yield* writeOut(made.secret)
    yield* writeOut(
      "On the machine, first install Outer's place package for this Gateway's version (in a CI job, its setup step):",
    )
    yield* writeOut(made.installCommand)
    yield* writeOut(
      "Then put the secret in the OUTER_PLACE_TOKEN environment variable (a CI secret of that name, say) and run:",
    )
    yield* writeOut(made.joinCommand)
    yield* writeOut(
      "Its commands see the environment the join runs with, secrets included (a token kept under another name than OUTER_PLACE_TOKEN too); Outer's own HOME, PATH (its folders first), LANG, TMPDIR, TMP, TEMP, TMPPREFIX, GIT_CONFIG_PARAMETERS, JJ_CONFIG and the harness's variables win over the job's. Add --env-only NAME,... or --no-env to narrow it.",
    )
  })
}

export function placeTokenList(common: Common) {
  return Effect.gen(function* () {
    const { active, spaceSlug } = yield* openSpace(common)
    const listed = yield* decodeData(
      JoinTokenListSchema,
      yield* active.call("users.me.spaces.placeTokens.list", {
        path: { spaceSlug },
      }),
    )
    if (common.json) {
      yield* writeJson(listed)
      return
    }
    if (listed.tokens.length === 0)
      yield* writeOut(`${spaceSlug} has no join tokens.`)
    for (const token of listed.tokens) yield* writeOut(tokenLine(token))
    yield* writeOut(
      `Addresses a token can name: ${listed.addresses.map((choice) => `${choice.address} (${choice.label})`).join(", ")}`,
    )
    for (const listener of listed.listeners)
      yield* writeOut(
        `Joins at ${listener.address}${listener.defaultPort ? "" : `, not the default port ${String(JOIN_DEFAULT_PORT)}`}: ${listener.listening ? "listening" : listener.problem === null ? "not listening, since no live token or joined machine needs it" : `not listening: ${listener.problem}`}`,
      )
  })
}

export function placeTokenRevoke(
  common: Common & { readonly tokenId: string },
) {
  return Effect.gen(function* () {
    const { active, spaceSlug } = yield* openSpace(common)
    const revoked = yield* decodeData(
      JoinTokenViewSchema,
      yield* active.call("users.me.spaces.placeTokens.revoke", {
        path: { spaceSlug, tokenId: common.tokenId },
      }),
    )
    if (common.json) {
      yield* writeJson({ token: revoked })
      return
    }
    yield* writeOut(
      `Revoked ${revoked.tokenId}: it joins nothing more, and the ${String(revoked.placesJoined)} place${revoked.placesJoined === 1 ? "" : "s"} it joined ${revoked.placesJoined === 1 ? "has" : "have"} left.`,
    )
  })
}

export function placeList(common: Common) {
  return Effect.gen(function* () {
    const { active, spaceSlug } = yield* openSpace(common)
    const settings = yield* decodeData(
      PlacesSchema,
      yield* active.call("users.me.spaces.executionSettings.get", {
        path: { spaceSlug },
      }),
    )
    const joined = yield* decodeData(
      JoinedPlaceListSchema,
      yield* active.call("users.me.spaces.joinedPlaces.list", {
        path: { spaceSlug },
      }),
    )
    if (common.json) {
      yield* writeJson({ places: settings.places, joined: joined.places })
      return
    }
    const attached = settings.places.filter((place) => place.attached)
    const width = Math.max(0, ...attached.map((place) => place.name.length))
    for (const place of attached)
      yield* writeOut(
        `${place.isDefault ? "*" : " "} ${place.name.padEnd(width)}  ${place.displayName} on ${place.computer.name}${place.isDefault ? ", the default" : ""}${place.joined === undefined ? "" : `  joined, ${place.joined.state}${Object.keys(place.joined.labels).length === 0 ? "" : `  ${labelsText(place.joined.labels)}`}`}`,
      )
    const left = joined.places.filter((place) => place.state !== "running")
    if (left.length > 0) {
      yield* writeOut("Joined machines not running:")
      for (const place of left) yield* writeOut(`  ${placeLine(place)}`)
    }
  })
}

export function placeRelease(
  common: Common & {
    readonly placeId: string
    readonly reason: string | undefined
  },
) {
  return Effect.gen(function* () {
    const { active, spaceSlug } = yield* openSpace(common)
    const released = yield* decodeData(
      JoinedPlaceViewSchema,
      yield* active.call("users.me.spaces.joinedPlaces.release", {
        path: { spaceSlug, placeId: common.placeId },
        body: { reason: common.reason ?? "the Space's owner released it" },
      }),
    )
    if (common.json) {
      yield* writeJson({ place: released })
      return
    }
    yield* writeOut(`Released ${released.name}: ${placeLine(released)}`)
  })
}
