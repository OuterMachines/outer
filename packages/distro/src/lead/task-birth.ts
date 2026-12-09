import { leadDigest } from "@outer/gate/contracts/lead"

export const taskBirthStamp = (taskId: string, computerId: string) =>
  leadDigest(JSON.stringify({ birth: taskId, computer: computerId }))
