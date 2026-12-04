import { Clock, Context, Effect, Layer, Option } from "effect"
import * as Base64Url from "effect/encoding/Base64Url"
import * as Crypto from "@outer/utils/crypto"
import type { MessageFile } from "#outer/conversation/turn-attachments"

const TICKET_LIFETIME_MILLIS = 60 * 60 * 1000
const TICKET_REUSE_MILLIS = TICKET_LIFETIME_MILLIS / 2
const TICKETS_HELD_MAXIMUM = 4096

type MessageFilePlaybackGrant = {
  readonly personId: string
  readonly taskId: string
  readonly file: MessageFile
  readonly expiresAtMillis: number
}

type MessageFileTicketsApi = {
  readonly issue: (input: {
    readonly personId: string
    readonly taskId: string
    readonly file: MessageFile
  }) => Effect.Effect<{
    readonly ticket: string
    readonly expiresAtMillis: number
  }>
  readonly redeem: (
    ticket: string,
  ) => Effect.Effect<Option.Option<MessageFilePlaybackGrant>>
}

export class MessageFileTickets extends Context.Service<
  MessageFileTickets,
  MessageFileTicketsApi
>()("@outer/distro/MessageFileTickets") {}

const grantKey = (input: {
  readonly personId: string
  readonly taskId: string
  readonly file: MessageFile
}) => `${input.personId}\u0000${input.taskId}\u0000${input.file.sha256}`

export const messageFileTicketsLayer = Layer.effect(
  MessageFileTickets,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const grants = new Map<string, MessageFilePlaybackGrant>()
    const ticketsByGrant = new Map<string, string>()

    const forget = (ticket: string) => {
      const grant = grants.get(ticket)
      grants.delete(ticket)
      if (grant !== undefined && ticketsByGrant.get(grantKey(grant)) === ticket)
        ticketsByGrant.delete(grantKey(grant))
    }

    const forgetExpired = (now: number) => {
      for (const [ticket, grant] of grants)
        if (grant.expiresAtMillis <= now) forget(ticket)
      while (grants.size >= TICKETS_HELD_MAXIMUM) {
        const oldest = grants.keys().next()
        if (oldest.done === true) return
        forget(oldest.value)
      }
    }

    const issue: MessageFileTicketsApi["issue"] = (input) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const held = ticketsByGrant.get(grantKey(input))
        const heldGrant = held === undefined ? undefined : grants.get(held)
        if (
          held !== undefined &&
          heldGrant !== undefined &&
          heldGrant.expiresAtMillis - now > TICKET_REUSE_MILLIS
        )
          return { ticket: held, expiresAtMillis: heldGrant.expiresAtMillis }
        forgetExpired(now)
        const ticket = Base64Url.encode(
          yield* crypto.randomBytes(32).pipe(Effect.orDie),
        )
        const expiresAtMillis = now + TICKET_LIFETIME_MILLIS
        grants.set(ticket, { ...input, expiresAtMillis })
        ticketsByGrant.set(grantKey(input), ticket)
        return { ticket, expiresAtMillis }
      })

    const redeem: MessageFileTicketsApi["redeem"] = (ticket) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const grant = grants.get(ticket)
        if (grant === undefined) return Option.none()
        if (grant.expiresAtMillis > now) return Option.some(grant)
        forget(ticket)
        return Option.none()
      })

    return MessageFileTickets.of({ issue, redeem })
  }),
)
