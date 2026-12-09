const OUTER_MANAGED_PROCESS_PARENT_PID_ENV = "OUTER_MANAGED_PROCESS_PARENT_PID"

export function managedProcessParentEnv() {
  return {
    [OUTER_MANAGED_PROCESS_PARENT_PID_ENV]: String(process.pid),
  }
}
