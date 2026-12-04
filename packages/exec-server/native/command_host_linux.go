package main

import (
	"errors"
	"syscall"
)

func sandboxHoldsOnlyThis() bool {
	return errors.Is(syscall.Kill(-1, 0), syscall.ESRCH)
}

func endSandbox() {
	_ = syscall.Kill(-1, syscall.SIGKILL)
}

func endAbandonedGroups([]int) {}
