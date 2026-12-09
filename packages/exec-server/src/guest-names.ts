export const EXEC_SERVER_GUEST_EXECUTABLES = {
  linux: "/usr/sbin/outer-exec-server",
  macos: "/usr/local/sbin/outer-exec-server",
} as const

export type ExecServerGuestPlatform = keyof typeof EXEC_SERVER_GUEST_EXECUTABLES

export const EXEC_WORKSPACE_ROOT_BASE = "/workspace/outer-folders"
