export function taskSteeringCommandIdentityPreimage(canonicalInput: string) {
  return {
    namespace: "task-steering-command.v1",
    parts: [canonicalInput] as const,
  }
}

export function taskSteeringReceiptIdentityPreimage(input: {
  readonly taskId: string
  readonly commandKey: string
}) {
  return {
    namespace: "task-steering-receipt.v1",
    parts: [input.taskId, input.commandKey] as const,
  }
}
