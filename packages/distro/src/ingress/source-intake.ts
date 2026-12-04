import { IngressArrivalRepository } from "#outer/ingress/arrival-repository"
import { deliverTaskTriggerEvent } from "#outer/task/triggers/task-triggers"
import type {
  IngressArrival,
  IngressArrivalAdmissionInput,
} from "@outer/gate/contracts/ingress-arrival"
import type { TaskTriggerEvent } from "@outer/gate/contracts/task-trigger"
import { Clock, Effect, Schema } from "effect"
import { ObjectStoreService } from "@outer/services/object-store"

const OWNER_PREFIX = "principal:person:"

export function sourceArrivalOwnerPersonId(arrival: {
  readonly ownerPrincipalRef: string
}) {
  return arrival.ownerPrincipalRef.startsWith(OWNER_PREFIX)
    ? arrival.ownerPrincipalRef.slice(OWNER_PREFIX.length)
    : null
}

function sourceArrivalEvent(
  arrival: IngressArrival,
): Extract<TaskTriggerEvent, { kind: "source" }> {
  return {
    kind: "source",
    bundle: arrival.source.bundle,
    event: arrival.source.event,
    arrivalId: arrival.arrivalId,
    subject: arrival.subject,
    occurredAt: arrival.occurredAt,
    actor: arrival.actor,
    payload:
      arrival.payload.kind === "inline_json"
        ? arrival.payload.value
        : {
            objectRef: arrival.payload.objectRef,
            digest: arrival.payload.digest,
            sizeBytes: arrival.payload.sizeBytes,
          },
  }
}

export const deliverSourceArrival = (arrival: IngressArrival) =>
  Effect.gen(function* () {
    const personId = sourceArrivalOwnerPersonId(arrival)
    const event = sourceArrivalEvent(arrival)
    const payload =
      arrival.taskWebhook !== undefined && arrival.payload.kind === "object_ref"
        ? yield* (yield* ObjectStoreService)
            .get(arrival.payload.objectRef)
            .pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(
                  Schema.fromJsonString(Schema.MutableJson),
                ),
              ),
            )
        : event.payload
    if (personId !== null)
      yield* deliverTaskTriggerEvent({
        event: { ...event, payload },
        spaceId: null,
        personId,
        taskWebhook: arrival.taskWebhook,
      })
    yield* (yield* IngressArrivalRepository).markDelivered({
      arrivalId: arrival.arrivalId,
      deliveredAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
  })

export const deliverPublishedArrival = (arrivalId: string) =>
  Effect.gen(function* () {
    const arrival = yield* (yield* IngressArrivalRepository).getArrival({
      arrivalId,
    })
    if (arrival !== null) yield* deliverSourceArrival(arrival)
  })

export const admitSourceArrival = (arrival: IngressArrivalAdmissionInput) =>
  Effect.gen(function* () {
    const admitted = yield* (yield* IngressArrivalRepository).admitArrival(
      arrival,
    )
    if (admitted.status === "identity_conflict")
      return { ...admitted, delivered: false }
    const delivered = yield* deliverSourceArrival(admitted.arrival).pipe(
      Effect.as(true),
      Effect.catch((cause) =>
        Effect.logWarning(
          "A committed source arrival will be delivered to its triggers on recovery.",
          { arrivalId: admitted.arrival.arrivalId, cause },
        ).pipe(Effect.as(false)),
      ),
    )
    return { ...admitted, delivered }
  })

export const recoverUndeliveredSourceArrivals = Effect.gen(function* () {
  const undelivered = yield* (yield* IngressArrivalRepository)
    .listUndelivered()
    .pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Undelivered source arrivals are unreadable.", {
          cause,
        }).pipe(Effect.as(undefined)),
      ),
    )
  if (undelivered === undefined) return 1
  let left = 0
  for (const arrival of undelivered)
    yield* deliverSourceArrival(arrival).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("A source arrival is still undelivered.", {
          arrivalId: arrival.arrivalId,
          cause,
        }).pipe(
          Effect.andThen(
            Effect.sync(() => {
              left += 1
            }),
          ),
        ),
      ),
    )
  return left
})
