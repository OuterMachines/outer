package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"github.com/outermachines/visor/guest"
)

type dialConfiguration struct {
	socket        string
	statePath     string
	maxFrameBytes uint32
	reconnectFor  time.Duration
	log           string
}

type unixPlaceTransport struct {
	socket string
}

func (transport unixPlaceTransport) dial(ctx context.Context) (net.Conn, error) {
	return dialOwnSocket(ctx, transport.socket)
}

func dialOwnSocket(ctx context.Context, socket string) (net.Conn, error) {
	if err := ownPlacesFolder(socket); err != nil {
		return nil, &visor.Unreachable{Reason: "The Gateway's socket " + socket + " is not where this computer's Gateway listens: " + err.Error() + ", so this place sends it nothing."}
	}
	attempt, cancel := context.WithTimeout(ctx, visor.DialTimeout)
	defer cancel()
	var dialer net.Dialer
	connection, err := dialer.DialContext(attempt, "unix", socket)
	if err != nil {
		return nil, &visor.Unreachable{Reason: "The Gateway's socket " + socket + " could not be reached: " + visor.DescribeDialFailure(err)}
	}
	if err := peerIsOwnUser(connection); err != nil {
		_ = connection.Close()
		return nil, &visor.Unreachable{Reason: "The socket " + socket + " is not this computer's Gateway: " + err.Error() + ", so this place sends it nothing."}
	}
	return connection, nil
}

func (transport unixPlaceTransport) Control(ctx context.Context) (net.Conn, error) {
	return transport.dial(ctx)
}

func (transport unixPlaceTransport) Stream(ctx context.Context, preamble map[string]string) (net.Conn, error) {
	connection, err := transport.dial(ctx)
	if err != nil {
		return nil, err
	}
	if err := visor.WriteLinkFrame(connection, preamble); err != nil {
		_ = connection.Close()
		return nil, err
	}
	return connection, nil
}

func parseDialConfiguration(arguments []string) (dialConfiguration, error) {
	config := dialConfiguration{reconnectFor: visor.ReconnectDefault, maxFrameBytes: 1_048_576}
	for index := 0; index < len(arguments); index++ {
		argument := arguments[index]
		if index+1 >= len(arguments) {
			return config, visor.ErrInvalidConfiguration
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
				return config, visor.ErrInvalidConfiguration
			}
			config.maxFrameBytes = uint32(maximum)
		case "--log":
			config.log = value
		case "--reconnect-for":
			duration, err := time.ParseDuration(value)
			if err != nil || duration < 0 {
				return config, visor.ErrInvalidConfiguration
			}
			config.reconnectFor = duration
		default:
			return config, visor.ErrInvalidConfiguration
		}
	}
	if !filepath.IsAbs(config.socket) || !filepath.IsAbs(config.statePath) || filepath.Clean(config.statePath) != config.statePath || (config.log != "" && !filepath.IsAbs(config.log)) {
		return config, visor.ErrInvalidConfiguration
	}
	return config, nil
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
	credential, err := visor.ReadDialCredential(os.Stdin)
	if err != nil {
		fmt.Fprintln(os.Stderr, "outer-exec-server dial: the Gateway handed over no credential on stdin, so this place cannot speak for itself.")
		return 2
	}
	_ = os.Stdin.Close()
	fillStandardDescriptors()
	signal.Ignore(syscall.SIGHUP)
	ended := serveDial(config, credential)
	var released *visor.Released
	var refusal *visor.Refusal
	var unreachable *visor.Unreachable
	switch {
	case ended == nil:
		return 0
	case errors.As(ended, &released):
		fmt.Fprintln(os.Stderr, "outer-exec-server dial: stopped by the Gateway: "+released.Reason+"; its work ended and it exits.")
		return 0
	case errors.Is(ended, context.Canceled):
		fmt.Fprintln(os.Stderr, "outer-exec-server dial: stopped by a signal; its work ended and it exits.")
		return 0
	case errors.As(ended, &refusal):
		fmt.Fprintln(os.Stderr, "outer-exec-server dial: the Gateway refused this place: "+refusal.Reason+"; its work ended and it exits.")
		return 1
	case errors.As(ended, &unreachable):
		fmt.Fprintln(os.Stderr, "outer-exec-server dial: "+unreachable.Reason+" Its work ended and it exits.")
		return 1
	default:
		fmt.Fprintf(os.Stderr, "exec-server:%s\n", visor.FailureCode(ended))
		fmt.Fprintln(os.Stderr, "outer-exec-server dial: "+ended.Error()+"; its work ended and it exits.")
		return 1
	}
}

func serveDial(config dialConfiguration, credential visor.DialCredential) error {
	if err := visor.PrivateStateDirectory(config.statePath); err != nil {
		return err
	}
	place := &outerServer{}
	options := visor.Options{
		RuntimeRoot:     config.statePath + ".runtime",
		EgressStatePath: config.statePath,
		CarryWork:       true,
		Platform:        true,
		Extension:       outerExtension(place),
	}
	if os.Geteuid() != 0 {
		options.WorkspaceRoot = visor.StreamWorkspaceRoot(config.statePath, false)
		options.ReadOnlySystemTrust = true
	}
	server, err := visor.New(options)
	if err != nil {
		return err
	}
	reportExecServerBuild(server)
	place.server = server
	defer server.Shutdown()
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
	place.commands.deniedSocketFolders = []string{filepath.Dir(config.socket)}
	if err := startCommandsIn(ctx, place, filepath.Dir(config.statePath)); err != nil {
		return err
	}
	var link *visor.Link
	relays := newPlaceRelays(ctx, func(ctx context.Context, relayID string) (net.Conn, error) {
		return link.DialRelay(ctx, relayID)
	}, filepath.Dir(config.socket))
	defer relays.close()
	outer := &outerLink{server: server, relays: relays}
	link = visor.NewLink(server, unixPlaceTransport{socket: config.socket}, visor.LinkConfig{
		Name:          outerName,
		Identity:      visor.Identity{InstanceID: credential.InstanceID, Credential: credential.Credential},
		RefillsSpares: true,
		Hooks:         outer.hooks(),
	})
	retry := visor.Retry{For: config.reconnectFor, First: visor.RetryEvery, Most: visor.RetryEvery}
	connection, err := link.Reconnect(ctx, retry)
	if err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "outer-exec-server dial: connected to the Gateway as %s\n", credential.InstanceID)
	served := make(chan error, 1)
	go func() {
		served <- link.Serve(ctx, config.statePath, config.maxFrameBytes)
	}()
	ended := link.Run(ctx, connection, retry)
	link.End()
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
