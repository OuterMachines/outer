package main

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
	"syscall"
)

func ownPlacesFolder(socket string) error {
	folder := filepath.Dir(socket)
	var status syscall.Stat_t
	if err := syscall.Lstat(folder, &status); err != nil {
		return fmt.Errorf("its folder %s cannot be read: %w", folder, err)
	}
	if status.Mode&syscall.S_IFMT == syscall.S_IFLNK {
		return fmt.Errorf("its folder %s is a link, not the Gateway's own folder", folder)
	}
	if status.Mode&syscall.S_IFMT != syscall.S_IFDIR {
		return fmt.Errorf("%s is not a folder", folder)
	}
	if owner := uint32(os.Geteuid()); status.Uid != owner {
		return fmt.Errorf("its folder %s belongs to user %d, not to this place's user %d", folder, status.Uid, owner)
	}
	if status.Mode&0o777 != 0o700 {
		return fmt.Errorf("its folder %s is open to others (mode %o), not private to this place's user", folder, status.Mode&0o777)
	}
	return nil
}

func peerIsOwnUser(connection net.Conn) error {
	unix, ok := connection.(*net.UnixConn)
	if !ok {
		return fmt.Errorf("it is not a Unix socket")
	}
	raw, err := unix.SyscallConn()
	if err != nil {
		return err
	}
	var peer uint32
	var read error
	if err := raw.Control(func(descriptor uintptr) {
		peer, read = peerUserID(descriptor)
	}); err != nil {
		return err
	}
	if read != nil {
		return fmt.Errorf("who listens there cannot be read: %w", read)
	}
	if owner := uint32(os.Geteuid()); peer != owner {
		return fmt.Errorf("it is served by user %d, not by this place's user %d", peer, owner)
	}
	return nil
}
