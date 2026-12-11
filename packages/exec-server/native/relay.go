package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"time"
)

const (
	relayMaximumListeners   = 16
	relayHeldMost           = 64
	relayHoldFor            = 5 * time.Minute
	relaySweepEvery         = time.Second
	relayCapability         = "relay"
	relayHandoverCapability = "relay-handover"
	relayHandoverNonceMost  = 128
	relayHandoverWait       = 5 * time.Second
)

var errRelayRefused = errors.New("relay_refused")

type relayListener struct {
	id        string
	network   string
	address   string
	port      int
	socket    *os.File
	accepting net.Listener
}

type heldRelay struct {
	relayID    string
	connection net.Conn
	until      time.Time
}

type placeRelays struct {
	mu        sync.Mutex
	listeners map[string]*relayListener
	held      []heldRelay
	connected bool
	closed    bool
	dial      func(ctx context.Context, relayID string) (net.Conn, error)
	ctx       context.Context
	sweeping  sync.Once
	handovers string
}

func newPlaceRelays(ctx context.Context, dial func(ctx context.Context, relayID string) (net.Conn, error), handovers string) *placeRelays {
	return &placeRelays{listeners: map[string]*relayListener{}, dial: dial, ctx: ctx, handovers: handovers}
}

func (relays *placeRelays) listen(relayID string, network string, address string) (int, error) {
	if relayID == "" || len(relayID) > 128 {
		return 0, errRelayRefused
	}
	relays.mu.Lock()
	if relays.closed {
		relays.mu.Unlock()
		return 0, errRelayRefused
	}
	if existing, present := relays.listeners[relayID]; present {
		relays.mu.Unlock()
		if existing.network != network || existing.address != address {
			return 0, errRelayRefused
		}
		return existing.port, nil
	}
	if len(relays.listeners) >= relayMaximumListeners {
		relays.mu.Unlock()
		return 0, errRelayRefused
	}
	relays.mu.Unlock()
	var listener net.Listener
	var err error
	switch network {
	case "tcp":
		port, parsed := strconv.Atoi(address)
		if parsed != nil || port < 1024 || port > 65_535 {
			return 0, errRelayRefused
		}
		listener, err = net.Listen("tcp4", "127.0.0.1:"+strconv.Itoa(port))
	case "unix":
		if !filepath.IsAbs(address) || filepath.Clean(address) != address {
			return 0, errRelayRefused
		}
		if status, statErr := os.Lstat(address); statErr == nil {
			if status.Mode()&os.ModeSocket == 0 {
				return 0, errRelayRefused
			}
			_ = os.Remove(address)
		}
		listener, err = net.Listen("unix", address)
		if err == nil {
			_ = os.Chmod(address, 0o600)
		}
	default:
		return 0, errRelayRefused
	}
	if err != nil {
		return 0, err
	}
	socket, err := listeningSocket(listener)
	if err != nil {
		_ = listener.Close()
		return 0, err
	}
	relays.mu.Lock()
	if relays.closed {
		relays.mu.Unlock()
		_ = listener.Close()
		_ = socket.Close()
		return 0, errRelayRefused
	}
	if existing, present := relays.listeners[relayID]; present {
		relays.mu.Unlock()
		_ = listener.Close()
		_ = socket.Close()
		if existing.network != network || existing.address != address {
			return 0, errRelayRefused
		}
		return existing.port, nil
	}
	if len(relays.listeners) >= relayMaximumListeners {
		relays.mu.Unlock()
		_ = listener.Close()
		_ = socket.Close()
		return 0, errRelayRefused
	}
	relays.listeners[relayID] = &relayListener{id: relayID, network: network, address: address, port: relayPort(listener), socket: socket, accepting: listener}
	relays.mu.Unlock()
	relays.sweeping.Do(func() { go relays.sweep() })
	go relays.accept(relayID, listener)
	return relayPort(listener), nil
}

func listeningSocket(listener net.Listener) (*os.File, error) {
	switch typed := listener.(type) {
	case *net.TCPListener:
		return typed.File()
	case *net.UnixListener:
		typed.SetUnlinkOnClose(false)
		return typed.File()
	}
	return nil, errRelayRefused
}

func (relays *placeRelays) handOver(relayID string, nonce string, socketPath string) error {
	if nonce == "" || len(nonce) > relayHandoverNonceMost || relays.handovers == "" || filepath.Clean(socketPath) != socketPath || filepath.Dir(socketPath) != relays.handovers {
		return errRelayRefused
	}
	relays.mu.Lock()
	existing, present := relays.listeners[relayID]
	if !present || relays.closed || !relays.connected {
		relays.mu.Unlock()
		return errRelayRefused
	}
	accepting := existing.accepting
	existing.accepting = nil
	relays.mu.Unlock()
	if accepting != nil {
		_ = accepting.Close()
	}
	if err := sendListeningSocket(relays.ctx, socketPath, nonce, existing.socket); err != nil {
		relays.acceptOn(relayID, "its listener could not be handed to the Gateway")
		return err
	}
	return nil
}

func sendListeningSocket(ctx context.Context, socketPath string, nonce string, socket *os.File) error {
	attempt, cancel := context.WithTimeout(ctx, relayHandoverWait)
	defer cancel()
	connection, err := dialOwnSocket(attempt, socketPath)
	if err != nil {
		return err
	}
	defer connection.Close()
	unix, ok := connection.(*net.UnixConn)
	if !ok {
		return errRelayRefused
	}
	_ = unix.SetWriteDeadline(time.Now().Add(relayHandoverWait))
	raw, err := socket.SyscallConn()
	if err != nil {
		return err
	}
	var sent error
	if err := raw.Control(func(descriptor uintptr) {
		_, _, sent = unix.WriteMsgUnix([]byte(nonce), syscall.UnixRights(int(descriptor)), nil)
	}); err != nil {
		return err
	}
	return sent
}

func (relays *placeRelays) acceptOn(relayID string, why string) {
	relays.mu.Lock()
	existing, present := relays.listeners[relayID]
	if !present || relays.closed || existing.accepting != nil {
		relays.mu.Unlock()
		return
	}
	listener, err := net.FileListener(existing.socket)
	if err != nil {
		relays.mu.Unlock()
		fmt.Fprintf(os.Stderr, "outer-exec-server: the place could not listen for its commands again on %s: %v\n", existing.address, err)
		return
	}
	existing.accepting = listener
	relays.mu.Unlock()
	fmt.Fprintf(os.Stderr, "outer-exec-server: the place accepts its commands' connections on %s itself again: %s.\n", existing.address, why)
	go relays.accept(relayID, listener)
}

func relayPort(listener net.Listener) int {
	if address, ok := listener.Addr().(*net.TCPAddr); ok {
		return address.Port
	}
	return 0
}

func (relays *placeRelays) unlisten(relayID string) {
	relays.mu.Lock()
	existing, present := relays.listeners[relayID]
	delete(relays.listeners, relayID)
	kept := relays.held[:0]
	var dropped []net.Conn
	for _, held := range relays.held {
		if held.relayID == relayID {
			dropped = append(dropped, held.connection)
			continue
		}
		kept = append(kept, held)
	}
	relays.held = kept
	relays.mu.Unlock()
	if present {
		existing.close()
	}
	for _, connection := range dropped {
		_ = connection.Close()
	}
}

func (relays *placeRelays) accept(relayID string, listener net.Listener) {
	for {
		connection, err := listener.Accept()
		if err != nil {
			return
		}
		relays.mu.Lock()
		connected := relays.connected
		relays.mu.Unlock()
		if connected {
			go relays.carry(relayID, connection, time.Now().Add(relayHoldFor))
			continue
		}
		relays.hold(relayID, connection, time.Now().Add(relayHoldFor))
	}
}

func (relays *placeRelays) hold(relayID string, connection net.Conn, until time.Time) {
	relays.mu.Lock()
	if relays.closed || len(relays.held) >= relayHeldMost || !time.Now().Before(until) {
		relays.mu.Unlock()
		_ = connection.Close()
		return
	}
	if relays.connected {
		relays.mu.Unlock()
		go relays.carry(relayID, connection, until)
		return
	}
	relays.held = append(relays.held, heldRelay{relayID: relayID, connection: connection, until: until})
	relays.mu.Unlock()
}

const (
	relayCarryMaxAttempts     = 8
	relayCarryInitialBackoff  = 100 * time.Millisecond
	relayCarryMaximumBackoff  = 2 * time.Second
)

func (relays *placeRelays) carry(relayID string, connection net.Conn, until time.Time) {
	backoff := relayCarryInitialBackoff
	for attempt := 0; attempt < relayCarryMaxAttempts; attempt++ {
		if relays.ctx.Err() != nil || !time.Now().Before(until) {
			_ = connection.Close()
			return
		}
		gateway, err := relays.dial(relays.ctx, relayID)
		if err == nil {
			pipeRelay(connection, gateway)
			return
		}
		relays.mu.Lock()
		closed := relays.closed
		connected := relays.connected
		relays.mu.Unlock()
		if closed || relays.ctx.Err() != nil {
			_ = connection.Close()
			return
		}
		if !connected {
			relays.hold(relayID, connection, until)
			return
		}
		remaining := time.Until(until)
		if remaining <= 0 {
			_ = connection.Close()
			return
		}
		wait := backoff
		if wait > remaining {
			wait = remaining
		}
		timer := time.NewTimer(wait)
		select {
		case <-relays.ctx.Done():
			timer.Stop()
			_ = connection.Close()
			return
		case <-timer.C:
		}
		backoff *= 2
		if backoff > relayCarryMaximumBackoff {
			backoff = relayCarryMaximumBackoff
		}
	}
	_ = connection.Close()
}

func (relays *placeRelays) setConnected(connected bool) {
	relays.mu.Lock()
	relays.connected = connected
	var released []heldRelay
	var handedOver []string
	if connected {
		released = relays.held
		relays.held = nil
	} else {
		for relayID, existing := range relays.listeners {
			if existing.accepting == nil {
				handedOver = append(handedOver, relayID)
			}
		}
	}
	relays.mu.Unlock()
	for _, relayID := range handedOver {
		relays.acceptOn(relayID, "the Gateway left")
	}
	for _, held := range released {
		go relays.carry(held.relayID, held.connection, held.until)
	}
}

func (relays *placeRelays) sweep() {
	ticker := time.NewTicker(relaySweepEvery)
	defer ticker.Stop()
	for {
		select {
		case <-relays.ctx.Done():
			return
		case now := <-ticker.C:
			relays.mu.Lock()
			if relays.closed {
				relays.mu.Unlock()
				return
			}
			kept := relays.held[:0]
			var expired []net.Conn
			for _, held := range relays.held {
				if now.Before(held.until) {
					kept = append(kept, held)
					continue
				}
				expired = append(expired, held.connection)
			}
			relays.held = kept
			relays.mu.Unlock()
			for _, connection := range expired {
				_ = connection.Close()
			}
			if len(expired) > 0 {
				fmt.Fprintf(os.Stderr, "outer-exec-server: %d connection(s) waited %s for the Gateway and were closed.\n", len(expired), relayHoldFor)
			}
		}
	}
}

func (relays *placeRelays) close() {
	relays.mu.Lock()
	relays.closed = true
	listeners := relays.listeners
	relays.listeners = map[string]*relayListener{}
	held := relays.held
	relays.held = nil
	relays.mu.Unlock()
	for _, existing := range listeners {
		existing.close()
	}
	for _, entry := range held {
		_ = entry.connection.Close()
	}
}

func (existing *relayListener) close() {
	if existing.accepting != nil {
		_ = existing.accepting.Close()
	}
	_ = existing.socket.Close()
	if existing.network == "unix" {
		_ = os.Remove(existing.address)
	}
}

type halfCloser interface {
	CloseWrite() error
}

func pipeRelay(left net.Conn, right net.Conn) {
	var done sync.WaitGroup
	done.Add(2)
	copyHalf := func(to net.Conn, from net.Conn) {
		defer done.Done()
		_, err := io.Copy(to, from)
		if closer, ok := to.(halfCloser); ok && err == nil {
			_ = closer.CloseWrite()
			return
		}
		_ = to.Close()
		_ = from.Close()
	}
	go copyHalf(right, left)
	go copyHalf(left, right)
	done.Wait()
	_ = left.Close()
	_ = right.Close()
}
