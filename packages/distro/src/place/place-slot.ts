export const TASK_PLACE_SLOT_SEPARATOR = ".place."

export function taskPlaceSlot(taskId: string, placeId: string) {
  return `${taskId}${TASK_PLACE_SLOT_SEPARATOR}${placeId}`
}

export function vmPlaceSlot(vm: string, placeId: string, taskId: string) {
  return taskPlaceSlot(taskId, `${placeId}:${vm}`)
}

export function taskOfPlaceSlot(slot: string) {
  const at = slot.indexOf(TASK_PLACE_SLOT_SEPARATOR)
  return at < 0
    ? null
    : {
        taskId: slot.slice(0, at),
        placeId: slot.slice(at + TASK_PLACE_SLOT_SEPARATOR.length),
      }
}
