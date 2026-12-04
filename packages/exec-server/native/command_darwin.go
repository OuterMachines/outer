package main

import (
	"context"
	"net"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

const (
	localSocketOptionLevel = 0
	localPeerProcessID     = 0x002
)

func peerProcessID(connection *net.UnixConn) (int, error) {
	raw, err := connection.SyscallConn()
	if err != nil {
		return 0, err
	}
	processID := 0
	var optionErr error
	if err := raw.Control(func(descriptor uintptr) {
		processID, optionErr = syscall.GetsockoptInt(int(descriptor), localSocketOptionLevel, localPeerProcessID)
	}); err != nil {
		return 0, err
	}
	if optionErr != nil || processID <= 1 {
		return 0, errCommandRefused
	}
	return processID, nil
}

func parentProcessIDs() (map[int]int, error) {
	command := exec.Command("/bin/ps", "-axo", "pid=,ppid=")
	command.Env = []string{"PATH=/usr/bin:/bin:/usr/sbin:/sbin", "LANG=C"}
	output, err := command.Output()
	if err != nil {
		return nil, errCommandRefused
	}
	parents := map[int]int{}
	for _, line := range strings.Split(string(output), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 2 {
			continue
		}
		processID, processErr := strconv.Atoi(fields[0])
		parentID, parentErr := strconv.Atoi(fields[1])
		if processErr == nil && parentErr == nil {
			parents[processID] = parentID
		}
	}
	return parents, nil
}

func startCommandsIn(ctx context.Context, server *execServer, folder string) error {
	return server.listenForCommands(ctx, filepath.Join(folder, "c"))
}
