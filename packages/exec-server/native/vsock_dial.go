package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"
)

const (
	guestCommandLineMax = 4_096
	pollOutput          = 0x0004
	guestDialArgument   = "outer.dial="
	guestDialHostCID    = 2
	guestCredentialPort = 10243
	guestRekeyReadFor   = 2 * time.Second
	guestBootDialFor    = 2 * time.Minute
	guestBootReadFor    = 10 * time.Second
)

type vsockPlaceTransport struct {
	cid   uint32
	port  uint32
	rekey func(dialCredential)
}

type vsockStream struct {
	file     *os.File
	blocking bool
}

type vsockAddress struct {
	cid  uint32
	port uint32
}

func (address vsockAddress) Network() string { return "vsock" }

func (address vsockAddress) String() string {
	return strconv.FormatUint(uint64(address.cid), 10) + ":" + strconv.FormatUint(uint64(address.port), 10)
}

func guestDialPort() (uint32, bool) {
	file, err := os.Open(guestDialSource)
	if err != nil {
		return 0, false
	}
	defer file.Close()
	buffer := make([]byte, guestCommandLineMax)
	count, _ := file.Read(buffer)
	for _, field := range bytes.Fields(buffer[:count]) {
		value, found := bytes.CutPrefix(field, []byte(guestDialArgument))
		if !found {
			continue
		}
		port, err := strconv.ParseUint(string(value), 10, 32)
		if err != nil || port == 0 {
			return 0, false
		}
		return uint32(port), true
	}
	return 0, false
}

func dialVSOCK(ctx context.Context, cid uint32, port uint32) (net.Conn, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	descriptor, err := openVSOCKSocket()
	if err != nil {
		return nil, &joinUnreachable{reason: "This VM could not make a socket to its host: " + err.Error() + "."}
	}
	if errno := connectVSOCKAndWait(descriptor, cid, port); errno != 0 {
		_ = syscall.Close(descriptor)
		return nil, &joinUnreachable{reason: "This VM's host did not take its connection on port " + strconv.FormatUint(uint64(port), 10) + ": " + errno.Error() + "."}
	}
	if err := syscall.SetNonblock(descriptor, vsockDialPollable); err != nil {
		_ = syscall.Close(descriptor)
		return nil, &joinUnreachable{reason: "This VM could not use its connection to its host: " + err.Error() + "."}
	}
	file := os.NewFile(uintptr(descriptor), "outer-exec-server-vsock-dial")
	if file == nil {
		_ = syscall.Close(descriptor)
		return nil, &joinUnreachable{reason: "This VM could not use its connection to its host."}
	}
	return &vsockStream{file: file, blocking: !vsockDialPollable}, nil
}

func connectVSOCKAndWait(descriptor int, cid uint32, port uint32) syscall.Errno {
	errno := connectVSOCK(descriptor, cid, port)
	if errno == 0 {
		return 0
	}
	if errno != syscall.EINPROGRESS && errno != syscall.EINTR && errno != syscall.EALREADY {
		return errno
	}
	for {
		descriptors := []pollDescriptor{{fd: int32(descriptor), events: pollOutput}}
		pollErr := pollVSOCK(descriptors)
		if pollErr == syscall.EINTR || pollErr == syscall.EAGAIN {
			continue
		}
		if pollErr != 0 {
			return pollErr
		}
		if descriptors[0].revents&(pollOutput|pollError|pollHangup|pollInvalid) != 0 {
			break
		}
	}
	pending, err := syscall.GetsockoptInt(descriptor, syscall.SOL_SOCKET, syscall.SO_ERROR)
	if err != nil {
		return syscall.EBADF
	}
	return syscall.Errno(pending)
}

func (stream *vsockStream) Read(destination []byte) (int, error) {
	count, err := stream.file.Read(destination)
	return count, stream.timedOut(err)
}

func (stream *vsockStream) Write(source []byte) (int, error) {
	count, err := stream.file.Write(source)
	return count, stream.timedOut(err)
}

func (stream *vsockStream) timedOut(err error) error {
	if stream.blocking && errors.Is(err, syscall.EAGAIN) {
		return os.ErrDeadlineExceeded
	}
	return err
}

func (stream *vsockStream) Close() error {
	_ = stream.shutdown(syscall.SHUT_RDWR)
	return stream.file.Close()
}

func (stream *vsockStream) CloseWrite() error {
	return stream.shutdown(syscall.SHUT_WR)
}

func (stream *vsockStream) shutdown(how int) error {
	raw, err := stream.file.SyscallConn()
	if err != nil {
		return err
	}
	var shutdownErr error
	if err := raw.Control(func(fd uintptr) { shutdownErr = syscall.Shutdown(int(fd), how) }); err != nil {
		return err
	}
	return shutdownErr
}

func (stream *vsockStream) LocalAddr() net.Addr { return vsockAddress{} }

func (stream *vsockStream) RemoteAddr() net.Addr { return vsockAddress{cid: guestDialHostCID} }

func (stream *vsockStream) SetDeadline(deadline time.Time) error {
	if stream.blocking {
		return stream.timeouts(deadline, syscall.SO_RCVTIMEO, syscall.SO_SNDTIMEO)
	}
	return stream.file.SetDeadline(deadline)
}

func (stream *vsockStream) SetReadDeadline(deadline time.Time) error {
	if stream.blocking {
		return stream.timeouts(deadline, syscall.SO_RCVTIMEO)
	}
	return stream.file.SetReadDeadline(deadline)
}

func (stream *vsockStream) SetWriteDeadline(deadline time.Time) error {
	if stream.blocking {
		return stream.timeouts(deadline, syscall.SO_SNDTIMEO)
	}
	return stream.file.SetWriteDeadline(deadline)
}

func (stream *vsockStream) timeouts(deadline time.Time, options ...int) error {
	var timeout syscall.Timeval
	if !deadline.IsZero() {
		remaining := time.Until(deadline)
		if remaining <= 0 {
			remaining = time.Microsecond
		}
		timeout = syscall.NsecToTimeval(remaining.Nanoseconds())
	}
	raw, err := stream.file.SyscallConn()
	if err != nil {
		return err
	}
	var setErr error
	if err := raw.Control(func(fd uintptr) {
		for _, option := range options {
			if setErr == nil {
				setErr = syscall.SetsockoptTimeval(int(fd), syscall.SOL_SOCKET, option, &timeout)
			}
		}
	}); err != nil {
		return err
	}
	return setErr
}

func (transport vsockPlaceTransport) control(ctx context.Context) (net.Conn, error) {
	if transport.rekey != nil {
		if credential, handed := offeredCredential(ctx, transport.cid, guestRekeyReadFor); handed {
			transport.rekey(credential)
		}
	}
	return dialVSOCK(ctx, transport.cid, transport.port)
}

func offeredCredential(ctx context.Context, cid uint32, readFor time.Duration) (dialCredential, bool) {
	connection, err := dialVSOCK(ctx, cid, guestCredentialPort)
	if err != nil {
		return dialCredential{}, false
	}
	defer connection.Close()
	_ = connection.SetReadDeadline(time.Now().Add(readFor))
	credential, err := readDialCredential(connection)
	return credential, err == nil
}

func (server *execServer) forgetFence() {
	server.mu.Lock()
	defer server.mu.Unlock()
	server.current = nil
}

func (transport vsockPlaceTransport) stream(ctx context.Context, preamble map[string]string) (net.Conn, error) {
	connection, err := dialVSOCK(ctx, transport.cid, transport.port)
	if err != nil {
		return nil, err
	}
	if err := writeJoinFrame(connection, preamble); err != nil {
		_ = connection.Close()
		return nil, err
	}
	return connection, nil
}

func receiveBootCredential(ctx context.Context, cid uint32) (dialCredential, error) {
	deadline := time.Now().Add(guestBootDialFor)
	for {
		if credential, handed := offeredCredential(ctx, cid, guestBootReadFor); handed {
			return credential, nil
		}
		if ctx.Err() != nil {
			return dialCredential{}, ctx.Err()
		}
		if time.Now().After(deadline) {
			return dialCredential{}, &joinUnreachable{reason: "This VM's host handed it no credential within " + guestBootDialFor.String() + ", so it cannot speak for itself."}
		}
		select {
		case <-ctx.Done():
			return dialCredential{}, ctx.Err()
		case <-time.After(dialRetryEvery):
		}
	}
}

func runVsockDial(config configuration, port uint32) error {
	server, err := newExecServer(heldFenceStore{}, &resourceAccount{})
	if err != nil {
		return err
	}
	configureGuest(server)
	if err := growRootFilesystem(); err != nil {
		fmt.Fprintf(os.Stderr, "exec-server:grow-root-filesystem:%v\n", err)
	}
	if err := linkGuestExecutable(); err != nil {
		fmt.Fprintf(os.Stderr, "exec-server:guest-executable-link:%v\n", err)
	}
	build := newExecServerBuild()
	go build.digestSelf()
	server.build = build
	server.runtime.root = config.statePath + ".runtime"
	server.runtime.attached = config.attachedRoot
	server.egress.trust = execEgressTrust(config.statePath)
	server.carryWork = true
	defer server.egress.close()
	defer server.ports.close()
	defer server.workspaces.closeDeferred()
	defer server.runtime.shutdown()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	credential, err := receiveBootCredential(ctx, guestDialHostCID)
	if err != nil {
		return err
	}
	session := &joinSession{
		refillsSpares: true,
		listener:      newJoinStreamListener(),
		server:        server,
		streams:       map[*joinedStream]struct{}{},
		identity:      joinIdentity{instanceID: credential.InstanceID, credential: credential.Credential},
	}
	session.transport = vsockPlaceTransport{cid: guestDialHostCID, port: port, rekey: func(next dialCredential) {
		if next.InstanceID == session.identity.instanceID {
			return
		}
		fmt.Fprintf(os.Stderr, "outer-exec-server vsock: this VM was started again from saved memory, so it speaks as %s from now on.\n", next.InstanceID)
		server.forgetFence()
		session.epoch = 0
		session.identity = joinIdentity{instanceID: next.InstanceID, credential: next.Credential}
	}}
	joined := joinConfiguration{reconnectFor: joinReconnectDefault, retryFirst: dialRetryEvery, retryMost: dialRetryEvery}
	connection, err := session.reconnect(ctx, joined, server.workspaces.root)
	if err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "outer-exec-server vsock: connected to the Gateway as %s\n", credential.InstanceID)
	served := make(chan error, 1)
	go func() {
		served <- serveExecServer(ctx, session.listener, server, config)
	}()
	ended := session.run(ctx, connection, joined, server.workspaces.root)
	_ = session.listener.Close()
	session.beginControl()
	stop()
	<-served
	var released *joinReleased
	if errors.As(ended, &released) {
		fmt.Fprintln(os.Stderr, "outer-exec-server vsock: stopped by the Gateway: "+released.reason+"; its work ended and this VM powers off.")
		endGuest()
		return nil
	}
	if ended != nil {
		fmt.Fprintln(os.Stderr, "outer-exec-server vsock: "+ended.Error()+"; its work ended and this VM powers off.")
	}
	endGuest()
	return ended
}
