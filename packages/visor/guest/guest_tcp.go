package visor

import (
	"errors"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

const defaultTCPStateRoot = "/run/outer"

type guestTCP struct{ *net.TCPListener }

func (socket guestTCP) Accept() (deadlineConnection, error) {
	connection, err := socket.AcceptTCP()
	if err != nil {
		return nil, err
	}
	_ = connection.SetNoDelay(true)
	return connection, nil
}

func validateGuestTCPAddress(address string) (*net.TCPAddr, error) {
	host, portText, err := net.SplitHostPort(address)
	if err != nil || host == "" || strings.TrimSpace(host) != host {
		return nil, errInvalidConfiguration
	}
	port, err := strconv.Atoi(portText)
	if err != nil || port <= 0 || port > 65535 {
		return nil, errInvalidConfiguration
	}
	resolved, err := net.ResolveTCPAddr("tcp", address)
	if err != nil || resolved.Port <= 0 {
		return nil, errInvalidConfiguration
	}
	return resolved, nil
}

func ensurePrivateTCPStateRoot(root string) bool {
	if err := os.MkdirAll(root, 0o700); err != nil {
		if os.IsPermission(err) || errors.Is(err, syscall.EROFS) {
			return false
		}
		return false
	}
	info, err := os.Lstat(root)
	if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return false
	}
	if err := os.Chmod(root, 0o700); err != nil {
		return false
	}
	return true
}

func createTCPStateDirectory() (string, error) {
	if ensurePrivateTCPStateRoot(defaultTCPStateRoot) {
		return os.MkdirTemp(defaultTCPStateRoot, "tcp-*")
	}
	return os.MkdirTemp("", "outer-exec-server-tcp-*")
}

func runGuestTCP(address, runtimeRoot string, extension *Extension) error {
	if !validCleanAbsolutePath(runtimeRoot) {
		return errInvalidConfiguration
	}
	resolved, err := validateGuestTCPAddress(address)
	if err != nil {
		return err
	}
	directory, err := createTCPStateDirectory()
	if err != nil {
		return errPrivateState
	}
	defer os.RemoveAll(directory)
	listener, err := net.ListenTCP("tcp", resolved)
	if err != nil {
		return err
	}
	return serveConfiguredGuestListener(runtimeRoot, filepath.Join(directory, "state"), extension, guestTCP{listener})
}
