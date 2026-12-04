import type { CommandListResult } from "@outer/gate/contracts"
import type { Question } from "@outer/gate/contracts/question"
import type { SdkBoundaryRecord, SdkBoundaryValue } from "./boundary-values.js"

type GatewayInteractionDelivery =
  | {
      kind: "channel"
      channelId: string
      chatJid: string
      runId?: string
      threadId?: string
    }
  | {
      kind: "app"
      runId?: string
      threadId?: string
    }

type GatewayInteractionOptionStyle = "primary" | "secondary" | "danger"

type GatewayInteractionPresentationOption = {
  id: string
  label: string
  description?: string
  style?: GatewayInteractionOptionStyle
}

type GatewayInteractionPresentation = {
  title?: string
  message: string
  options?: GatewayInteractionPresentationOption[]
}

type GatewayPermissionOptionResolution = {
  outcome: "grant" | "reject"
  persist?: "none" | "thread" | "space"
  message?: string
}

export type GatewayPermissionRequest = {
  kind: "permission"
  id: string
  userId: string
  rootId: string
  spaceSlug: string
  createdAt: string
  delivery: GatewayInteractionDelivery
  presentation: GatewayInteractionPresentation
  payload: {
    permission: string
    patterns: Array<string>
    always: Array<string>
    metadata: SdkBoundaryRecord
    optionResolution: Record<string, GatewayPermissionOptionResolution>
    scope?: string
  }
}

export type GatewayMcpElicitationRequest = {
  kind: "elicitation"
  id: string
  userId: string
  rootId: string
  spaceSlug: string
  delivery: GatewayInteractionDelivery
  createdAt: string
  presentation: GatewayInteractionPresentation
  payload: {
    serverId: string
    serverName?: string
    question: Question
    meta?: SdkBoundaryValue
  }
}

export type GatewayInteractionRequest =
  | GatewayPermissionRequest
  | GatewayMcpElicitationRequest

export type GatewayCommandList = CommandListResult
