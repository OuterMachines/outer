package visor

import (
	"context"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
)

type guestSocket struct{ *net.UnixListener }

func (socket guestSocket) Accept() (deadlineConnection, error) {
	return socket.AcceptUnix()
}

func validCleanAbsolutePath(value string) bool {
	return filepath.IsAbs(value) && filepath.Clean(value) == value
}

func serveConfiguredGuestListener(runtimeRoot string, state string, extension *Extension, listener connectionListener) error {
	server, err := New(Options{RuntimeRoot: runtimeRoot, EgressStatePath: state, CarryWork: true, Extension: extension})
	if err != nil {
		return err
	}
	defer server.Shutdown()
	server.image = loadGuestImageConfig()
	configureGuest(server)
	if extension != nil && extension.Guest != nil {
		extension.Guest(server)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return serveExecServer(ctx, listener, server, configuration{statePath: state, maxFrameBytes: 1048576, streaming: true})
}

func runGuestSocket(directory, runtimeRoot string, extension *Extension) error {
	if !validCleanAbsolutePath(runtimeRoot) || !validCleanAbsolutePath(directory) {
		return errInvalidConfiguration
	}
	if err := os.Mkdir(directory, 0700); err != nil {
		return err
	}
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: filepath.Join(directory, "exec.sock"), Net: "unix"})
	if err != nil {
		return err
	}
	return serveConfiguredGuestListener(runtimeRoot, filepath.Join(directory, "state"), extension, guestSocket{listener})
}
