package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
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
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/outermachines/visor/guest"
)

const (
	outerName              = "outer-exec-server"
	joinTokenPrefix        = "outerjoin1_"
	joinTokenVariable      = "OUTER_PLACE_TOKEN"
	joinDetachedVariable   = "OUTER_PLACE_JOIN_DETACHED"
	joinReconnectFirst     = 500 * time.Millisecond
	joinReconnectMost      = 5 * time.Second
	joinMaximumLabels      = 32
	joinMaximumLabelRunes  = 256
	joinMaximumNameRunes   = 64
	joinAcceptedLinePrefix = "joined "
	joinRefusedLinePrefix  = "refused "
)

var errJoinTimeout = errors.New("join_timeout")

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

func decodeJoinToken(text string) (joinToken, error) {
	trimmed := strings.TrimSpace(text)
	if !strings.HasPrefix(trimmed, joinTokenPrefix) {
		return joinToken{}, &visor.Refusal{Reason: "The join token does not start with " + joinTokenPrefix + ", so it is not an Outer place token."}
	}
	payload, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(trimmed, joinTokenPrefix))
	if err != nil {
		return joinToken{}, &visor.Refusal{Reason: "The join token is not readable: it was cut or changed while it was copied."}
	}
	var token joinToken
	if json.Unmarshal(payload, &token) != nil || token.Version != 1 || token.TokenID == "" || token.Secret == "" || len(token.Addresses) == 0 {
		return joinToken{}, &visor.Refusal{Reason: "The join token is not readable: it was cut or changed while it was copied."}
	}
	if decoded, err := hex.DecodeString(token.Pin); err != nil || len(decoded) != sha256.Size {
		return joinToken{}, &visor.Refusal{Reason: "The join token carries no certificate pin for the Gateway, so the Gateway could not be verified."}
	}
	return token, nil
}

func parseJoinConfiguration(arguments []string, lookup func(string) (string, bool)) (joinConfiguration, error) {
	config := joinConfiguration{labels: map[string]string{}, reconnectFor: visor.ReconnectDefault, retryFirst: joinReconnectFirst, retryMost: joinReconnectMost}
	tokenText := ""
	tokenFile := ""
	labelFrom := []string{}
	for index := 0; index < len(arguments); index++ {
		argument := arguments[index]
		value := func() (string, error) {
			if index+1 >= len(arguments) {
				return "", &visor.Refusal{Reason: argument + " needs a value."}
			}
			index++
			return arguments[index], nil
		}
		var err error
		var given string
		switch argument {
		case "--token":
			return config, &visor.Refusal{Reason: "join takes its token from " + joinTokenVariable + " or --token-file, never from a flag, since flags show in the process list."}
		case "--token-file":
			tokenFile, err = value()
		case "--name":
			config.name, err = value()
		case "--label":
			given, err = value()
			if err == nil {
				key, labelValue, found := strings.Cut(given, "=")
				if !found || !joinLabelKey.MatchString(key) {
					return config, &visor.Refusal{Reason: "A --label is written key=value, with a key of letters, digits, _, . or -."}
				}
				config.labels[key] = labelValue
			}
		case "--label-from":
			given, err = value()
			if err == nil {
				if !joinLabelKey.MatchString(given) {
					return config, &visor.Refusal{Reason: "--label-from names an environment variable."}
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
						return config, &visor.Refusal{Reason: "--env-only names environment variables, separated by commas."}
					}
					names = append(names, name)
				}
				config.envOnly = append(config.envOnly, names...)
			}
		case "--state-path":
			config.statePath, err = value()
			if err == nil && (!filepath.IsAbs(config.statePath) || filepath.Clean(config.statePath) != config.statePath) {
				return config, &visor.Refusal{Reason: "--state-path is an absolute, clean path."}
			}
		case "--until-released":
			config.untilReleased = true
		case "--timeout":
			given, err = value()
			if err == nil {
				config.timeout, err = time.ParseDuration(given)
				if err != nil || config.timeout <= 0 {
					return config, &visor.Refusal{Reason: "--timeout is a duration such as 30m or 2h."}
				}
			}
		case "--reconnect-for":
			given, err = value()
			if err == nil {
				config.reconnectFor, err = time.ParseDuration(given)
				if err != nil || config.reconnectFor < 0 {
					return config, &visor.Refusal{Reason: "--reconnect-for is a duration such as 15m."}
				}
			}
		default:
			return config, &visor.Refusal{Reason: "join does not take " + argument + "."}
		}
		if err != nil {
			return config, err
		}
	}
	if config.noEnv && config.envOnly != nil {
		return config, &visor.Refusal{Reason: "Choose --no-env or --env-only, not both."}
	}
	if _, detached := lookup(joinDetachedVariable); detached {
		config.detachedChild = true
	}
	if tokenText == "" && tokenFile != "" {
		content, err := os.ReadFile(tokenFile)
		if err != nil {
			return config, &visor.Refusal{Reason: "The token file " + tokenFile + " could not be read."}
		}
		tokenText = string(content)
	}
	if tokenText == "" {
		tokenText, _ = lookup(joinTokenVariable)
	}
	if tokenText == "" {
		return config, &visor.Refusal{Reason: "join needs a token: set " + joinTokenVariable + " or pass --token-file <path>."}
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
		return config, &visor.Refusal{Reason: fmt.Sprintf("A place takes at most %d labels.", joinMaximumLabels)}
	}
	for key, labelValue := range config.labels {
		if utf8.RuneCountInString(labelValue) > joinMaximumLabelRunes {
			return config, &visor.Refusal{Reason: fmt.Sprintf("The label %s is longer than %d characters.", key, joinMaximumLabelRunes)}
		}
		if !joinTextShowable(labelValue) {
			return config, &visor.Refusal{Reason: fmt.Sprintf("The label %s holds a control, formatting or line-break character, which Outer does not show to people or agents.", key)}
		}
	}
	if utf8.RuneCountInString(config.name) > joinMaximumNameRunes {
		return config, &visor.Refusal{Reason: fmt.Sprintf("--name is at most %d characters.", joinMaximumNameRunes)}
	}
	if !joinTextShowable(config.name) {
		return config, &visor.Refusal{Reason: "--name holds a control, formatting or line-break character, which Outer does not show to people or agents."}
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

type joinDialer struct {
	token joinToken
}

func (dialer joinDialer) dial(ctx context.Context) (*tls.Conn, error) {
	pin := strings.ToLower(dialer.token.Pin)
	var failures []string
	for _, address := range dialer.token.Addresses {
		attempt, cancel := context.WithTimeout(ctx, visor.DialTimeout)
		connection, err := (&tls.Dialer{Config: &tls.Config{
			InsecureSkipVerify: true,
			MinVersion:         tls.VersionTLS12,
			VerifyConnection: func(state tls.ConnectionState) error {
				if len(state.PeerCertificates) == 0 {
					return visor.ErrJoinRefused
				}
				digest := sha256.Sum256(state.PeerCertificates[0].Raw)
				if hex.EncodeToString(digest[:]) != pin {
					return &visor.Refusal{Reason: "The Gateway at " + address + " did not prove it is the Gateway that made this token: its certificate does not match the token's pin."}
				}
				return nil
			},
		}}).DialContext(attempt, "tcp", address)
		cancel()
		if err == nil {
			return connection.(*tls.Conn), nil
		}
		var refusal *visor.Refusal
		var unknown x509.UnknownAuthorityError
		if errors.As(err, &refusal) {
			return nil, refusal
		}
		if errors.As(err, &unknown) {
			return nil, &visor.Refusal{Reason: "The Gateway at " + address + " did not prove who it is."}
		}
		failures = append(failures, address+": "+visor.DescribeDialFailure(err))
	}
	return nil, &visor.Unreachable{Reason: "The Gateway could not be reached (" + strings.Join(failures, "; ") + "). Check that this machine is on the network the token names and that the Gateway is running."}
}

type dialedTransport struct {
	dialer joinDialer
}

func (transport dialedTransport) Control(ctx context.Context) (net.Conn, error) {
	return transport.dialer.dial(ctx)
}

func (transport dialedTransport) Stream(ctx context.Context, preamble map[string]string) (net.Conn, error) {
	connection, err := transport.dialer.dial(ctx)
	if err != nil {
		return nil, err
	}
	if err := visor.WriteLinkFrame(connection, preamble); err != nil {
		_ = connection.Close()
		return nil, err
	}
	return connection, nil
}

type outerLink struct {
	server  *visor.Server
	config  *joinConfiguration
	relays  *placeRelays
	fetch   *joinRuntimeFetch
	fetched map[string]bool
	told    string
}

func (link *outerLink) hooks() visor.LinkHooks {
	hooks := visor.LinkHooks{Resume: link.resume, Welcomed: link.welcomed, Answer: link.answer, Retry: link.retry}
	if link.config != nil {
		hooks.Hello = link.hello
	}
	if link.relays != nil {
		hooks.Capabilities = []string{relayCapability, relayHandoverCapability}
		hooks.Control = link.control
		hooks.Connected = link.relays.setConnected
	}
	return hooks
}

func (link *outerLink) hello() map[string]any {
	hostname, _ := os.Hostname()
	config := link.config
	runtimeRoot := link.server.RuntimeRoot()
	return map[string]any{
		"protocol":      outerLinkProtocol,
		"kind":          "hello",
		"tokenId":       config.token.TokenID,
		"secret":        config.token.Secret,
		"name":          config.name,
		"hostname":      hostname,
		"labels":        config.labels,
		"ephemeral":     config.ephemeral,
		"platform":      visor.Platform(),
		"architecture":  visor.Architecture(),
		"root":          os.Geteuid() == 0,
		"workspaceRoot": link.server.WorkspaceRoot(),
		"runtimeRoot":   runtimeRoot,
		"capabilities":  []string{visor.FolderReopenCapability, visor.FolderTakeOverCapability},
		"runtimes":      visor.HeldRuntimes(runtimeRoot),
		"runtimeFetch":  link.fetch,
	}
}

func (link *outerLink) resume(fields map[string]any) {
	if link.fetch != nil {
		fields["runtimeFetch"] = link.fetch
	}
}

func (link *outerLink) welcomed(fields map[string]json.RawMessage) {
	link.tellRuntime(visor.LinkField(fields, "runtime"))
}

func (link *outerLink) answer(kind string, fields map[string]json.RawMessage) (bool, error) {
	if kind != "fetch" {
		return false, nil
	}
	return true, &joinFetchAsked{digest: visor.LinkField(fields, "digest"), version: visor.LinkField(fields, "version"), address: visor.LinkField(fields, "address"), installCommand: visor.LinkField(fields, "installCommand")}
}

func (link *outerLink) retry(err error) (bool, error) {
	if link.fetchAsked(err) {
		return true, nil
	}
	var asked *joinFetchAsked
	if errors.As(err, &asked) {
		return false, &visor.Refusal{Reason: "The Gateway asked again for Outer " + asked.version + "'s runtime " + shortDigest(asked.digest) + " after this place fetched it."}
	}
	return false, err
}

func (link *outerLink) tellRuntime(digest string) {
	if digest == "" || digest == link.told {
		return
	}
	link.told = digest
	if link.fetch != nil && link.fetch.Digest == digest && link.fetch.Reason == "" {
		fmt.Fprintf(os.Stderr, "outer-exec-server join: the Gateway runs the runtime %s this place fetched.\n", shortDigest(digest))
		return
	}
	if slices.Contains(visor.HeldRuntimes(link.server.RuntimeRoot()), digest) {
		fmt.Fprintf(os.Stderr, "outer-exec-server join: this place holds the runtime %s the Gateway runs, so nothing was fetched or sent.\n", shortDigest(digest))
		return
	}
	fmt.Fprintf(os.Stderr, "outer-exec-server join: this place does not hold the runtime %s the Gateway runs, so no Task runs here until it does.\n", shortDigest(digest))
}

func (link *outerLink) fetchAsked(err error) bool {
	var asked *joinFetchAsked
	if !errors.As(err, &asked) {
		return false
	}
	if link.fetched == nil {
		link.fetched = map[string]bool{}
	}
	if link.fetched[asked.digest] {
		return false
	}
	link.fetched[asked.digest] = true
	fmt.Fprintf(os.Stderr, "outer-exec-server join: the Gateway runs Outer %s's runtime %s, which this place does not hold, so it fetches it from %s.\n", asked.version, shortDigest(asked.digest), asked.address)
	result := fetchJoinRuntime(link.server.RuntimeRoot(), asked)
	link.fetch = &result
	return true
}

func (link *outerLink) control(kind string, fields map[string]json.RawMessage, send func(any) error) {
	switch kind {
	case "relay_listen":
		if link.relays != nil {
			relayID, network, address := visor.LinkField(fields, "relayId"), visor.LinkField(fields, "network"), visor.LinkField(fields, "address")
			go func() {
				port, err := link.relays.listen(relayID, network, address)
				if err != nil {
					_ = send(map[string]any{"kind": "relay_refused", "relayId": relayID, "reason": "The place could not listen there: " + err.Error()})
					return
				}
				_ = send(map[string]any{"kind": "relay_listening", "relayId": relayID, "port": port})
			}()
		}
	case "relay_close":
		if link.relays != nil {
			link.relays.unlisten(visor.LinkField(fields, "relayId"))
		}
	case "relay_handover":
		if link.relays != nil {
			relayID, nonce, socketPath := visor.LinkField(fields, "relayId"), visor.LinkField(fields, "nonce"), visor.LinkField(fields, "socket")
			go func() {
				if err := link.relays.handOver(relayID, nonce, socketPath); err != nil {
					_ = send(map[string]any{"kind": "relay_kept", "relayId": relayID, "nonce": nonce, "reason": "The place could not hand its listener to Outer: " + err.Error()})
					return
				}
				_ = send(map[string]any{"kind": "relay_handed", "relayId": relayID, "nonce": nonce})
			}()
		}
	case "relay_accept":
		if link.relays != nil {
			link.relays.acceptOn(visor.LinkField(fields, "relayId"), "the Gateway asked it to")
		}
	}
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
	var released *visor.Released
	var refusal *visor.Refusal
	var unreachable *visor.Unreachable
	switch {
	case err == nil:
		return 0
	case errors.As(err, &released):
		fmt.Fprintln(os.Stderr, "outer-exec-server join: released: "+released.Reason)
		return 0
	case errors.Is(err, errJoinTimeout):
		fmt.Fprintln(os.Stderr, "outer-exec-server join: the timeout passed, so the place left Outer.")
		return 0
	case errors.Is(err, context.Canceled):
		fmt.Fprintln(os.Stderr, "outer-exec-server join: stopped, so the place left Outer.")
		return 0
	case errors.As(err, &refusal):
		reporter.report(joinRefusedLinePrefix + refusal.Reason)
		fmt.Fprintln(os.Stderr, "outer-exec-server join: refused: "+refusal.Reason)
		return 1
	case errors.As(err, &unreachable):
		reporter.report(joinRefusedLinePrefix + unreachable.Reason)
		fmt.Fprintln(os.Stderr, "outer-exec-server join: "+unreachable.Reason)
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
		return "", "", visor.ErrPrivateState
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
	if err := visor.PrivateStateDirectory(statePath); err != nil {
		return err
	}
	place := &outerServer{jobEnvironment: joinJobEnvironment(os.Environ(), config.envOnly, config.noEnv)}
	asRoot := os.Geteuid() == 0
	server, err := visor.New(visor.Options{
		RuntimeRoot:         statePath + ".runtime",
		EgressStatePath:     statePath,
		WorkspaceRoot:       visor.StreamWorkspaceRoot(statePath, asRoot),
		ReadOnlySystemTrust: !asRoot,
		CarryWork:           true,
		Extension:           outerExtension(place),
	})
	if err != nil {
		return err
	}
	place.server = server
	linkPackagedRuntimes(server.RuntimeRoot())
	defer server.Shutdown()
	signals, stopSignals := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopSignals()
	ctx, stop := context.WithCancelCause(signals)
	defer stop(nil)
	if config.timeout > 0 {
		timer := time.AfterFunc(config.timeout, func() { stop(errJoinTimeout) })
		defer timer.Stop()
	}
	outer := &outerLink{server: server, config: &config}
	link := visor.NewLink(server, dialedTransport{dialer: joinDialer{token: config.token}}, visor.LinkConfig{Name: outerName, Hooks: outer.hooks()})
	connection, err := link.Connect(ctx)
	if err != nil {
		return err
	}
	joined = true
	identity := link.Identity()
	reporter.report(joinAcceptedLinePrefix + identity.Name)
	fmt.Fprintf(os.Stderr, "outer-exec-server join: joined as %s (%s)\n", identity.Name, identity.PlaceID)
	served := make(chan error, 1)
	go func() {
		served <- link.Serve(ctx, statePath, 1_048_576)
	}()
	ended := link.Run(ctx, connection, visor.Retry{For: config.reconnectFor, First: config.retryFirst, Most: config.retryMost})
	link.End()
	stop(ended)
	<-served
	return ended
}
