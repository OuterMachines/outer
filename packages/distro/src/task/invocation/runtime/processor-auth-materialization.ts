import {
  RUNNER_MODEL_API_KEY_PLACEHOLDER,
  RUNNER_MODEL_OAUTH_ACCESS_PLACEHOLDER,
  RUNNER_MODEL_OAUTH_ACCOUNT_PLACEHOLDER,
  RunnerAuthPlaceholderDocumentSchema,
  RUNNER_AUTH_PLACEHOLDER_DOCUMENT_VERSION,
} from "@outer/invocation-runtime-protocol"
import {
  type SandboxRunInput,
  usesRemoteSecretMaterialization,
} from "@outer/services/sandbox"
import { Effect, Schema } from "effect"
import type { FileSystem as EffectFileSystem } from "effect/FileSystem"
import type { Path as EffectPath } from "effect/Path"
import { executionProviderAuthProfiles } from "#outer/credentials/provider-auth-projection"
import { remoteRoomBridgedProfilesForPerson } from "#outer/spaces/shared-rooms/room-member-bridge"
import type { OuterUsersRepositoryApi } from "#outer/users/repository"

type ProcessorAuthFileSystem = Pick<
  EffectFileSystem,
  | "exists"
  | "readFileString"
  | "remove"
  | "makeDirectory"
  | "writeFileString"
  | "chmod"
>
type ProcessorAuthUsers = Pick<OuterUsersRepositoryApi, "listProviderAuth">

export function materializeProcessorRunnerAuthProfile(input: {
  readonly fileSystem: ProcessorAuthFileSystem
  readonly path: EffectPath
  readonly users: ProcessorAuthUsers
  readonly personId: string
  readonly providerIds: ReadonlySet<string>
  readonly spaceId?: string
  readonly sharedAuthDir?: string
  readonly runnerInput?: Pick<
    SandboxRunInput,
    | "runnerDirectories"
    | "remoteSecretMaterialization"
    | "attemptExecution"
    | "attemptDeadlineAt"
    | "attemptCreatedAt"
  >
}) {
  return Effect.gen(function* () {
    const sharedAuthDir =
      input.sharedAuthDir ?? input.runnerInput?.runnerDirectories?.sharedAuthDir
    if (!sharedAuthDir) return undefined

    const filePath = input.path.join(sharedAuthDir, "auth.json")
    if (usesRemoteSecretMaterialization(input.runnerInput)) {
      yield* removeProcessorRunnerAuthProfile({
        fileSystem: input.fileSystem,
        filePath,
      })
      return undefined
    }

    if (input.providerIds.size === 0) {
      yield* removeProcessorRunnerAuthProfile({
        fileSystem: input.fileSystem,
        filePath,
      })
      return undefined
    }

    const execution = input.runnerInput?.attemptExecution
    const expiresAt =
      input.runnerInput?.attemptDeadlineAt ?? execution?.deadlineAt
    if (!execution || !expiresAt) {
      return yield* Effect.fail(
        new Error(
          "Provider auth placeholders require one host-issued invocation binding and deadline.",
        ),
      )
    }
    const issuedAt =
      input.runnerInput?.attemptCreatedAt ?? new Date().toISOString()
    const localProfiles = executionProviderAuthProfiles(
      yield* input.users.listProviderAuth(input.personId),
      input.providerIds,
    )
    const connectedLocal = new Set(
      localProfiles
        .filter(
          (profile) => profile.connected && profile.credentialRef !== null,
        )
        .map((profile) => profile.providerId),
    )
    const bridgedProfiles = remoteRoomBridgedProfilesForPerson(
      input.personId,
      input.providerIds,
      input.spaceId,
    ).filter((profile) => !connectedLocal.has(profile.providerId))
    const profiles = [...localProfiles, ...bridgedProfiles]
    const providers = Object.fromEntries(
      profiles.flatMap((profile) => {
        if (
          !profile.connected ||
          profile.credentialRef === null ||
          profile.credentialType === null
        ) {
          return []
        }
        return [
          [
            profile.providerId,
            {
              profile,
              transportCredential:
                profile.credentialType === "oauth"
                  ? {
                      type: "oauth" as const,
                      access: RUNNER_MODEL_OAUTH_ACCESS_PLACEHOLDER,
                      accountId: RUNNER_MODEL_OAUTH_ACCOUNT_PLACEHOLDER,
                    }
                  : {
                      type: "api_key" as const,
                      key: RUNNER_MODEL_API_KEY_PLACEHOLDER,
                    },
            },
          ] as const,
        ]
      }),
    )
    if (Object.keys(providers).length === 0) {
      yield* removeProcessorRunnerAuthProfile({
        fileSystem: input.fileSystem,
        filePath,
      })
      return undefined
    }
    const document = Schema.decodeUnknownSync(
      RunnerAuthPlaceholderDocumentSchema,
      { onExcessProperty: "error" },
    )({
      schemaVersion: RUNNER_AUTH_PLACEHOLDER_DOCUMENT_VERSION,
      kind: "credential_placeholder_document",
      binding: {
        taskId: execution.taskRef.taskId,
        attemptId: execution.attemptRef.attemptId,
        cellId: execution.attemptRef.attemptId,
        cancellationRef: execution.cancellationRef,
        issuedAt,
        expiresAt,
      },
      providers,
    })
    const content = JSON.stringify(document, null, 2)
    const existingContent = yield* input.fileSystem
      .exists(filePath)
      .pipe(
        Effect.flatMap((exists) =>
          exists
            ? input.fileSystem
                .readFileString(filePath)
                .pipe(Effect.catch(() => Effect.succeed(null)))
            : Effect.succeed(null),
        ),
      )
    if (existingContent === content) {
      yield* input.fileSystem.chmod(filePath, 0o600).pipe(Effect.ignore)
      return undefined
    }

    yield* input.fileSystem.makeDirectory(input.path.dirname(filePath), {
      recursive: true,
    })
    yield* input.fileSystem.writeFileString(filePath, content, { mode: 0o600 })
    yield* input.fileSystem.chmod(filePath, 0o600)
    return undefined
  })
}

export function removeProcessorRunnerAuthProfile(input: {
  readonly fileSystem: Pick<EffectFileSystem, "remove">
  readonly filePath: string
}) {
  return input.fileSystem.remove(input.filePath).pipe(Effect.ignore)
}
