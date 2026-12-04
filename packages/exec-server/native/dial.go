package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

const (
	dialCredentialBytes = 4_096
	dialRetryEvery      = 200 * time.Millisecond
)

type dialConfiguration struct {
	socket        string
	statePath     string
	maxFrameBytes uint32
	reconnectFor  time.Duration
	log           string
}

type dialCredential struct {
	InstanceID string `json:"instanceId"`
	Credential string `json:"credential"`
}

type unixPlaceTransport struct {
	socket string
}

func (transport unixPlaceTransport) dial(ctx context.Context) (net.Conn, error) {
	return dialOwnSocket(ctx, transport.socket)
}

func dialOwnSocket(ctx context.Context, socket string) (net.Conn, error) {
	if err := ownPlacesFolder(socket); err != nil {
		return nil, &joinUnreachable{reason: "The Gateway's socket " + socket + " is not where this computer's Gateway listens: " + err.Error() + ", so this place sends it nothing."}
	}
	attempt, cancel := context.WithTimeout(ctx, joinDialTimeout)
	defer cancel()
	var dialer net.Dialer
	connection, err := dialer.DialContext(attempt, "unix", socket)
	if err != nil {
		return nil, &joinUnreachable{reason: "The Gateway's socket " + socket + " could not be reached: " + describeDialFailure(err)}
	}
	if err := peerIsOwnUser(connection); err != nil {
		_ = connection.Close()
		return nil, &joinUnreachable{reason: "The socket " + socket + " is not this computer's Gateway: " + err.Error() + ", so this place sends it nothing."}
	}
	return connection, nil
}

func (transport unixPlaceTransport) control(ctx context.Context) (net.Conn, error) {
	return transport.dial(ctx)
}

func (transport unixPlaceTransport) stream(ctx context.Context, preamble map[string]string) (net.Conn, error) {
	connection, err := transport.dial(ctx)
	if err != nil {
		return nil, err
	}
	if err := writeJoinFrame(connection, preamble); err != nil {
		_ = connection.Close()
		return nil, err
	}
	return connection, nil
}

func parseDialConfiguration(arguments []string) (dialConfiguration, error) {
	config := dialConfiguration{reconnectFor: joinReconnectDefault, maxFrameBytes: 1_048_576}
	for index := 0; index < len(arguments); index++ {
		argument := arguments[index]
		if index+1 >= len(arguments) {
			return config, errInvalidConfiguration
		}
		index++
		value := arguments[index]
		switch argument {
		case "--socket":
			config.socket = value
		case "--state-path":
			config.statePath = value
		case "--max-frame-bytes":
			maximum, err := strconv.ParseUint(value, 10, 32)
			if err != nil || maximum < 65_536 || maximum > 1_048_576 {
				return config, errInvalidConfiguration
			}
			config.maxFrameBytes = uint32(maximum)
		case "--log":
			config.log = value
		case "--reconnect-for":
			duration, err := time.ParseDuration(value)
			if err != nil || duration < 0 {
				return config, errInvalidConfiguration
			}
			config.reconnectFor = duration
		default:
			return config, errInvalidConfiguration
		}
	}
	if !filepath.IsAbs(config.socket) || !filepath.IsAbs(config.statePath) || filepath.Clean(config.statePath) != config.statePath || (config.log != "" && !filepath.IsAbs(config.log)) {
		return config, errInvalidConfiguration
	}
	return config, nil
}

func readDialCredential(input io.Reader) (dialCredential, error) {
	line, err := bufio.NewReaderSize(io.LimitReader(input, dialCredentialBytes), dialCredentialBytes).ReadBytes('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return dialCredential{}, errMissingFence
	}
	var credential dialCredential
	if json.Unmarshal(line, &credential) != nil || credential.InstanceID == "" || credential.Credential == "" {
		return dialCredential{}, errMissingFence
	}
	return credential, nil
}

func runDial(arguments []string) int {
	config, err := parseDialConfiguration(arguments)
	if err != nil {
		fmt.Fprintln(os.Stderr, "outer-exec-server dial: usage: dial --socket <path> --state-path <absolute-path> [--max-frame-bytes <bytes>] [--reconnect-for <duration>] [--log <absolute-path>]")
		return 2
	}
	if config.log != "" {
		logFile, err := os.OpenFile(config.log, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600)
		if err != nil {
			fmt.Fprintln(os.Stderr, "outer-exec-server dial: its log "+config.log+" could not be opened.")
			return 2
		}
		err = replaceDescriptor(int(logFile.Fd()), int(os.Stderr.Fd()))
		_ = logFile.Close()
		if err != nil {
			fmt.Fprintln(os.Stderr, "outer-exec-server dial: its log "+config.log+" could not take its error output.")
			return 2
		}
	}
	credential, err := readDialCredential(os.Stdin)
	if err != nil {
		fmt.Fprintln(os.Stderr, "outer-exec-server dial: the Gateway handed over no credential on stdin, so this place cannot speak for itself.")
		return 2
	}
	_ = os.Stdin.Close()
	fillStandardDescriptors()
	signal.Ignore(syscall.SIGHUP)
	ended := serveDial(config, credential)
	var released *joinReleased
	var refusal *joinRefusal
	var unreachable *joinUnreachable
	switch {
	case ended == nil:
		return 0
	case errors.As(ended, &released):
		fmt.Fprintln(os.Stderr, "outer-exec-server dial: stopped by the Gateway: "+released.reason+"; its work ended and it exits.")
		return 0
	case errors.Is(ended, context.Canceled):
		fmt.Fprintln(os.Stderr, "outer-exec-server dial: stopped by a signal; its work ended and it exits.")
		return 0
	case errors.As(ended, &refusal):
		fmt.Fprintln(os.Stderr, "outer-exec-server dial: the Gateway refused this place: "+refusal.reason+"; its work ended and it exits.")
		return 1
	case errors.As(ended, &unreachable):
		fmt.Fprintln(os.Stderr, "outer-exec-server dial: "+unreachable.reason+" Its work ended and it exits.")
		return 1
	default:
		fmt.Fprintf(os.Stderr, "exec-server:%s\n", failureCode(ended))
		fmt.Fprintln(os.Stderr, "outer-exec-server dial: "+ended.Error()+"; its work ended and it exits.")
		return 1
	}
}

func serveDial(config dialConfiguration, credential dialCredential) error {
	if err := privateStateDirectory(config.statePath); err != nil {
		return err
	}
	server, err := newExecServer(heldFenceStore{}, &resourceAccount{})
	if err != nil {
		return err
	}
	configurePlatform(server)
	server.runtime.root = config.statePath + ".runtime"
	server.carryWork = true
	server.egress.trust = execEgressTrust(config.statePath)
	if os.Geteuid() != 0 {
		server.workspaces.root = streamWorkspaceRoot(config.statePath, false)
		server.workspaces.publicRoot = server.workspaces.root
		server.egress.trust.readOnlySystem = true
	}
	defer server.egress.close()
	defer server.ports.close()
	defer server.workspaces.closeDeferred()
	defer server.runtime.shutdown()
	signals, stopSignals := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopSignals()
	ctx, stop := context.WithCancelCause(signals)
	defer stop(nil)
	finished := make(chan struct{})
	defer close(finished)
	go func() {
		select {
		case <-signals.Done():
		case <-finished:
			return
		}
		select {
		case <-finished:
		default:
			fmt.Fprintln(os.Stderr, "outer-exec-server dial: a stop signal arrived; this place ends its work and exits.")
		}
	}()
	if err := startCommandsIn(ctx, server, filepath.Dir(config.statePath)); err != nil {
		return err
	}
	session := &joinSession{
		transport: unixPlaceTransport{socket: config.socket},
		listener:  newJoinStreamListener(),
		server:    server,
		streams:   map[*joinedStream]struct{}{},
		identity:  joinIdentity{instanceID: credential.InstanceID, credential: credential.Credential},
	}
	session.relays = newPlaceRelays(ctx, session.dialRelay, filepath.Dir(config.socket))
	defer session.relays.close()
	joined := joinConfiguration{reconnectFor: config.reconnectFor, retryFirst: dialRetryEvery, retryMost: dialRetryEvery}
	connection, err := session.reconnect(ctx, joined, server.workspaces.root)
	if err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "outer-exec-server dial: connected to the Gateway as %s\n", credential.InstanceID)
	served := make(chan error, 1)
	go func() {
		served <- serveExecServer(ctx, session.listener, server, configuration{statePath: config.statePath, maxFrameBytes: config.maxFrameBytes, streaming: true})
	}()
	ended := session.run(ctx, connection, joined, server.workspaces.root)
	_ = session.listener.Close()
	session.beginControl()
	stop(ended)
	<-served
	return ended
}

func fillStandardDescriptors() {
	for descriptor := 0; descriptor <= 2; descriptor++ {
		var status syscall.Stat_t
		if syscall.Fstat(descriptor, &status) == nil {
			continue
		}
		filled, err := syscall.Open(os.DevNull, syscall.O_RDWR|syscall.O_CLOEXEC, 0)
		if err != nil {
			return
		}
		if filled != descriptor {
			_ = syscall.Close(filled)
			return
		}
	}
}
