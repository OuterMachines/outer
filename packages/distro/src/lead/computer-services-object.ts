import { personRef } from "@outer/gate/contracts/context-identity"
import { LEAD_WRITE_SCHEMA, type LeadOwner } from "@outer/gate/contracts/lead"
import {
  COMPUTER_SERVICE_NAMES,
  LEAD_COMPUTER_SERVICES_SCHEMA,
  leadComputerServicesKey,
  LeadComputerServicesValueSchema,
  type LeadComputerServicesValue,
} from "@outer/gate/contracts/lead-computer-services"
import { Cause, Clock, Effect, Option, Schema } from "effect"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { OuterUsersRepository } from "#outer/users/repository"

const SERVICES_WRITE_TRIES = 3

const decodeServices = Schema.decodeUnknownOption(
  LeadComputerServicesValueSchema,
)

const servicesHere = COMPUTER_SERVICE_NAMES.join(",")

const writeServices = (owner: LeadOwner) =>
  Effect.gen(function* () {
    const clients = yield* LeadClients
    const client = clients.of(owner)
    const signer = yield* LeadSigner
    const here = yield* clients.computer
    const key = leadComputerServicesKey(here)
    for (let tried = 0; tried < SERVICES_WRITE_TRIES; tried += 1) {
      const answer = yield* client.read({ keys: [key] })
      if (answer.outcome !== "read") return
      const current = Option.fromUndefinedOr(answer.objects[0])
      const held = Option.flatMap(current, (object) =>
        decodeServices(object.value),
      )
      if (Option.isSome(held) && held.value.services.join(",") === servicesHere)
        return
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      const value: LeadComputerServicesValue = {
        schema: LEAD_COMPUTER_SERVICES_SCHEMA,
        services: COMPUTER_SERVICE_NAMES,
        at,
      }
      const write = yield* signer.write({
        schema: LEAD_WRITE_SCHEMA,
        author: here,
        owner,
        key,
        expected: Option.isSome(current) ? current.value.version : null,
        value,
        content: [],
        writtenAt: at,
      })
      const written = yield* client.write({ write })
      if (written.outcome === "written") return
      if (written.reason !== "version_moved") {
        yield* Effect.logWarning(
          "This computer's lead refused the services it answers.",
          { reason: written.reason, message: written.message },
        )
        return
      }
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "This computer could not tell its lead the services it answers.",
        { cause: Cause.pretty(cause) },
      ),
    ),
  )

export const writeServicesForOwner = (owner: LeadOwner) =>
  Effect.gen(function* () {
    const clients = yield* Effect.serviceOption(LeadClients)
    const signer = yield* Effect.serviceOption(LeadSigner)
    if (Option.isNone(clients) || Option.isNone(signer)) return
    yield* writeServices(owner).pipe(
      Effect.provideService(LeadClients, clients.value),
      Effect.provideService(LeadSigner, signer.value),
    )
  })

export const startComputerServicesObject = Effect.forkScoped(
  Effect.gen(function* () {
    for (const personId of yield* (yield* OuterUsersRepository).listActivePersons())
      yield* writeServices(personRef(personId))
  }).pipe(
    afterGatewayStarted,
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "This computer could not tell its lead the services it answers.",
        { cause: Cause.pretty(cause) },
      ),
    ),
  ),
)
