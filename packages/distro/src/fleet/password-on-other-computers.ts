import {
  COMPUTER_PASSWORD_CHECK_PEER_PATH,
  COMPUTER_PASSWORD_CHECK_SCHEMA_VERSION,
  type ComputerPasswordCheckPeerReply,
  type ComputerPasswordCheckPeerRequest,
  ComputerPasswordCheckPeerRequestSchema,
} from "@outer/gate/contracts/computer-setup"
import { personRef } from "@outer/gate/contracts/context-identity"
import { Context, Deferred, Effect, Schema } from "effect"
import { capturedServices } from "#outer/effect/captured-services"
import {
  askComputer,
  ComputerPeerRequestError,
} from "#outer/fleet/computer-peer-request"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { OuterUsersRepository } from "#outer/users/repository"

const CHECK_DEADLINE = "10 seconds"
const LONGEST_PASSWORD = 1024

type PasswordOnOtherComputersCheck =
  | { readonly kind: "matched" }
  | { readonly kind: "wrong" }
  | { readonly kind: "no-password" }
  | { readonly kind: "unchecked"; readonly message: string }

export class PasswordOnOtherComputers extends Context.Service<
  PasswordOnOtherComputers,
  {
    readonly check: (input: {
      readonly personId: string
      readonly password: string
    }) => Effect.Effect<PasswordOnOtherComputersCheck>
  }
>()("@outer/distro/PasswordOnOtherComputers") {}

type Answer =
  | { readonly kind: "matched" | "wrong" | "no-password" }
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "unreached" | "older"; readonly computerName: string }

function namesOf(names: ReadonlyArray<string>) {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
}

function settled(
  answers: ReadonlyArray<Answer>,
): PasswordOnOtherComputersCheck {
  if (answers.some((answer) => answer.kind === "matched"))
    return { kind: "matched" }
  if (answers.some((answer) => answer.kind === "wrong"))
    return { kind: "wrong" }
  const unreached = answers.flatMap((answer) =>
    answer.kind === "unreached" ? [answer.computerName] : [],
  )
  if (unreached.length > 0)
    return {
      kind: "unchecked",
      message: `Your password is checked on ${namesOf(unreached)}, which could not be reached. Try again when ${unreached.length === 1 ? "it is" : "one of them is"} on.`,
    }
  const older = answers.flatMap((answer) =>
    answer.kind === "older" ? [answer.computerName] : [],
  )
  if (older.length > 0)
    return {
      kind: "unchecked",
      message: `Update Outer on ${namesOf(older)}: ${older.length === 1 ? "it cannot" : "they cannot"} check your password for this computer yet.`,
    }
  const refused = answers.find((answer) => answer.kind === "refused")
  if (refused !== undefined)
    return { kind: "unchecked", message: refused.message }
  return { kind: "no-password" }
}

function askOne(input: {
  readonly personId: string
  readonly body: string
  readonly computerId: string
  readonly computerName: string
}) {
  return askComputer({
    person: personRef(input.personId),
    computerId: input.computerId,
    computerName: input.computerName,
    path: COMPUTER_PASSWORD_CHECK_PEER_PATH,
    body: input.body,
    request: "computer-password-check.request",
    reply: "computer-password-check.reply",
    timeout: CHECK_DEADLINE,
  }).pipe(
    Effect.map((reply): Answer => reply),
    Effect.catch((cause) =>
      Effect.succeed<Answer>({
        kind:
          cause instanceof ComputerPeerRequestError &&
          cause.callUnknown === true
            ? "older"
            : "unreached",
        computerName: input.computerName,
      }),
    ),
  )
}

function checkPasswordOnOtherComputers(input: {
  readonly personId: string
  readonly password: string
}) {
  return Effect.gen(function* () {
    if (input.password.length > LONGEST_PASSWORD)
      return { kind: "wrong" } satisfies PasswordOnOtherComputersCheck
    const pairs =
      (yield* (yield* OuterComputerPairingRepository).listActivePairedComputers(
        { personId: input.personId },
      )).filter((pair) => pair.status === "active" && pair.revokedAt === null)
    if (pairs.length === 0)
      return { kind: "no-password" } satisfies PasswordOnOtherComputersCheck
    const body = JSON.stringify(
      yield* Schema.encodeEffect(ComputerPasswordCheckPeerRequestSchema)({
        schemaVersion: COMPUTER_PASSWORD_CHECK_SCHEMA_VERSION,
        person: personRef(input.personId),
        password: input.password,
      }),
    )
    const matched = yield* Deferred.make<ReadonlyArray<Answer>>()
    const everyAnswer = Effect.forEach(
      pairs,
      (pair) =>
        askOne({
          personId: input.personId,
          body,
          computerId: pair.peer.computerId,
          computerName: pair.peer.displayName,
        }).pipe(
          Effect.tap((answer) =>
            answer.kind === "matched"
              ? Deferred.succeed(matched, [answer])
              : Effect.void,
          ),
        ),
      { concurrency: "unbounded" },
    )
    return settled(
      yield* Effect.raceFirst(Deferred.await(matched), everyAnswer),
    )
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "This computer could not ask the person's other computers to check a password.",
        { cause },
      ).pipe(
        Effect.as<PasswordOnOtherComputersCheck>({
          kind: "unchecked",
          message:
            "This computer could not ask your other computers to check your password. Try again.",
        }),
      ),
    ),
  )
}

export const passwordOnOtherComputers = capturedServices<
  Effect.Services<ReturnType<typeof checkPasswordOnOtherComputers>>
>().pipe(
  Effect.map((services) =>
    PasswordOnOtherComputers.of({
      check: (input) =>
        checkPasswordOnOtherComputers(input).pipe(Effect.provide(services)),
    }),
  ),
)

export function answerPasswordCheck(input: {
  readonly askingPersonId: string
  readonly askingComputerId: string
  readonly request: ComputerPasswordCheckPeerRequest
}) {
  return Effect.gen(function* () {
    if (input.request.person.contextIdentityId !== input.askingPersonId)
      return {
        kind: "refused",
        message: "A computer checks only its own person's password.",
      } satisfies ComputerPasswordCheckPeerReply
    const users = yield* OuterUsersRepository
    const login = yield* users.loginOfPerson(input.askingPersonId)
    if (
      login === null ||
      login.status !== "active" ||
      !(yield* users.getPassword(login.id)).required
    )
      return { kind: "no-password" } satisfies ComputerPasswordCheckPeerReply
    const matched = yield* users.verifyPassword(
      login.id,
      input.request.password,
    )
    yield* Effect.logInfo(
      "Another computer of the person asked this computer to check a password to sign in there.",
      { computerId: input.askingComputerId, matched },
    )
    return (
      matched ? { kind: "matched" } : { kind: "wrong" }
    ) satisfies ComputerPasswordCheckPeerReply
  })
}
