export const CHANNEL_CARD_COMMAND = "request.channel_card"

export function channelCardCommandId(requestTaskId: string) {
  return `${CHANNEL_CARD_COMMAND}:${encodeURIComponent(requestTaskId)}`
}

export function shownChannelCardCommandId(requestTaskId: string) {
  return `${channelCardCommandId(requestTaskId)}:shown`
}
