import type { Question } from "@outer/gate/contracts/question"
import type { RuntimeEvidenceSearchProviderServiceApi } from "@outer/services/evidence-search"
import type { InteractionOptionStyle } from "@outer/services/interaction"
import type { ServiceAccessRoot } from "../service-types.js"
import type {
  AuthoringValue,
  PluginAccountsHost,
  PluginCredentialRefs,
  PluginLogger,
  PluginUserStoragePaths,
  PluginSpaceSettings,
} from "./core.js"

export type PluginMediaAttachmentKind =
  | "audio"
  | "image"
  | "video"
  | "document"
  | "sticker"
  | "location"
  | "contact"
  | "other"

export type PluginMediaAttachment = {
  index: number
  kind: PluginMediaAttachmentKind
  placeholder: string
  mime_type?: string
  file_name?: string
  file_size_bytes?: number
  duration_seconds?: number
  path?: string
  url?: string
}

export type PluginInboundMessage = {
  id: string
  chat_jid: string
  chatType?: PluginChatType
  channelName?: string
  sender: string
  sender_name: string
  content: string
  timestamp: string
  is_from_me?: boolean
  is_bot_message?: boolean
  media_attachments?: PluginMediaAttachment[]
}

export type PluginChatType = "direct" | "group" | "channel"

export type PluginMessagingMediaAttachmentKind = PluginMediaAttachmentKind

export type PluginMessagingMediaAttachment = PluginMediaAttachment

export type PluginTransportChatType = PluginChatType

export type PluginIncomingMessage = PluginInboundMessage

export type PluginTransportChatMetadata = {
  transportId: string
  chatJid: string
  timestamp: string
  name?: string
  channel?: string
  chatType?: PluginTransportChatType
}

export type PluginTransportInboundDelivery = {
  transportId: string
  message: PluginIncomingMessage
}

export type PluginTransportOutboundAttachment = {
  path: string
  mimeType?: string
  fileName?: string
}

export type PluginTransportOutboundMessage = {
  jid: string
  text?: string
  replyToMessageId?: string
  attachment?: PluginTransportOutboundAttachment
}

export type PluginMessagingTransport = {
  id: string
  channelId: string
  displayName?: string
  connect?: () => Promise<void> | void
  disconnect?: () => Promise<void> | void
  isConnected?: () => boolean
  ownsChatJid: (chatJid: string) => boolean
  resolveChatType?: (chatJid: string) => PluginTransportChatType | undefined
  sendMessage: (chatJid: string, text: string) => Promise<void> | void
  sendRichMessage?: (
    message: PluginTransportOutboundMessage,
  ) => Promise<void> | void
  setTyping?: (chatJid: string, isTyping: boolean) => Promise<void> | void
  refreshAvailableChats?: (force?: boolean) => Promise<void> | void
  resolveDefaultBindingChatJid?: () =>
    | Promise<string | undefined>
    | string
    | undefined
}

export type PluginTransportRegistration = {
  transportId: string
  dispose: () => Promise<void> | void
}

export type PluginConversationEvent =
  | {
      type: "assistant_message"
      transportId: string
      message: PluginTransportOutboundMessage
    }
  | {
      type: "typing"
      transportId: string
      chatJid: string
      isTyping: boolean
    }
  | {
      type: "failure"
      transportId: string
      chatJid: string
      operation: "send_message" | "send_rich_message" | "set_typing"
      error: string
    }
  | {
      type: "interaction_request"
      transportId: string
      request: PluginChannelInteractionRequest
    }
  | {
      type: "interaction_resolved"
      transportId: string
      requestId: string
      kind: "permission" | "elicitation"
      reply:
        | {
            kind: "permission"
            optionId: string
            message?: string
          }
        | {
            kind: "elicitation"
            decision: "submit" | "decline" | "cancel"
            content?: Record<string, AuthoringValue>
            meta?: AuthoringValue
          }
    }

export type PluginMcpNotification = {
  serverId: string
  method: string
  params?: Record<string, AuthoringValue>
}

export type PluginConversationEventSubscription = {
  transportId: string
  dispose: () => Promise<void> | void
}

export type PluginPromptSubmitInput = {
  prompt: string
  spaceSlug?: string
  threadId?: string
  sessionId?: never
  sessionMode?: "active" | "new"
  chatJid?: string
  idempotencyKey?: string
}

/**
 * The turn was accepted and is DURABLY QUEUED behind a running one.
 *
 * Mirrors `ServiceSubmissionQueued` in `service-types.ts`, which is the shape
 * the host actually returns over the service-runtime RPC these plugin results
 * are the far end of. Present means queued, absent means admitted.
 */
export type PluginSubmissionQueued = {
  queuedSubmissionId: string
  rank: number
  reason?: string
  detail?: string
}

/**
 * The turn was STOPPED before the submit call returned.
 *
 * Mirrors `ServiceSubmissionCancelled` in `service-types.ts`. Never present
 * beside `queued`: a cancelled submission has no wait to report, and reporting
 * one is how a withdrawn turn came to be acknowledged as a waiting one.
 */
export type PluginSubmissionCancelled = {
  cancelledTaskId: string | null
  queuedSubmissionId?: string
  queuedSubmissionStatus?: "withdrawn" | "released"
}

export type PluginPromptSubmitResult = {
  threadId: string
  sessionId?: never
  queued?: PluginSubmissionQueued
  cancelled?: PluginSubmissionCancelled
}

export type PluginTurnAttachmentInput = {
  kind?: PluginMediaAttachmentKind
  mimeType?: string
  filename?: string
  placeholder?: string
  sizeBytes?: number
  durationSeconds?: number
  data?: Uint8Array
  path?: string
}

export type PluginTurnInput = {
  target: {
    spaceSlug?: string
    threadId?: string
    sessionId?: never
    sessionMode?: "active" | "new"
    chatJid?: string
  }
  message: {
    role: "user"
    id?: string
    content: string
    timestamp?: string
    sender?: string
    senderName?: string
    isFromMe?: boolean
    attachments?: PluginTurnAttachmentInput[]
  }
  idempotencyKey?: string
}

export type PluginTurnResult = {
  threadId?: string
  sessionId?: never
  queued?: PluginSubmissionQueued
  cancelled?: PluginSubmissionCancelled
}

export type PluginPendingPermissionRequest = {
  requestId: string
  kind: "permission"
  presentation: {
    title?: string
    message: string
    options?: PluginInteractionPresentationOption[]
  }
  payload: {
    permission: string
    patterns: string[]
    always: string[]
    metadata: Record<string, AuthoringValue>
    scope?: string
    optionResolution: Record<
      string,
      {
        outcome: "grant" | "reject"
        persist?: "none" | "session" | "space"
        message?: string
      }
    >
  }
  delivery:
    | {
        kind: "channel"
        channelId: string
        chatJid: string
        runId?: string
        threadId?: string
        sessionId?: never
      }
    | {
        kind: "app"
        runId?: string
        threadId?: string
        sessionId?: never
      }
}

export type PluginInteractionPresentationOption = {
  id: string
  label: string
  description?: string
  style?: InteractionOptionStyle
}

export type PluginChannelPendingPermissionRequest = Omit<
  PluginPendingPermissionRequest,
  "delivery"
> & {
  delivery: {
    kind: "channel"
    channelId: string
    chatJid: string
    runId?: string
    threadId?: string
    sessionId?: never
  }
}

export type PluginPendingElicitationRequest = {
  requestId: string
  kind: "elicitation"
  presentation: {
    title?: string
    message: string
    options?: PluginInteractionPresentationOption[]
  }
  payload: {
    serverId: string
    serverName?: string
    question: Question
    meta?: AuthoringValue
  }
  delivery: {
    kind: "channel"
    channelId: string
    chatJid: string
    runId?: string
    threadId?: string
    sessionId?: never
  }
  createdAt: string
}

export type PluginChannelInteractionRequest =
  | PluginChannelPendingPermissionRequest
  | PluginPendingElicitationRequest

export type PluginMessagingAssistantContext = {
  name: string
  triggerPatternSource: string
  triggerPatternFlags: string
  ownsOutboundIdentity?: boolean
}

export type PluginUserServiceServiceSpaceBinding = {
  spaceSlug: string
  enabled: boolean
  settings: Readonly<Record<string, AuthoringValue>> | null
  accessRoots: ReadonlyArray<ServiceAccessRoot> | null
}

export type PluginUserServiceServiceBinding = {
  serviceId: string
  runtimeMetadata: Readonly<Record<string, AuthoringValue>>
  spaces: PluginUserServiceServiceSpaceBinding[]
}

export type PluginUserServiceRuntimeContext = {
  pluginId: string
  personId: string
  spaceSlug?: string
  spaces?: ReadonlyArray<PluginSpaceSettings>
  serviceSettings: Record<string, AuthoringValue> | null
  userSettings: Record<string, AuthoringValue> | null
  storage: PluginUserStoragePaths
  logger: PluginLogger
  credentialRefs?: PluginCredentialRefs
  accounts?: PluginAccountsHost
  evidenceSearchHost?: RuntimeEvidenceSearchProviderServiceApi
  messaging: {
    assistant: PluginMessagingAssistantContext
    registerTransport: (input: {
      transport: PluginMessagingTransport
    }) => Promise<PluginTransportRegistration> | PluginTransportRegistration
    deliverIncomingMessage: (
      input: PluginTransportInboundDelivery,
    ) => Promise<void> | void
    updateChatMetadata: (
      input: PluginTransportChatMetadata,
    ) => Promise<void> | void
    subscribeConversationEvents: (input: {
      transportId: string
      listener: (event: PluginConversationEvent) => Promise<void> | void
    }) =>
      | Promise<PluginConversationEventSubscription>
      | PluginConversationEventSubscription
    replyToInteraction: (input: {
      requestId: string
      channelId: string
      chatJid: string
      reply:
        | {
            kind: "permission"
            optionId: string
            message?: string
          }
        | {
            kind: "elicitation"
            decision: "submit" | "decline" | "cancel"
            content?: Record<string, AuthoringValue>
            meta?: AuthoringValue
          }
    }) => Promise<boolean> | boolean
  }
  prompts: {
    submit: (
      input: PluginPromptSubmitInput,
    ) => Promise<PluginPromptSubmitResult> | PluginPromptSubmitResult
  }
  turns: {
    submit: (
      input: PluginTurnInput,
    ) => Promise<PluginTurnResult> | PluginTurnResult
  }
  mcp: {
    callTool: (input: {
      serverId: string
      toolName: string
      args: Record<string, AuthoringValue>
    }) => Promise<Record<string, AuthoringValue> | null>
    sendNotification: (input: PluginMcpNotification) => Promise<void> | void
    subscribeNotifications: (input: {
      serverId: string
      listener: (event: PluginMcpNotification) => Promise<void> | void
    }) =>
      | Promise<{
          serverId: string
          dispose: () => Promise<void> | void
        }>
      | {
          serverId: string
          dispose: () => Promise<void> | void
        }
  }
  services: ReadonlyArray<PluginUserServiceServiceBinding>
}
