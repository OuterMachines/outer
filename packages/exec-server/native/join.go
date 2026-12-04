package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	joinProtocol               = "outer.place-join.v1"
	joinTokenPrefix            = "outerjoin1_"
	joinTokenVariable          = "OUTER_PLACE_TOKEN"
	joinDetachedVariable       = "OUTER_PLACE_JOIN_DETACHED"
	joinControlFrameBytes      = 65_536
	joinDialTimeout            = 10 * time.Second
	joinHelloTimeout           = 20 * time.Second
	joinSilenceLimit           = 35 * time.Second
	joinPingEvery              = 10 * time.Second
	joinReconnectFirst         = 500 * time.Millisecond
	joinReconnectMost          = 5 * time.Second
	joinReconnectDefault       = 15 * time.Minute
	joinMaximumLabels          = 32
	joinMaximumLabelRunes      = 256
	joinMaximumNameRunes       = 64
	joinStreamBacklog          = 64
	joinMaximumSpares          = 16
	joinSparePrefix            = "spare:"
	joinSparesRefillCapability = "spares-refill"
	joinAcceptedLinePrefix     = "joined "
	joinRefusedLinePrefix      = "refused "
)

var (
	errJoinRefused  = errors.New("join_refused")
	errJoinReleased = errors.New("join_released")
	errJoinTimeout  = errors.New("join_timeout")
	errJoinLost     = errors.New("join_lost")
)

var joinLabelVariables = []string{"GITHUB_REPOSITORY", "GITHUB_RUN_ID", "GITHUB_REF", "GITHUB_SHA"}

var joinEphemeralVariables = []string{"CI"}

var joinLabelKey = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.-]{0,63}$`)

var joinVariableName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

type joinToken struct {
	Version   int      `json:"v"`
	TokenID   string   `json:"i"`
	Addresses []string `json:"a"`
	Pin       string   `json:"p"`
	Secret    string   `json:"s"`
}

type joinConfiguration struct {
	token         joinToken
	name          string
	labels        map[string]string
	ephemeral     bool
	statePath     string
	untilReleased bool
	timeout       time.Duration
	reconnectFor  time.Duration
	retryFirst    time.Duration
	retryMost     time.Duration
	detachedChild bool
	envOnly       []string
	noEnv         bool
}

type joinIdentity struct {
	instanceID string
	credential string
	placeID    string
	name       string
}

type joinRefusal struct {
	reason string
}

func (refusal *joinRefusal) Error() string {
	return refusal.reason
}

func (refusal *joinRefusal) Unwrap() error {
	return errJoinRefused
}

func decodeJoinToken(text string) (joinToken, error) {
	trimmed := strings.TrimSpace(text)
	if !strings.HasPrefix(trimmed, joinTokenPrefix) {
		return joinToken{}, &joinRefusal{reason: "The join token does not start with " + joinTokenPrefix + ", so it is not an Outer place token."}
	}
	payload, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(trimmed, joinTokenPrefix))
	if err != nil {
		return joinToken{}, &joinRefusal{reason: "The join token is not readable: it was cut or changed while it was copied."}
	}
	var token joinToken
	if json.Unmarshal(payload, &token) != nil || token.Version != 1 || token.TokenID == "" || token.Secret == "" || len(token.Addresses) == 0 {
		return joinToken{}, &joinRefusal{reason: "The join token is not readable: it was cut or changed while it was copied."}
	}
	if decoded, err := hex.DecodeString(token.Pin); err != nil || len(decoded) != sha256.Size {
		return joinToken{}, &joinRefusal{reason: "The join token carries no certificate pin for the Gateway, so the Gateway could not be verified."}
	}
	return token, nil
}

func parseJoinConfiguration(arguments []string, lookup func(string) (string, bool)) (joinConfiguration, error) {
	config := joinConfiguration{labels: map[string]string{}, reconnectFor: joinReconnectDefault, retryFirst: joinReconnectFirst, retryMost: joinReconnectMost}
	tokenText := ""
	tokenFile := ""
	labelFrom := []string{}
	for index := 0; index < len(arguments); index++ {
		argument := arguments[index]
		value := func() (string, error) {
			if index+1 >= len(arguments) {
				return "", &joinRefusal{reason: argument + " needs a value."}
			}
			index++
			return arguments[index], nil
		}
		var err error
		var given string
		switch argument {
		case "--token":
			return config, &joinRefusal{reason: "join takes its token from " + joinTokenVariable + " or --token-file, never from a flag, since flags show in the process list."}
		case "--token-file":
			tokenFile, err = value()
		case "--name":
			config.name, err = value()
		case "--label":
			given, err = value()
			if err == nil {
				key, labelValue, found := strings.Cut(given, "=")
				if !found || !joinLabelKey.MatchString(key) {
					return config, &joinRefusal{reason: "A --label is written key=value, with a key of letters, digits, _, . or -."}
				}
				config.labels[key] = labelValue
			}
		case "--label-from":
			given, err = value()
			if err == nil {
				if !joinLabelKey.MatchString(given) {
					return config, &joinRefusal{reason: "--label-from names an environment variable."}
				}
				labelFrom = append(labelFrom, given)
			}
		case "--ephemeral":
			config.ephemeral = true
		case "--no-env":
			config.noEnv = true
		case "--env-only":
			given, err = value()
			if err == nil {
				names := []string{}
				for _, name := range strings.Split(given, ",") {
					name = strings.TrimSpace(name)
					if !joinVariableName.MatchString(name) {
						return config, &joinRefusal{reason: "--env-only names environment variables, separated by commas."}
					}
					names = append(names, name)
				}
				config.envOnly = append(config.envOnly, names...)
			}
		case "--state-path":
			config.statePath, err = value()
			if err == nil && (!filepath.IsAbs(config.statePath) || filepath.Clean(config.statePath) != config.statePath) {
				return config, &joinRefusal{reason: "--state-path is an absolute, clean path."}
			}
		case "--until-released":
			config.untilReleased = true
		case "--timeout":
			given, err = value()
			if err == nil {
				config.timeout, err = time.ParseDuration(given)
				if err != nil || config.timeout <= 0 {
					return config, &joinRefusal{reason: "--timeout is a duration such as 30m or 2h."}
				}
			}
		case "--reconnect-for":
			given, err = value()
			if err == nil {
				config.reconnectFor, err = time.ParseDuration(given)
				if err != nil || config.reconnectFor < 0 {
					return config, &joinRefusal{reason: "--reconnect-for is a duration such as 15m."}
				}
			}
		default:
			return config, &joinRefusal{reason: "join does not take " + argument + "."}
		}
		if err != nil {
			return config, err
		}
	}
	if config.noEnv && config.envOnly != nil {
		return config, &joinRefusal{reason: "Choose --no-env or --env-only, not both."}
	}
	if _, detached := lookup(joinDetachedVariable); detached {
		config.detachedChild = true
	}
	if tokenText == "" && tokenFile != "" {
		content, err := os.ReadFile(tokenFile)
		if err != nil {
			return config, &joinRefusal{reason: "The token file " + tokenFile + " could not be read."}
		}
		tokenText = string(content)
	}
	if tokenText == "" {
		tokenText, _ = lookup(joinTokenVariable)
	}
	if tokenText == "" {
		return config, &joinRefusal{reason: "join needs a token: set " + joinTokenVariable + " or pass --token-file <path>."}
	}
	token, err := decodeJoinToken(tokenText)
	if err != nil {
		return config, err
	}
	config.token = token
	for _, variable := range append(append([]string{}, joinLabelVariables...), labelFrom...) {
		if value, present := lookup(variable); present && value != "" {
			if _, given := config.labels[variable]; !given {
				config.labels[variable] = value
			}
			config.ephemeral = config.ephemeral || contains(joinLabelVariables, variable)
		}
	}
	for _, variable := range joinEphemeralVariables {
		if value, present := lookup(variable); present && value != "" && value != "false" && value != "0" {
			config.ephemeral = true
		}
	}
	if len(config.labels) > joinMaximumLabels {
		return config, &joinRefusal{reason: fmt.Sprintf("A place takes at most %d labels.", joinMaximumLabels)}
	}
	for key, labelValue := range config.labels {
		if utf8.RuneCountInString(labelValue) > joinMaximumLabelRunes {
			return config, &joinRefusal{reason: fmt.Sprintf("The label %s is longer than %d characters.", key, joinMaximumLabelRunes)}
		}
		if !joinTextShowable(labelValue) {
			return config, &joinRefusal{reason: fmt.Sprintf("The label %s holds a control, formatting or line-break character, which Outer does not show to people or agents.", key)}
		}
	}
	if utf8.RuneCountInString(config.name) > joinMaximumNameRunes {
		return config, &joinRefusal{reason: fmt.Sprintf("--name is at most %d characters.", joinMaximumNameRunes)}
	}
	if !joinTextShowable(config.name) {
		return config, &joinRefusal{reason: "--name holds a control, formatting or line-break character, which Outer does not show to people or agents."}
	}
	return config, nil
}

func joinTextShowable(text string) bool {
	if !utf8.ValidString(text) {
		return false
	}
	for _, character := range text {
		if unicode.In(character, unicode.Cc, unicode.Cf, unicode.Cs, unicode.Zl, unicode.Zp) {
			return false
		}
	}
	return true
}

func contains(values []string, wanted string) bool {
	for _, value := range values {
		if value == wanted {
			return true
		}
	}
	return false
}

func writeJoinFrame(writer io.Writer, value any) error {
	payload, err := json.Marshal(value)
	if err != nil || len(payload) > joinControlFrameBytes {
		return errInvalidFrame
	}
	frame := make([]byte, 4+len(payload))
	binary.BigEndian.PutUint32(frame, uint32(len(payload)))
	copy(frame[4:], payload)
	return writeAll(writer, frame)
}

func readJoinFrame(reader io.Reader) (map[string]json.RawMessage, error) {
	var header [4]byte
	if _, err := io.ReadFull(reader, header[:]); err != nil {
		return nil, err
	}
	length := binary.BigEndian.Uint32(header[:])
	if length == 0 || length > joinControlFrameBytes {
		return nil, errFrameTooLarge
	}
	payload := make([]byte, length)
	if _, err := io.ReadFull(reader, payload); err != nil {
		return nil, errFrameTruncated
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(payload, &fields) != nil {
		return nil, errInvalidFrame
	}
	return fields, nil
}

func joinField(fields map[string]json.RawMessage, name string) string {
	var value string
	if raw, present := fields[name]; present {
		_ = json.Unmarshal(raw, &value)
	}
	return value
}

type joinDialer struct {
	token joinToken
}

func (dialer joinDialer) dial(ctx context.Context) (*tls.Conn, error) {
	pin := strings.ToLower(dialer.token.Pin)
	var failures []string
	for _, address := range dialer.token.Addresses {
		attempt, cancel := context.WithTimeout(ctx, joinDialTimeout)
		connection, err := (&tls.Dialer{Config: &tls.Config{
			InsecureSkipVerify: true,
			MinVersion:         tls.VersionTLS12,
			VerifyConnection: func(state tls.ConnectionState) error {
				if len(state.PeerCertificates) == 0 {
					return errJoinRefused
				}
				digest := sha256.Sum256(state.PeerCertificates[0].Raw)
				if hex.EncodeToString(digest[:]) != pin {
					return &joinRefusal{reason: "The Gateway at " + address + " did not prove it is the Gateway that made this token: its certificate does not match the token's pin."}
				}
				return nil
			},
		}}).DialContext(attempt, "tcp", address)
		cancel()
		if err == nil {
			return connection.(*tls.Conn), nil
		}
		var refusal *joinRefusal
		var unknown x509.UnknownAuthorityError
		if errors.As(err, &refusal) {
			return nil, refusal
		}
		if errors.As(err, &unknown) {
			return nil, &joinRefusal{reason: "The Gateway at " + address + " did not prove who it is."}
		}
		failures = append(failures, address+": "+describeDialFailure(err))
	}
	return nil, &joinUnreachable{reason: "The Gateway could not be reached (" + strings.Join(failures, "; ") + "). Check that this machine is on the network the token names and that the Gateway is running."}
}

type joinUnreachable struct {
	reason string
}

func (unreachable *joinUnreachable) Error() string {
	return unreachable.reason
}

func describeDialFailure(err error) string {
	var verify *tls.CertificateVerificationError
	switch {
	case errors.Is(err, syscall.ECONNREFUSED):
		return "nothing listens there"
	case errors.Is(err, context.DeadlineExceeded) || os.IsTimeout(err):
		return "no answer within " + joinDialTimeout.String()
	case errors.As(err, &verify):
		return "its certificate did not match the token"
	default:
		return err.Error()
	}
}

type joinedStream struct {
	net.Conn
	session uint64
}

func (connection joinedStream) SetDeadline(deadline time.Time) error {
	return connection.Conn.SetWriteDeadline(deadline)
}

type joinStreamListener struct {
	connections chan deadlineConnection
	closed      chan struct{}
	closeOnce   sync.Once
	inline      atomic.Pointer[func(deadlineConnection) bool]
}

func (listener *joinStreamListener) serveInline(serve func(deadlineConnection) bool) {
	listener.inline.Store(&serve)
}

func (listener *joinStreamListener) serveHere(connection deadlineConnection) bool {
	if serve := listener.inline.Load(); serve != nil {
		select {
		case <-listener.closed:
			return false
		default:
		}
		return (*serve)(connection)
	}
	return listener.offer(connection)
}

func newJoinStreamListener() *joinStreamListener {
	return &joinStreamListener{connections: make(chan deadlineConnection, joinStreamBacklog), closed: make(chan struct{})}
}

func (listener *joinStreamListener) Accept() (deadlineConnection, error) {
	select {
	case connection := <-listener.connections:
		return connection, nil
	case <-listener.closed:
		return nil, errListenerClosed
	}
}

func (listener *joinStreamListener) Close() error {
	listener.closeOnce.Do(func() { close(listener.closed) })
	return nil
}

func (listener *joinStreamListener) offer(connection deadlineConnection) bool {
	select {
	case listener.connections <- connection:
		return true
	case <-listener.closed:
		return false
	}
}

type placeTransport interface {
	control(ctx context.Context) (net.Conn, error)
	stream(ctx context.Context, preamble map[string]string) (net.Conn, error)
}

type dialedTransport struct {
	dialer joinDialer
}

func (transport dialedTransport) control(ctx context.Context) (net.Conn, error) {
	return transport.dialer.dial(ctx)
}

func (transport dialedTransport) stream(ctx context.Context, preamble map[string]string) (net.Conn, error) {
	connection, err := transport.dialer.dial(ctx)
	if err != nil {
		return nil, err
	}
	if err := writeJoinFrame(connection, preamble); err != nil {
		_ = connection.Close()
		return nil, err
	}
	return connection, nil
}

type joinSession struct {
	transport     placeTransport
	spares        int
	refillsSpares bool
	listener      *joinStreamListener
	identity      joinIdentity
	server        *execServer
	mu            sync.Mutex
	session       uint64
	streams       map[*joinedStream]struct{}
	epoch         uint64
	relays        *placeRelays
	refills       bool
	spareSeq      atomic.Uint64
	fetch         *joinRuntimeFetch
	fetched       map[string]bool
	told          string
}

type joinStaleGateway struct {
	answered uint64
	accepted uint64
}

func (stale *joinStaleGateway) Error() string {
	return fmt.Sprintf("A Gateway answered at fence epoch %d, below epoch %d this place already took, so this place did not take its control session.", stale.answered, stale.accepted)
}

func (session *joinSession) acceptedEpoch() uint64 {
	accepted := session.epoch
	if fence := session.server.snapshot(); fence != nil && fence.Epoch > accepted {
		accepted = fence.Epoch
	}
	return accepted
}

func (session *joinSession) beginControl() uint64 {
	session.mu.Lock()
	defer session.mu.Unlock()
	session.session++
	for stream := range session.streams {
		_ = stream.Conn.Close()
		delete(session.streams, stream)
	}
	return session.session
}

func (session *joinSession) track(stream *joinedStream) bool {
	session.mu.Lock()
	defer session.mu.Unlock()
	if stream.session != session.session {
		return false
	}
	session.streams[stream] = struct{}{}
	return true
}

func (session *joinSession) forget(stream *joinedStream) {
	session.mu.Lock()
	defer session.mu.Unlock()
	delete(session.streams, stream)
}

type trackedStream struct {
	joinedStream
	session *joinSession
	once    sync.Once
}

func (stream *trackedStream) Close() error {
	stream.once.Do(func() { stream.session.forget(&stream.joinedStream) })
	return stream.joinedStream.Conn.Close()
}

func (session *joinSession) openStream(ctx context.Context, control uint64, streamID string) {
	connection, err := session.transport.stream(ctx, map[string]string{"protocol": joinProtocol, "kind": "stream", "instanceId": session.identity.instanceID, "credential": session.identity.credential, "streamId": streamID})
	if err != nil {
		fmt.Fprintf(os.Stderr, "exec-server:join:stream:%s\n", err.Error())
		return
	}
	stream := &trackedStream{joinedStream: joinedStream{Conn: connection, session: control}, session: session}
	if !session.track(&stream.joinedStream) {
		_ = connection.Close()
		return
	}
	first := make([]byte, 1)
	read, err := connection.Read(first)
	if err != nil || read == 0 {
		_ = stream.Close()
		return
	}
	session.mu.Lock()
	stream.joinedStream.Conn = &primedConnection{Conn: connection, pending: first[:read]}
	session.mu.Unlock()
	if session.refills && strings.HasPrefix(streamID, joinSparePrefix) {
		go session.openStream(ctx, control, session.nextSpare(control))
	}
	if !session.listener.serveHere(stream) {
		_ = stream.Close()
	}
}

func (session *joinSession) nextSpare(control uint64) string {
	return fmt.Sprintf("%s%d:%d", joinSparePrefix, control, session.spareSeq.Add(1))
}

func (session *joinSession) dialRelay(ctx context.Context, relayID string) (net.Conn, error) {
	return session.transport.stream(ctx, map[string]string{"protocol": joinProtocol, "kind": "relay", "instanceId": session.identity.instanceID, "credential": session.identity.credential, "relayId": relayID})
}

type primedConnection struct {
	net.Conn
	pending []byte
}

func (connection *primedConnection) Read(buffer []byte) (int, error) {
	if len(connection.pending) > 0 {
		copied := copy(buffer, connection.pending)
		connection.pending = connection.pending[copied:]
		return copied, nil
	}
	return connection.Conn.Read(buffer)
}

func joinPlatform() string {
	if runtime.GOOS == "darwin" {
		return "macos"
	}
	return runtime.GOOS
}

func joinArchitecture() string {
	if runtime.GOARCH == "amd64" {
		return "x64"
	}
	return runtime.GOARCH
}

func (session *joinSession) hello(connection net.Conn, config joinConfiguration, workspaceRoot string) error {
	hostname, _ := os.Hostname()
	if session.identity.instanceID == "" {
		return writeJoinFrame(connection, map[string]any{
			"protocol":      joinProtocol,
			"kind":          "hello",
			"tokenId":       config.token.TokenID,
			"secret":        config.token.Secret,
			"name":          config.name,
			"hostname":      hostname,
			"labels":        config.labels,
			"ephemeral":     config.ephemeral,
			"platform":      joinPlatform(),
			"architecture":  joinArchitecture(),
			"root":          os.Geteuid() == 0,
			"workspaceRoot": workspaceRoot,
			"runtimeRoot":   session.server.runtime.root,
			"capabilities":  []string{folderReopenCapability, folderTakeOverCapability},
			"runtimes":      heldRuntimes(session.server.runtime.root),
			"runtimeFetch":  session.fetch,
		})
	}
	fence := session.server.snapshot()
	resume := map[string]any{
		"protocol":    joinProtocol,
		"kind":        "resume",
		"instanceId":  session.identity.instanceID,
		"credential":  session.identity.credential,
		"fence":       nil,
		"runtimeRoot": session.server.runtime.root,
		"runtimes":    heldRuntimes(session.server.runtime.root),
	}
	if session.fetch != nil {
		resume["runtimeFetch"] = session.fetch
	}
	resume["capabilities"] = []string{folderReopenCapability, folderTakeOverCapability}
	if session.relays != nil {
		resume["capabilities"] = []string{relayCapability, relayHandoverCapability, joinSparesRefillCapability, folderReopenCapability, folderTakeOverCapability}
	} else if session.refillsSpares {
		resume["capabilities"] = []string{joinSparesRefillCapability, folderReopenCapability, folderTakeOverCapability}
	}
	if fence != nil {
		resume["fence"] = map[string]any{"leaseId": fence.LeaseID, "epoch": fence.Epoch}
	}
	return writeJoinFrame(connection, resume)
}

func (session *joinSession) welcome(connection net.Conn) error {
	_ = connection.SetReadDeadline(time.Now().Add(joinHelloTimeout))
	fields, err := readJoinFrame(connection)
	_ = connection.SetReadDeadline(time.Time{})
	if err != nil {
		return &joinUnreachable{reason: "The Gateway closed the connection before it answered the join."}
	}
	switch joinField(fields, "kind") {
	case "welcome":
		var epoch uint64
		if raw, present := fields["epoch"]; present {
			if decoded, err := decodeEpoch(raw); err == nil {
				epoch = decoded
			}
		}
		if accepted := session.acceptedEpoch(); epoch < accepted {
			return &joinStaleGateway{answered: epoch, accepted: accepted}
		}
		session.epoch = epoch
		var spares int
		if raw, present := fields["spares"]; present && json.Unmarshal(raw, &spares) == nil && spares >= 0 && spares <= joinMaximumSpares {
			session.spares = spares
		}
		session.refills = (session.relays != nil || session.refillsSpares) && joinField(fields, "refill") == "place"
		session.tellRuntime(joinField(fields, "runtime"))
		if session.identity.instanceID == "" {
			session.identity = joinIdentity{
				instanceID: joinField(fields, "instanceId"),
				credential: joinField(fields, "credential"),
				placeID:    joinField(fields, "placeId"),
				name:       joinField(fields, "name"),
			}
			if session.identity.instanceID == "" || session.identity.credential == "" {
				return &joinRefusal{reason: "The Gateway answered the join in a shape this exec server cannot read."}
			}
		}
		return nil
	case "refused":
		reason := joinField(fields, "reason")
		if reason == "" {
			reason = "The Gateway refused the join."
		}
		return &joinRefusal{reason: reason}
	case "fetch":
		return &joinFetchAsked{digest: joinField(fields, "digest"), version: joinField(fields, "version"), address: joinField(fields, "address"), installCommand: joinField(fields, "installCommand")}
	default:
		return &joinRefusal{reason: "The Gateway answered the join in a shape this exec server cannot read."}
	}
}

func (session *joinSession) tellRuntime(digest string) {
	if digest == "" || digest == session.told {
		return
	}
	session.told = digest
	if session.fetch != nil && session.fetch.Digest == digest && session.fetch.Reason == "" {
		fmt.Fprintf(os.Stderr, "outer-exec-server join: the Gateway runs the runtime %s this place fetched.\n", shortDigest(digest))
		return
	}
	if slices.Contains(heldRuntimes(session.server.runtime.root), digest) {
		fmt.Fprintf(os.Stderr, "outer-exec-server join: this place holds the runtime %s the Gateway runs, so nothing was fetched or sent.\n", shortDigest(digest))
		return
	}
	fmt.Fprintf(os.Stderr, "outer-exec-server join: this place does not hold the runtime %s the Gateway runs, so no Task runs here until it does.\n", shortDigest(digest))
}

func (session *joinSession) fetchAsked(err error) bool {
	var asked *joinFetchAsked
	if !errors.As(err, &asked) {
		return false
	}
	if session.fetched == nil {
		session.fetched = map[string]bool{}
	}
	if session.fetched[asked.digest] {
		return false
	}
	session.fetched[asked.digest] = true
	fmt.Fprintf(os.Stderr, "outer-exec-server join: the Gateway runs Outer %s's runtime %s, which this place does not hold, so it fetches it from %s.\n", asked.version, shortDigest(asked.digest), asked.address)
	result := fetchJoinRuntime(session.server.runtime.root, asked)
	session.fetch = &result
	return true
}

func (session *joinSession) control(parent context.Context, connection net.Conn, control uint64) error {
	ctx, endSession := context.WithCancel(parent)
	defer endSession()
	frames := make(chan map[string]json.RawMessage)
	failed := make(chan error, 1)
	go func() {
		for {
			fields, err := readJoinFrame(connection)
			if err != nil {
				select {
				case failed <- err:
				default:
				}
				return
			}
			select {
			case frames <- fields:
			case <-ctx.Done():
				return
			}
		}
	}()
	var writeMu sync.Mutex
	send := func(value any) error {
		writeMu.Lock()
		defer writeMu.Unlock()
		_ = connection.SetWriteDeadline(time.Now().Add(joinSilenceLimit))
		return writeJoinFrame(connection, value)
	}
	for spare := 0; spare < session.spares; spare++ {
		go session.openStream(ctx, control, session.nextSpare(control))
	}
	ping := time.NewTicker(joinPingEvery)
	defer ping.Stop()
	heard := time.Now()
	for {
		select {
		case <-parent.Done():
			_ = send(map[string]string{"kind": "leaving", "reason": context.Cause(parent).Error()})
			return context.Cause(parent)
		case <-failed:
			return errJoinLost
		case <-ping.C:
			if time.Since(heard) > joinSilenceLimit {
				return errJoinLost
			}
			if send(map[string]string{"kind": "ping"}) != nil {
				return errJoinLost
			}
		case fields := <-frames:
			heard = time.Now()
			switch joinField(fields, "kind") {
			case "stream":
				streamID := joinField(fields, "streamId")
				if streamID != "" {
					go session.openStream(ctx, control, streamID)
				}
			case "ping":
				if send(map[string]string{"kind": "pong"}) != nil {
					return errJoinLost
				}
			case "relay_listen":
				if session.relays != nil {
					relayID, network, address := joinField(fields, "relayId"), joinField(fields, "network"), joinField(fields, "address")
					go func() {
						port, err := session.relays.listen(relayID, network, address)
						if err != nil {
							_ = send(map[string]any{"kind": "relay_refused", "relayId": relayID, "reason": "The place could not listen there: " + err.Error()})
							return
						}
						_ = send(map[string]any{"kind": "relay_listening", "relayId": relayID, "port": port})
					}()
				}
			case "relay_close":
				if session.relays != nil {
					session.relays.unlisten(joinField(fields, "relayId"))
				}
			case "relay_handover":
				if session.relays != nil {
					relayID, nonce, socketPath := joinField(fields, "relayId"), joinField(fields, "nonce"), joinField(fields, "socket")
					go func() {
						if err := session.relays.handOver(relayID, nonce, socketPath); err != nil {
							_ = send(map[string]any{"kind": "relay_kept", "relayId": relayID, "nonce": nonce, "reason": "The place could not hand its listener to Outer: " + err.Error()})
							return
						}
						_ = send(map[string]any{"kind": "relay_handed", "relayId": relayID, "nonce": nonce})
					}()
				}
			case "relay_accept":
				if session.relays != nil {
					session.relays.acceptOn(joinField(fields, "relayId"), "the Gateway asked it to")
				}
			case "release":
				reason := joinField(fields, "reason")
				if reason == "" {
					reason = "The place was released."
				}
				return &joinReleased{reason: reason}
			case "refused":
				reason := joinField(fields, "reason")
				if reason == "" {
					reason = "The Gateway refused the join."
				}
				return &joinRefusal{reason: reason}
			}
		}
	}
}

type joinReleased struct {
	reason string
}

func (released *joinReleased) Error() string {
	return released.reason
}

func (released *joinReleased) Unwrap() error {
	return errJoinReleased
}

func (session *joinSession) connect(ctx context.Context, config joinConfiguration, workspaceRoot string) (net.Conn, error) {
	for {
		connection, err := session.connectOnce(ctx, config, workspaceRoot)
		if err == nil || !session.fetchAsked(err) {
			var asked *joinFetchAsked
			if errors.As(err, &asked) {
				return nil, &joinRefusal{reason: "The Gateway asked again for Outer " + asked.version + "'s runtime " + shortDigest(asked.digest) + " after this place fetched it."}
			}
			return connection, err
		}
	}
}

func (session *joinSession) connectOnce(ctx context.Context, config joinConfiguration, workspaceRoot string) (net.Conn, error) {
	connection, err := session.transport.control(ctx)
	if err != nil {
		return nil, err
	}
	if err := session.hello(connection, config, workspaceRoot); err != nil {
		_ = connection.Close()
		return nil, &joinUnreachable{reason: "The Gateway closed the connection before it took the join."}
	}
	if err := session.welcome(connection); err != nil {
		_ = connection.Close()
		return nil, err
	}
	return connection, nil
}

type joinReporter struct {
	output io.Writer
	once   sync.Once
}

func (reporter *joinReporter) report(line string) {
	reporter.once.Do(func() {
		_, _ = fmt.Fprintln(reporter.output, line)
		if file, ok := reporter.output.(*os.File); ok && file == os.Stdout {
			if devNull, err := os.OpenFile(os.DevNull, os.O_WRONLY, 0); err == nil {
				os.Stdout = devNull
			}
		}
	})
}

func runJoin(arguments []string) int {
	config, err := parseJoinConfiguration(arguments, os.LookupEnv)
	if err != nil {
		fmt.Fprintln(os.Stderr, "outer-exec-server join: "+err.Error())
		return 2
	}
	if !config.untilReleased && !config.detachedChild {
		return runDetachedJoin(arguments)
	}
	_ = os.Unsetenv(joinTokenVariable)
	_ = os.Unsetenv(joinDetachedVariable)
	reporter := &joinReporter{output: os.Stdout}
	return reportJoinEnd(serveJoin(config, reporter), reporter)
}

func reportJoinEnd(err error, reporter *joinReporter) int {
	var released *joinReleased
	var refusal *joinRefusal
	var unreachable *joinUnreachable
	switch {
	case err == nil:
		return 0
	case errors.As(err, &released):
		fmt.Fprintln(os.Stderr, "outer-exec-server join: released: "+released.reason)
		return 0
	case errors.Is(err, errJoinTimeout):
		fmt.Fprintln(os.Stderr, "outer-exec-server join: the timeout passed, so the place left Outer.")
		return 0
	case errors.Is(err, context.Canceled):
		fmt.Fprintln(os.Stderr, "outer-exec-server join: stopped, so the place left Outer.")
		return 0
	case errors.As(err, &refusal):
		reporter.report(joinRefusedLinePrefix + refusal.reason)
		fmt.Fprintln(os.Stderr, "outer-exec-server join: refused: "+refusal.reason)
		return 1
	case errors.As(err, &unreachable):
		reporter.report(joinRefusedLinePrefix + unreachable.reason)
		fmt.Fprintln(os.Stderr, "outer-exec-server join: "+unreachable.reason)
		return 1
	default:
		reporter.report(joinRefusedLinePrefix + err.Error())
		fmt.Fprintln(os.Stderr, "outer-exec-server join: "+err.Error())
		return 1
	}
}

func runDetachedJoin(arguments []string) int {
	executable, err := os.Executable()
	if err != nil {
		fmt.Fprintln(os.Stderr, "outer-exec-server join: this exec server could not find its own file.")
		return 1
	}
	command := exec.Command(executable, append([]string{"join"}, arguments...)...)
	command.Env = append(os.Environ(), joinDetachedVariable+"=1")
	command.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	output, err := command.StdoutPipe()
	if err != nil {
		return 1
	}
	logFile, err := os.CreateTemp("", "outer-place-join-*.log")
	if err != nil {
		fmt.Fprintln(os.Stderr, "outer-exec-server join: the place's log could not be made.")
		return 1
	}
	defer logFile.Close()
	command.Stderr = logFile
	if err := command.Start(); err != nil {
		_ = os.Remove(logFile.Name())
		fmt.Fprintln(os.Stderr, "outer-exec-server join: the place could not start.")
		return 1
	}
	line, _ := bufio.NewReader(output).ReadString('\n')
	line = strings.TrimSpace(line)
	if strings.HasPrefix(line, joinAcceptedLinePrefix) {
		fmt.Fprintln(os.Stdout, line)
		fmt.Fprintln(os.Stderr, "outer-exec-server join: the place runs in the background; its log is "+logFile.Name())
		_ = command.Process.Release()
		return 0
	}
	_ = command.Wait()
	if reason, refused := strings.CutPrefix(line, joinRefusedLinePrefix); refused {
		_ = os.Remove(logFile.Name())
		fmt.Fprintln(os.Stderr, "outer-exec-server join: "+reason)
	} else {
		fmt.Fprintln(os.Stderr, "outer-exec-server join: the place stopped before it joined; its log is "+logFile.Name())
	}
	return 1
}

func joinStatePath(config joinConfiguration) (string, string, error) {
	if config.statePath != "" {
		return config.statePath, "", nil
	}
	directory, err := os.MkdirTemp("", "outer-place-")
	if err != nil {
		return "", "", errPrivateState
	}
	return filepath.Join(directory, "state", "fence.json"), directory, nil
}

func serveJoin(config joinConfiguration, reporter *joinReporter) error {
	statePath, madeDirectory, err := joinStatePath(config)
	if err != nil {
		return err
	}
	joined := false
	defer func() {
		if madeDirectory != "" && !joined {
			_ = os.RemoveAll(madeDirectory)
		}
	}()
	if err := privateStateDirectory(statePath); err != nil {
		return err
	}
	server, err := newExecServer(heldFenceStore{}, &resourceAccount{})
	if err != nil {
		return err
	}
	server.runtime.root = statePath + ".runtime"
	linkPackagedRuntimes(server.runtime.root)
	server.jobEnvironment = joinJobEnvironment(os.Environ(), config.envOnly, config.noEnv)
	server.carryWork = true
	server.egress.trust = execEgressTrust(statePath)
	asRoot := os.Geteuid() == 0
	server.workspaces.root = streamWorkspaceRoot(statePath, asRoot)
	server.workspaces.publicRoot = server.workspaces.root
	if !asRoot {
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
	if config.timeout > 0 {
		timer := time.AfterFunc(config.timeout, func() { stop(errJoinTimeout) })
		defer timer.Stop()
	}
	session := &joinSession{transport: dialedTransport{dialer: joinDialer{token: config.token}}, listener: newJoinStreamListener(), server: server, streams: map[*joinedStream]struct{}{}}
	connection, err := session.connect(ctx, config, server.workspaces.root)
	if err != nil {
		return err
	}
	joined = true
	reporter.report(joinAcceptedLinePrefix + session.identity.name)
	fmt.Fprintf(os.Stderr, "outer-exec-server join: joined as %s (%s)\n", session.identity.name, session.identity.placeID)
	served := make(chan error, 1)
	go func() {
		served <- serveExecServer(ctx, session.listener, server, configuration{statePath: statePath, maxFrameBytes: 1_048_576, streaming: true})
	}()
	ended := session.run(ctx, connection, config, server.workspaces.root)
	_ = session.listener.Close()
	session.beginControl()
	stop(ended)
	<-served
	return ended
}

func (session *joinSession) run(ctx context.Context, connection net.Conn, config joinConfiguration, workspaceRoot string) error {
	for {
		control := session.beginControl()
		placeGateway.arrived()
		if session.relays != nil {
			session.relays.setConnected(true)
		}
		err := session.control(ctx, connection, control)
		if session.relays != nil {
			session.relays.setConnected(false)
		}
		placeGateway.left()
		_ = connection.Close()
		var released *joinReleased
		var refusal *joinRefusal
		if errors.As(err, &refusal) {
			return err
		}
		if errors.As(err, &released) || ctx.Err() != nil {
			if ctx.Err() != nil && !errors.As(err, &released) {
				return context.Cause(ctx)
			}
			return err
		}
		fmt.Fprintln(os.Stderr, "outer-exec-server join: the connection to the Gateway was lost; this place keeps running and reconnects.")
		connection, err = session.reconnect(ctx, config, workspaceRoot)
		if err != nil {
			return err
		}
		fmt.Fprintln(os.Stderr, "outer-exec-server join: reconnected to the Gateway.")
	}
}

func (session *joinSession) reconnect(ctx context.Context, config joinConfiguration, workspaceRoot string) (net.Conn, error) {
	deadline := time.Now().Add(config.reconnectFor)
	wait := config.retryFirst
	told := ""
	for {
		connection, err := session.connect(ctx, config, workspaceRoot)
		if err == nil {
			return connection, nil
		}
		var refusal *joinRefusal
		if errors.As(err, &refusal) {
			return nil, err
		}
		var stale *joinStaleGateway
		if errors.As(err, &stale) {
			fmt.Fprintln(os.Stderr, "outer-exec-server join: "+stale.Error())
		}
		var unreachable *joinUnreachable
		if errors.As(err, &unreachable) && unreachable.reason != told {
			told = unreachable.reason
			fmt.Fprintln(os.Stderr, "outer-exec-server join: "+told+" It tries again.")
		}
		if time.Now().After(deadline) {
			return nil, &joinUnreachable{reason: fmt.Sprintf("The Gateway could not be reached for %s, so the place left Outer.", config.reconnectFor)}
		}
		select {
		case <-ctx.Done():
			return nil, context.Cause(ctx)
		case <-time.After(wait):
		}
		wait *= 2
		if wait > config.retryMost {
			wait = config.retryMost
		}
	}
}
