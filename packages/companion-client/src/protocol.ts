import type { TaskCommandSnapshot } from "@outer/gate/contracts/task-commands"
import type { RootStatus } from "@outer/gate/contracts/task-tree"
import type { Schema } from "effect"
import type {
  CompanionTaskViewedInputSchema,
  CompanionTaskRenameInputSchema,
  CompanionTaskArchiveInputSchema,
  CompanionTaskUnarchiveInputSchema,
  CompanionTaskCancelInputSchema,
} from "#schemas"
import type {
  OuterApp,
  OuterAppPairOptions,
  OuterAppScope,
  OuterComposerQueryInput,
  OuterComposerQueryResult,
  OuterEvidenceAddress,
  OuterEvidenceContent,
  OuterEvidenceInspection,
  OuterEvidencePage,
  OuterIntakeInput,
  OuterIntakeResult,
  OuterSpace,
  OuterTaskCommandResult,
  OuterRootViewListener,
  OuterRootViewSubscribeOptions,
  OuterRootViewSubscription,
  OuterTaskResult,
} from "@outer/sdk/apps"

export type CompanionTaskViewedInput = Schema.Schema.Type<
  typeof CompanionTaskViewedInputSchema
>
export type CompanionTaskRenameInput = Schema.Schema.Type<
  typeof CompanionTaskRenameInputSchema
>
export type CompanionTaskArchiveInput = Schema.Schema.Type<
  typeof CompanionTaskArchiveInputSchema
>
export type CompanionTaskUnarchiveInput = Schema.Schema.Type<
  typeof CompanionTaskUnarchiveInputSchema
>
export type CompanionTaskCancelInput = Schema.Schema.Type<
  typeof CompanionTaskCancelInputSchema
>

export const COMPANION_APP_SCOPES = [
  "user.read",
  "runtime.ready",
  "spaces.read",
  "spaces.create",
  "tasks.read",
  "intent.submit",
  "tasks.manage",
  "task.read",
  "task.observe",
  "evidence.read",
  "uploads.write",
  "interactions.read",
  "interactions.reply",
  "dictation.read",
  "dictation.use",
  "transcription.use",
] as const satisfies ReadonlyArray<OuterAppScope>

export const COMPANION_OPTIONAL_APP_SCOPES = [
  "composer.query",
] as const satisfies ReadonlyArray<OuterAppScope>

export type CompanionAppScope = (typeof COMPANION_APP_SCOPES)[number]
export type CompanionOptionalAppScope =
  (typeof COMPANION_OPTIONAL_APP_SCOPES)[number]

export type CompanionCreateSpaceInput = {
  readonly slug?: string
  readonly displayName?: string
  readonly name?: string
  readonly description?: string | null
  readonly spaceAvatar?: string | null
  readonly spaceColor?: string | null
  readonly workspaceMode?: "shared" | "isolated" | "hybrid"
}

export type CompanionRootStatus = RootStatus

export type CompanionPageInput = {
  readonly limit?: number
  readonly cursor?: string
}

export type CompanionInteractionReplyInput = Parameters<
  OuterApp["interactions"]["reply"]
>[0]
export type CompanionInteractionListResult = Awaited<
  ReturnType<OuterApp["interactions"]["list"]>
>
export type CompanionInteractionReplyResult = Awaited<
  ReturnType<OuterApp["interactions"]["reply"]>
>
export type CompanionConnection = Awaited<
  ReturnType<OuterApp["connection"]["current"]>
>
export type CompanionCredential = Awaited<
  ReturnType<OuterApp["credential"]["current"]>
>
export type CompanionRuntimeReady = Awaited<
  ReturnType<OuterApp["runtimeReady"]["get"]>
>

export interface CompanionClient {
  readonly pair: OuterApp["pair"]
  readonly unpair: OuterApp["unpair"]
  readonly connection: {
    readonly current: () => Promise<CompanionConnection>
  }
  readonly credential: {
    readonly current: () => Promise<CompanionCredential>
  }
  readonly user: {
    readonly current: () => Promise<{ readonly id: string }>
  }
  readonly runtimeReady: {
    readonly get: () => Promise<CompanionRuntimeReady>
  }
  readonly spaces: {
    readonly list: () => Promise<ReadonlyArray<OuterSpace>>
    readonly create: (input: CompanionCreateSpaceInput) => Promise<OuterSpace>
  }
  readonly intake: {
    readonly submit: (input: OuterIntakeInput) => Promise<OuterIntakeResult>
  }
  readonly task: {
    readonly get: (taskId: string) => Promise<OuterTaskResult>
    readonly snapshot: (taskId: string) => Promise<TaskCommandSnapshot>
    readonly markViewed: (
      taskId: string,
      input?: CompanionTaskViewedInput,
    ) => Promise<OuterTaskCommandResult>
    readonly rename: (
      taskId: string,
      input: CompanionTaskRenameInput,
    ) => Promise<OuterTaskCommandResult>
    readonly archive: (
      taskId: string,
      input?: CompanionTaskArchiveInput,
    ) => Promise<OuterTaskCommandResult>
    readonly unarchive: (
      taskId: string,
      input: CompanionTaskUnarchiveInput,
    ) => Promise<OuterTaskCommandResult>
    readonly cancel: (
      taskId: string,
      input?: CompanionTaskCancelInput,
    ) => Promise<OuterTaskCommandResult>
  }
  readonly evidence: {
    readonly list: (
      taskId: string,
      input?: CompanionPageInput,
    ) => Promise<OuterEvidencePage>
    readonly inspect: (
      address: OuterEvidenceAddress,
      input?: { readonly signal?: AbortSignal },
    ) => Promise<OuterEvidenceInspection>
    readonly content: (
      address: OuterEvidenceAddress,
      input?: { readonly signal?: AbortSignal },
    ) => Promise<OuterEvidenceContent>
  }
  readonly taskViews: {
    readonly subscribe: (
      rootId: string,
      listener: OuterRootViewListener,
      options?: OuterRootViewSubscribeOptions,
    ) => Promise<OuterRootViewSubscription>
  }
  readonly interactions: {
    readonly list: () => Promise<CompanionInteractionListResult>
    readonly reply: (
      input: CompanionInteractionReplyInput,
    ) => Promise<CompanionInteractionReplyResult>
  }
  readonly composer?: {
    readonly query: (
      input: OuterComposerQueryInput,
    ) => Promise<OuterComposerQueryResult>
  }
}

export type CompanionPairOptions = OuterAppPairOptions
export type CompanionIntakeInput = OuterIntakeInput
export type CompanionEvidenceAddress = OuterEvidenceAddress
export type CompanionComposerQueryInput = OuterComposerQueryInput
