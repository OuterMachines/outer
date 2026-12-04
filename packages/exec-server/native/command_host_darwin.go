package main

import "syscall"

const everyProcess = ^uintptr(0)

func sandboxHoldsOnlyThis() bool {
	_, _, errno := syscall.RawSyscall(syscall.SYS_KILL, everyProcess, 0, 0)
	return errno == syscall.ESRCH
}

func endSandbox() {
	_, _, _ = syscall.RawSyscall(syscall.SYS_KILL, everyProcess, uintptr(syscall.SIGKILL), 0)
}

func endAbandonedGroups(groups []int) {
	for _, group := range groups {
		if group > 1 {
			_ = syscall.Kill(-group, syscall.SIGKILL)
		}
	}
}
