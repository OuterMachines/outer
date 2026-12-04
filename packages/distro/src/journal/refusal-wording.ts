const CLOSED_TASK = /^Task \S+ is closed\.?$/u
const LEADING_CODE = /^(?:Error:\s*|[a-z][a-z0-9_]*:\s+)+/u

export function accessRevokedSentence(ownerName: string | undefined) {
  return ownerName === undefined
    ? "The owner of this Space turned off your access."
    : `${ownerName} turned off your access to this Space.`
}

export function notAcceptingSentence(computerName: string | undefined) {
  return computerName === undefined
    ? "The computer that has this Task isn't accepting messages."
    : `${computerName} isn't accepting messages.`
}

export function holderRefusalSentence(message: string) {
  const plain = message.trim().replace(LEADING_CODE, "")
  if (CLOSED_TASK.test(plain)) return "This Task has ended."
  return plain.length === 0 ? message : plain
}
