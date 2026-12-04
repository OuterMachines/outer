package main

import (
	"fmt"
	"os"
	"os/signal"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

const (
	prSetNoNewPrivs      = 38
	prCapBoundingDrop    = 24
	prCapAmbient         = 47
	prCapAmbientClearAll = 4
	capabilityVersion3   = 0x20080522
	holdReapEvery        = time.Second
)

type capabilityHeader struct {
	version uint32
	pid     int32
}

type capabilityData struct {
	effective   uint32
	permitted   uint32
	inheritable uint32
}

func reapEveryChild() {
	for {
		var status syscall.WaitStatus
		pid, err := syscall.Wait4(-1, &status, syscall.WNOHANG, nil)
		if pid <= 0 || err != nil {
			return
		}
	}
}

func runHold(arguments []string) int {
	if len(arguments) != 0 || os.Getpid() != 1 {
		fmt.Fprintln(os.Stderr, "exec-server: hold runs only as the first process of its own pid namespace")
		return 2
	}
	signal.Ignore()
	children := make(chan os.Signal, 1)
	signal.Notify(children, syscall.SIGCHLD)
	ticker := time.NewTicker(holdReapEvery)
	for {
		select {
		case <-children:
		case <-ticker.C:
		}
		reapEveryChild()
	}
}

func lastCapability() int {
	text, err := os.ReadFile("/proc/sys/kernel/cap_last_cap")
	if err != nil {
		return 63
	}
	last, err := strconv.Atoi(strings.TrimSpace(string(text)))
	if err != nil {
		return 63
	}
	return last
}

func statusField(name string) string {
	text, err := os.ReadFile("/proc/thread-self/status")
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(text), "\n") {
		if value, found := strings.CutPrefix(line, name+":"); found {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func dropEveryCapability() error {
	if _, _, errno := syscall.RawSyscall6(syscall.SYS_PRCTL, prSetNoNewPrivs, 1, 0, 0, 0, 0); errno != 0 {
		return fmt.Errorf("no_new_privs could not be set: %v", errno)
	}
	_, _, _ = syscall.RawSyscall6(syscall.SYS_PRCTL, prCapAmbient, prCapAmbientClearAll, 0, 0, 0, 0)
	for capability := 0; capability <= lastCapability(); capability++ {
		_, _, _ = syscall.RawSyscall6(syscall.SYS_PRCTL, prCapBoundingDrop, uintptr(capability), 0, 0, 0, 0)
	}
	header := capabilityHeader{version: capabilityVersion3}
	data := [2]capabilityData{}
	if _, _, errno := syscall.RawSyscall(syscall.SYS_CAPSET, uintptr(unsafe.Pointer(&header)), uintptr(unsafe.Pointer(&data[0])), 0); errno != 0 {
		return fmt.Errorf("capabilities could not be cleared: %v", errno)
	}
	for _, field := range []string{"CapInh", "CapPrm", "CapEff", "CapAmb"} {
		if value := statusField(field); strings.Trim(value, "0") != "" {
			return fmt.Errorf("%s is still %s", field, value)
		}
	}
	if statusField("NoNewPrivs") != "1" {
		return fmt.Errorf("no_new_privs did not hold")
	}
	return nil
}

func runJoined(arguments []string) int {
	environment := os.Environ()
	for len(arguments) >= 2 && arguments[0] == "--set" && strings.Contains(arguments[1], "=") {
		environment = append(environment, arguments[1])
		arguments = arguments[2:]
	}
	if len(arguments) < 2 || arguments[0] != "--" || !strings.HasPrefix(arguments[1], "/") {
		fmt.Fprintln(os.Stderr, "exec-server: joined takes [--set NAME=VALUE]... -- and an absolute executable")
		return 2
	}
	runtime.LockOSThread()
	if err := dropEveryCapability(); err != nil {
		fmt.Fprintf(os.Stderr, "exec-server: a process joined into a kept sandbox could not give up its privileges: %v\n", err)
		return commandRefusedExitCode
	}
	err := syscall.Exec(arguments[1], arguments[1:], environment)
	fmt.Fprintf(os.Stderr, "exec-server: %s could not start: %v\n", arguments[1], err)
	return hostedCommandUnstarted
}
