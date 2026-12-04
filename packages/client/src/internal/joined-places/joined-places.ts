import type {
  JoinAddressChoice,
  JoinedPlaceView,
  JoinListenerView,
  JoinTokenView,
} from "@outer/gate/contracts/joined-place"
import type { JoinedPlaceFacts } from "@outer/gate/contracts/space-places"

export const placeTokensPath = (space: string) =>
  `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(space)}/place-tokens`

export const joinedPlacesPath = (space: string) =>
  `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(space)}/joined-places`

export const appPlaceTokensPath = (space: string) =>
  `/gateway/v1/apps/spaces/${encodeURIComponent(space)}/place-tokens`

export const appJoinedPlacesPath = (space: string) =>
  `/gateway/v1/apps/spaces/${encodeURIComponent(space)}/joined-places`

export const joinedPlaceStateWords = {
  running: "Running",
  away: "Away",
  gone: "Gone",
} satisfies Readonly<Record<JoinedPlaceFacts["state"], string>>

const dateFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
})

export const joinedPlaceDate = (iso: string) =>
  Number.isNaN(Date.parse(iso)) ? iso : dateFormat.format(new Date(iso))

export const joinTokenStateWords = {
  live: "Live",
  expired: "Expired",
  used_up: "Used up",
  revoked: "Revoked",
} satisfies Readonly<Record<JoinTokenView["state"], string>>

export const joinTokenUsesLine = (token: JoinTokenView) =>
  token.usesAllowed === null
    ? token.usesSpent === 1
      ? "1 join, reusable"
      : `${token.usesSpent} joins, reusable`
    : `${token.usesSpent} of ${token.usesAllowed} ${token.usesAllowed === 1 ? "join" : "joins"} used`

const placesLine = (token: JoinTokenView) =>
  token.placesJoined === 0
    ? "No machine joined yet"
    : `${token.placesJoined} joined, ${token.placesRunning} running`

export const joinTokenEndLine = (token: JoinTokenView) =>
  token.revokedAt !== null
    ? `Revoked ${joinedPlaceDate(token.revokedAt)}`
    : token.state === "live"
      ? `Expires ${joinedPlaceDate(token.expiresAt)}`
      : token.state === "expired"
        ? `Expired ${joinedPlaceDate(token.expiresAt)}`
        : `Expires ${joinedPlaceDate(token.expiresAt)}`

export const joinTokenDetail = (token: JoinTokenView) =>
  [joinTokenUsesLine(token), placesLine(token), joinTokenEndLine(token)].join(
    " · ",
  )

const MINUTE = 60_000

const joinedPlaceAgo = (iso: string, now: number) => {
  const at = Date.parse(iso)
  if (Number.isNaN(at)) return iso
  const minutes = Math.max(0, Math.floor((now - at) / MINUTE))
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.floor(hours / 24)
  return days === 1 ? "1 day ago" : `${days} days ago`
}

export const joinedPlaceSubtitle = (
  joinedAt: string | undefined,
  now: number,
) =>
  joinedAt === undefined
    ? "Joined with a token"
    : `Joined with a token · ${joinedPlaceAgo(joinedAt, now)}`

export const joinedPlaceLeftLine = (place: JoinedPlaceView, now: number) =>
  [
    `Left ${joinedPlaceAgo(place.goneAt ?? place.seenAt, now)}`,
    place.goneReason ?? "",
  ]
    .filter((part) => part !== "")
    .join(" · ")

const MACHINES_THAT_LEFT_SHOWN = 10

export const machinesThatLeft = (places: ReadonlyArray<JoinedPlaceView>) =>
  places
    .filter((place) => place.state === "gone")
    .sort((left, right) =>
      (right.goneAt ?? right.seenAt).localeCompare(left.goneAt ?? left.seenAt),
    )
    .slice(0, MACHINES_THAT_LEFT_SHOWN)

const machinesWord = (count: number) =>
  count === 1 ? "1 machine" : `${count} machines`

export const joinTokenEnds = (
  token: JoinTokenView,
  places: ReadonlyArray<JoinedPlaceView>,
) => ({
  running: token.placesRunning,
  away: places.filter(
    (place) => place.tokenId === token.tokenId && place.state === "away",
  ).length,
})

export const joinTokenRevocable = (
  token: JoinTokenView,
  ends: { readonly running: number; readonly away: number },
) =>
  token.state !== "revoked" &&
  (token.state === "live" || ends.running + ends.away > 0)

export const joinTokenRevokeLabel = (ends: {
  readonly running: number
  readonly away: number
}) =>
  ends.running + ends.away === 0
    ? "Revoke"
    : `Revoke and end ${machinesWord(ends.running + ends.away)}`

export const joinTokenRevokeDetail = (ends: {
  readonly running: number
  readonly away: number
}) => {
  const ending = [
    ends.running === 0 ? "" : `${ends.running} running`,
    ends.away === 0 ? "" : `${ends.away} away`,
  ]
    .filter((part) => part !== "")
    .join(" and ")
  return ending === ""
    ? "No machine can join with it after this."
    : `No machine can join with it after this, and the ${machinesWord(ends.running + ends.away)} that joined with it (${ending}) stop.`
}

export const JOINED_PLACE_RELEASE_DETAIL =
  "Its work there ends and the machine is told to stop."

const listenerHost = (listener: JoinListenerView) =>
  listener.address
    .slice(0, listener.address.lastIndexOf(":"))
    .replace(/^\[|\]$/gu, "")

const joinListenerChoice = (
  listener: JoinListenerView,
  addresses: ReadonlyArray<JoinAddressChoice>,
) => addresses.find((choice) => choice.address === listenerHost(listener))

const tokenEndWords = {
  used_up: "used up",
  expired: "expired",
  revoked: "revoked",
} as const

const joinListenerIdleReason = (
  listener: JoinListenerView,
  tokens: ReadonlyArray<JoinTokenView>,
) => {
  if (listener.listening || listener.problem !== null) return undefined
  const named = tokens.filter((token) => token.address === listener.address)
  if (named.some((token) => token.state === "live")) return undefined
  if (named.length === 0) return "No token names it now"
  const ended = (["used_up", "expired", "revoked"] as const)
    .filter((state) => named.some((token) => token.state === state))
    .map((state) => tokenEndWords[state])
  const listed =
    ended.length === 1
      ? ended.join("")
      : `${ended.slice(0, -1).join(", ")} or ${ended.at(-1) ?? ""}`
  return named.length === 1
    ? `Its token is ${listed}`
    : `Its tokens are ${listed}`
}

const listenerIdentity = (
  listener: JoinListenerView,
  addresses: ReadonlyArray<JoinAddressChoice>,
) => joinListenerChoice(listener, addresses)?.label ?? ""

type JoinListenerContext = {
  readonly tokens: ReadonlyArray<JoinTokenView>
  readonly addresses: ReadonlyArray<JoinAddressChoice>
}

export const joinListenerDetail = (
  listener: JoinListenerView,
  context: JoinListenerContext,
) =>
  [
    listenerIdentity(listener, context.addresses),
    listener.problem ?? joinListenerIdleReason(listener, context.tokens) ?? "",
    listener.defaultPort
      ? "Outer's default port for joining machines"
      : "Not Outer's default port for joining machines",
  ]
    .filter((part) => part !== "")
    .join(" · ")

export const joinAddressChoiceDetail = (
  choice: JoinAddressChoice | undefined,
) =>
  choice?.heldByOuter === true
    ? "Outer's own device: it stays reachable while Outer runs."
    : undefined

export const tailnetJoinChoice = (
  addresses: ReadonlyArray<JoinAddressChoice>,
) =>
  addresses.find(
    (choice) => choice.network === "tailnet" && choice.heldByOuter,
  ) ?? addresses.find((choice) => choice.network === "tailnet")

export const preferredJoinAddress = (
  addresses: ReadonlyArray<JoinAddressChoice>,
) => (tailnetJoinChoice(addresses) ?? addresses[0])?.address

export const JOIN_INSTALL_DETAIL =
  "First, on the machine (in a CI job, its setup step), install Outer's place package for this Gateway's version: outer-exec-server and the runtime this Gateway runs there, so nothing is sent when it joins. Cache the folder it installs into, ~/.outer-place, by its version to skip the download next time."

export const JOIN_COMMAND_DETAIL =
  "Then put the secret below in the machine's OUTER_PLACE_TOKEN variable (a CI secret of that name) and run this. It joins this Space as a place and stays until you release it or revoke the token."

export const JOIN_ENVIRONMENT_DETAIL =
  "An agent's commands there see the environment the join command runs with, as the job's own steps do, secrets included: anything the job can read, the agent can read, a token the job keeps under another name than OUTER_PLACE_TOKEN among them. For the variables Outer sets (HOME, PATH, LANG, TMPDIR, TMP, TEMP, TMPPREFIX, GIT_CONFIG_PARAMETERS, JJ_CONFIG and the harness's own) Outer's value wins, and PATH lists Outer's folders first. Add --env-only NAME,NAME to pass only those variables, or --no-env to pass none. OUTER_PLACE_TOKEN itself never reaches them."
