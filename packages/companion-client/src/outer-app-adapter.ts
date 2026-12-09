import { Clock, Effect } from "effect"
import {
  makeOuterTaskCommand,
  type OuterTaskCommandAction,
} from "@outer/sdk/apps"
import type { OuterApp, OuterCreateSpaceInput } from "@outer/sdk/apps"
import {
  type CompanionErrorClassificationContext,
  classifyCompanionClientError,
} from "#errors"
import type { CompanionClient } from "#protocol"
import {
  decodeCompanionComposerQueryInput,
  decodeCompanionCreateSpaceInput,
  decodeCompanionEvidenceAddress,
  decodeCompanionIdentifier,
  decodeCompanionIntakeInput,
  decodeCompanionInteractionListResult,
  decodeCompanionInteractionReplyInput,
  decodeCompanionPageInput,
  decodeCompanionTaskArchiveInput,
  decodeCompanionTaskCancelInput,
  decodeCompanionTaskRenameInput,
  decodeCompanionTaskUnarchiveInput,
  decodeCompanionTaskViewedInput,
} from "#schemas"

export type OuterAppCompanionClientOptions = {
  readonly composer?: boolean
}

export function makeOuterAppCompanionClient(
  app: OuterApp,
  options: OuterAppCompanionClientOptions = {},
): CompanionClient {
  const invoke = async <Result>(
    operation: () => Promise<Result>,
    context: CompanionErrorClassificationContext = {},
  ): Promise<Result> => {
    try {
      return await operation()
    } catch (error) {
      throw classifyCompanionClientError(error, context)
    }
  }

  const authorTaskCommand = (
    rootId: string,
    action: OuterTaskCommandAction,
    recordedAt?: string,
    reason?: string,
  ) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const observed = yield* Effect.tryPromise(() =>
          app.task.snapshot(rootId),
        )
        const commandId = yield* Effect.sync(() =>
          globalThis.crypto.randomUUID(),
        )
        return yield* makeOuterTaskCommand({
          observed,
          action,
          commandId,
          idempotencyKey: commandId,
          recordedAt:
            recordedAt ??
            new Date(yield* Clock.currentTimeMillis).toISOString(),
          ...(reason === undefined ? undefined : { reason }),
        })
      }),
    )

  return {
    pair: (pairOptions) => invoke(() => app.pair(pairOptions)),
    unpair: () => invoke(() => app.unpair()),
    connection: { current: () => invoke(() => app.connection.current()) },
    credential: { current: () => invoke(() => app.credential.current()) },
    user: { current: () => invoke(() => app.user.current()) },
    runtimeReady: { get: () => invoke(() => app.runtimeReady.get()) },
    spaces: {
      list: () => invoke(async () => (await app.spaces.list()).spaces),
      create: (input) =>
        invoke(
          // SAFETY: The companion decoder enforces the shared create-space subset accepted by the SDK input contract.
          () =>
            app.spaces.create(
              // SAFETY: The decoded companion create-space subset is accepted by the SDK create-space contract.
              decodeCompanionCreateSpaceInput(input) as OuterCreateSpaceInput,
            ),
          { acceptanceMayBeUnknown: true },
        ),
    },
    intake: {
      submit: (input) =>
        invoke(() => app.intake.submit(decodeCompanionIntakeInput(input)), {
          acceptanceMayBeUnknown: true,
        }),
    },
    task: {
      get: (taskId) =>
        invoke(() => app.task.get(decodeCompanionIdentifier(taskId))),
      snapshot: (taskId) =>
        invoke(() => app.task.snapshot(decodeCompanionIdentifier(taskId))),
      markViewed: (rootId, input = {}) =>
        invoke(
          async () => {
            const targetRootId = decodeCompanionIdentifier(rootId)
            const decoded = decodeCompanionTaskViewedInput(input)
            const command = await authorTaskCommand(
              targetRootId,
              { kind: "viewed" },
              decoded.viewedAt,
            )
            return await app.task.command(targetRootId, { command })
          },
          { acceptanceMayBeUnknown: true },
        ),
      rename: (rootId, input) =>
        invoke(
          async () => {
            const targetRootId = decodeCompanionIdentifier(rootId)
            const decoded = decodeCompanionTaskRenameInput(input)
            const command = await authorTaskCommand(
              targetRootId,
              { kind: "rename", title: decoded.title },
              decoded.recordedAt,
            )
            return await app.task.command(targetRootId, { command })
          },
          { acceptanceMayBeUnknown: true },
        ),
      archive: (rootId, input = {}) =>
        invoke(
          async () => {
            const targetRootId = decodeCompanionIdentifier(rootId)
            const decoded = decodeCompanionTaskArchiveInput(input)
            const command = await authorTaskCommand(
              targetRootId,
              { kind: "archive" },
              decoded.archivedAt,
            )
            return await app.task.command(targetRootId, { command })
          },
          { acceptanceMayBeUnknown: true },
        ),
      unarchive: (rootId, input) =>
        invoke(
          async () => {
            const targetRootId = decodeCompanionIdentifier(rootId)
            const decoded = decodeCompanionTaskUnarchiveInput(input)
            const command = await authorTaskCommand(
              targetRootId,
              { kind: "unarchive" },
              decoded.unarchivedAt,
            )
            return await app.task.command(targetRootId, { command })
          },
          { acceptanceMayBeUnknown: true },
        ),
      cancel: (rootId, input = {}) =>
        invoke(
          async () => {
            const targetRootId = decodeCompanionIdentifier(rootId)
            const decoded = decodeCompanionTaskCancelInput(input)
            const command = await authorTaskCommand(
              targetRootId,
              { kind: "cancel" },
              undefined,
              decoded.reason,
            )
            return await app.task.command(targetRootId, { command })
          },
          { acceptanceMayBeUnknown: true },
        ),
    },
    evidence: {
      list: (taskId, input = {}) =>
        invoke(() =>
          app.evidence.list(
            decodeCompanionIdentifier(taskId),
            decodeCompanionPageInput(input),
          ),
        ),
      inspect: (address, input = {}) =>
        invoke(() =>
          app.evidence.inspect(decodeCompanionEvidenceAddress(address), input),
        ),
      content: (address, input = {}) =>
        invoke(() =>
          app.evidence.content(decodeCompanionEvidenceAddress(address), input),
        ),
    },
    taskViews: {
      subscribe: (rootId, listener, subscribeOptions = {}) =>
        invoke(() =>
          app.taskViews.subscribe(
            decodeCompanionIdentifier(rootId),
            listener,
            subscribeOptions,
          ),
        ),
    },
    interactions: {
      list: () =>
        invoke(async () =>
          decodeCompanionInteractionListResult(await app.interactions.list()),
        ),
      reply: (input) =>
        invoke(
          () =>
            app.interactions.reply(decodeCompanionInteractionReplyInput(input)),
          { acceptanceMayBeUnknown: true },
        ),
    },
    ...(options.composer
      ? {
          composer: {
            query: (input) =>
              invoke(() =>
                app.composer.query(decodeCompanionComposerQueryInput(input)),
              ),
          },
        }
      : {}),
  }
}
