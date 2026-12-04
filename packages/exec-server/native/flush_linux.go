package main

import (
	"syscall"
	"time"
)

func flushGuestWrites() error {
	syscall.Sync()
	return nil
}

func setGuestClock(host time.Time) error {
	value := syscall.NsecToTimeval(host.UnixNano())
	return syscall.Settimeofday(&value)
}

func configurePlatform(server *execServer) {
	server.flush = flushGuestWrites
	server.setClock = setGuestClock
}

func configureGuest(server *execServer) {
	configurePlatform(server)
}
