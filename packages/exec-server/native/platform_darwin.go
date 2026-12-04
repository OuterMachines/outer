package main

import (
	"syscall"
	"time"
)

func configurePlatform(server *execServer) {}

func configureGuest(server *execServer) {
	server.flush = func() error {
		syscall.Sync()
		return nil
	}
	server.setClock = func(host time.Time) error {
		value := syscall.NsecToTimeval(host.UnixNano())
		return syscall.Settimeofday(&value)
	}
}

func growRootFilesystem() error {
	return nil
}
