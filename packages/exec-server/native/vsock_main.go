package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strconv"
)

func runVsock(arguments []string) error {
	if runtime.GOARCH != "arm64" && runtime.GOARCH != "amd64" {
		return errInvalidConfiguration
	}
	config, err := parseConfiguration(arguments)
	if err != nil {
		return err
	}
	port, dials := guestDialPort()
	if !dials {
		return &joinUnreachable{reason: "This VM's host named no port to dial, so its exec server cannot reach the Gateway."}
	}
	return runVsockDial(config, port)
}

var wordsEveryBuiltGuestLauncherPasses = map[string]bool{"--cid": true, "--port": true, "--fence-scope": true}

func parseConfiguration(arguments []string) (configuration, error) {
	if len(arguments) < 5 || len(arguments)%2 == 0 {
		return configuration{}, errInvalidConfiguration
	}
	values := map[string]string{}
	for index := 1; index < len(arguments); index += 2 {
		name, value := arguments[index], arguments[index+1]
		if _, seen := values[name]; seen || value == "" {
			return configuration{}, errInvalidConfiguration
		}
		switch {
		case wordsEveryBuiltGuestLauncherPasses[name]:
		case name == "--state-path" || name == "--max-frame-bytes":
		case name == "--attached-root" && filepath.IsAbs(value) && filepath.Clean(value) == value:
		default:
			return configuration{}, errInvalidConfiguration
		}
		values[name] = value
	}
	statePath, named := values["--state-path"]
	if !named {
		return configuration{}, errInvalidConfiguration
	}
	maximum, err := strconv.ParseUint(values["--max-frame-bytes"], 10, 32)
	if err != nil || maximum < 64 || maximum > 1_048_576 {
		return configuration{}, errInvalidConfiguration
	}
	return configuration{
		statePath:     statePath,
		maxFrameBytes: uint32(maximum),
		attachedRoot:  values["--attached-root"],
		streaming:     true,
	}, nil
}

func linkGuestExecutable() error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if current, err := os.Readlink(guestExecutablePath); err == nil && current == self {
		return nil
	}
	staged := guestExecutablePath + ".attached"
	_ = os.Remove(staged)
	if err := os.Symlink(self, staged); err != nil {
		return err
	}
	return os.Rename(staged, guestExecutablePath)
}
