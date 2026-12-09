package main

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"unsafe"
)

const (
	landlockCreateRulesetSyscall      = 444
	landlockRestrictSelfSyscall       = 446
	landlockCreateRulesetVersion      = 1
	landlockScopeAbstractUnixSocket   = 1
	landlockAbstractUnixSocketABI     = 6
	processNoNewPrivileges            = 38
	ownSocketsKernelRefusalSentence   = "this computer's Linux kernel has no Landlock scope for abstract Unix sockets (Landlock ABI 6, Linux 6.12 or later), so a command with the direct network could reach other programs' sockets"
	ownSocketsRestrictRefusalSentence = "Landlock refused to keep it from other programs' abstract Unix sockets"
)

type landlockRulesetAttributes struct {
	handledAccessFileSystem uint64
	handledAccessNetwork    uint64
	scoped                  uint64
}

func landlockABI() int {
	version, _, errno := syscall.RawSyscall(landlockCreateRulesetSyscall, 0, 0, landlockCreateRulesetVersion)
	if errno != 0 {
		return 0
	}
	return int(version)
}

func runOwnSockets(arguments []string) int {
	if len(arguments) == 1 && arguments[0] == "--check" {
		if landlockABI() < landlockAbstractUnixSocketABI {
			return ownSocketsRefused(ownSocketsKernelRefusalSentence)
		}
		return 0
	}
	if len(arguments) < 2 || arguments[0] != "--" || !filepath.IsAbs(arguments[1]) {
		fmt.Fprintln(os.Stderr, usage)
		return ownSocketsRefusedCode
	}
	if landlockABI() < landlockAbstractUnixSocketABI {
		return ownSocketsRefused(ownSocketsKernelRefusalSentence)
	}
	runtime.LockOSThread()
	attributes := landlockRulesetAttributes{scoped: landlockScopeAbstractUnixSocket}
	ruleset, _, errno := syscall.RawSyscall(landlockCreateRulesetSyscall, uintptr(unsafe.Pointer(&attributes)), unsafe.Sizeof(attributes), 0)
	if errno != 0 {
		return ownSocketsRefused(ownSocketsRestrictRefusalSentence)
	}
	if _, _, errno := syscall.RawSyscall6(syscall.SYS_PRCTL, processNoNewPrivileges, 1, 0, 0, 0, 0); errno != 0 {
		return ownSocketsRefused(ownSocketsRestrictRefusalSentence)
	}
	if _, _, errno := syscall.RawSyscall(landlockRestrictSelfSyscall, ruleset, 0, 0); errno != 0 {
		return ownSocketsRefused(ownSocketsRestrictRefusalSentence)
	}
	_ = syscall.Close(int(ruleset))
	err := syscall.Exec(arguments[1], arguments[1:], os.Environ())
	return ownSocketsRefused(fmt.Sprintf("%s could not start: %v", arguments[1], err))
}
