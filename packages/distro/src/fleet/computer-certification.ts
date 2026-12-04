import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { FleetOwnerRef } from "@outer/gate/contracts/fleet-fact"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Context, Effect, Layer, Option, Semaphore } from "effect"
import { joinedCollectives } from "#outer/collectives/collective-standing"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { CertifiedComputerAuthorLifecycle } from "#outer/fleet/certified-computer-author-lifecycle"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { announceFleetChange } from "#outer/fleet/fleet-changes"
import { FleetOwnerPublicAuthority } from "#outer/fleet/owner-public-authority"
import { JournalAuthor } from "#outer/journal/author"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { OuterUsersRepository } from "#outer/users/repository"

type Person = {
  readonly personId: string
  readonly owner: ContextIdentityRef
}

const makeComputerCertification = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const identities = yield* ContextIdentityPersistenceRepository
  const users = yield* OuterUsersRepository
  const facts = yield* FleetFactRepository
  const authors = yield* CertifiedComputerAuthorLifecycle
  const journalAuthor = yield* JournalAuthor
  const ownerAuthority = yield* FleetOwnerPublicAuthority
  const keys = yield* ComputerKeyService
  const turn = yield* Semaphore.make(1)
  const now = Clock.currentTimeMillis.pipe(
    Effect.map((millis) => new Date(millis).toISOString()),
  )

  const people = Effect.gen(function* () {
    const found: Array<Person> = []
    for (const user of yield* users.listUsers()) {
      if (user.status !== "active") continue
      const binding = yield* identities.getActiveLocalAuthContextBinding(
        user.id,
      )
      if (binding !== null)
        found.push({
          personId: binding.identity.contextIdentityId,
          owner: binding.identity,
        })
    }
    return found
  })

  const ownersOf = (person: Person) =>
    joinedCollectives(database, person.owner.contextIdentityId).pipe(
      Effect.map(
        (collectives): ReadonlyArray<FleetOwnerRef> => [
          person.owner,
          ...collectives
            .map((row) => row.collectiveContextId)
            .toSorted()
            .map((collectiveContextId) => ({
              kind: "collective" as const,
              collectiveContextId,
            })),
        ],
      ),
    )

  const currentAuthor = (owner: FleetOwnerRef, computerId: string) =>
    facts
      .resolveCurrentCertifiedComputerAuthor({
        context: owner,
        computer: { computerId },
      })
      .pipe(
        Effect.map(Option.some),
        Effect.catch((cause) =>
          cause.code === "projection_missing"
            ? Effect.succeed(Option.none())
            : Effect.fail(cause),
        ),
      )

  const authorityOf = (owner: FleetOwnerRef, at: string) =>
    ownerAuthority.resolveHeld({ owner, at }).pipe(Effect.option)

  const installFor = (owner: FleetOwnerRef, at: string) =>
    Effect.gen(function* () {
      const authority = yield* authorityOf(owner, at)
      if (Option.isNone(authority)) return false
      const { identity } = authority.value
      const self = yield* keys.current()
      if (
        !(yield* authors.certifies(identity)) ||
        Option.isSome(yield* currentAuthor(owner, self.computer.computerId))
      )
        return false
      yield* journalAuthor.resolve({ owner, at })
      return true
    })

  const everyOwner = <A, E>(
    step: (owner: FleetOwnerRef, at: string) => Effect.Effect<A, E>,
  ) =>
    turn.withPermits(1)(
      Effect.gen(function* () {
        const at = yield* now
        const results: Array<A | undefined> = []
        for (const person of yield* people)
          for (const owner of yield* ownersOf(person))
            results.push(
              yield* step(owner, at).pipe(
                Effect.tapError((cause) =>
                  Effect.logWarning(
                    "A computer's author certificate could not be installed; the next convergence tries again.",
                    cause,
                  ),
                ),
                Effect.option,
                Effect.map(Option.getOrUndefined),
              ),
            )
        return results
      }),
    )

  return {
    install: () =>
      everyOwner(installFor).pipe(
        Effect.map((installed) => installed.some((done) => done === true)),
        Effect.tap((installed) =>
          installed ? announceFleetChange(database, "certified") : Effect.void,
        ),
      ),
  }
})

export class ComputerCertification extends Context.Service<
  ComputerCertification,
  Effect.Success<typeof makeComputerCertification>
>()("@outer/distro/ComputerCertification") {}

export const computerCertificationLayer = Layer.effect(
  ComputerCertification,
  makeComputerCertification,
)
