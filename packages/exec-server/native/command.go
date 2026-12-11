package main

import (
	"bytes"
	"context"
	"encoding/binary"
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

	"github.com/outermachines/visor/guest"
)

const (
	commandProtocol              = "outer.exec-confined-command.v1"
	mcpServerProtocol            = "outer.exec-mcp-server.v1"
	commandSandboxExecutable     = "/usr/bin/sandbox-exec"
	commandLauncherEnvironment   = "OUTER_EXEC_COMMAND_LAUNCHER"
	commandSocketEnvironment     = "OUTER_EXEC_COMMAND_SOCKET"
	mcpLauncherEnvironment       = "OUTER_EXEC_MCP_LAUNCHER"
	mcpServerConfinedEnvironment = "OUTER_EXEC_MCP_CONFINED"
	runtimePackGenerationFile    = "managed-generation.json"
	maximumPackSeatbeltRules     = 8
	mcpClientChannelDescriptor   = 3
	maximumMcpServerPacks        = 8
	maximumCommandRequestBytes   = 1_048_576
	mcpRequesterReceived         = 1
	maximumCommandAncestorDepth  = 64
	commandRefusedExitCode       = 126
)

var commandWritableDevices = []string{"/dev/null", "/dev/zero", "/dev/random", "/dev/urandom", "/dev/stdout", "/dev/stderr", "/dev/tty"}

var commandWritableDevicePrefixes = []string{"/dev/fd/", "/dev/ttys"}

var commandPrivateAliases = []string{"/tmp", "/var", "/etc"}

const commandDeveloperToolCache = `(allow file-write* (regex #"^(/private)?/var/folders/[^/]+/[^/]+/T/xcrun_db(-[^/]+)?$"))`

type commandRules struct {
	Profile             string   `json:"profile"`
	ReadViews           []string `json:"readViews"`
	WritablePaths       []string `json:"writablePaths"`
	DeniedSocketFolders []string `json:"deniedSocketFolders,omitempty"`
}

type mcpServerRules struct {
	Boundary  []string `json:"boundary"`
	PackStore string   `json:"packStore,omitempty"`
}

type mcpServerRequest struct {
	Protocol    string   `json:"protocol"`
	Cwd         string   `json:"cwd"`
	Environment []string `json:"environment"`
	Packs       []string `json:"packs"`
	Arguments   []string `json:"arguments"`
}

type commandRequest struct {
	Protocol      string   `json:"protocol"`
	WritableRoots []string `json:"writableRoots"`
	Network       bool     `json:"network"`
	Cwd           string   `json:"cwd"`
	Environment   []string `json:"environment"`
	Arguments     []string `json:"arguments"`
}

type commandResult struct {
	ExitCode   int    `json:"exitCode"`
	ExitSignal string `json:"exitSignal,omitempty"`
	Refused    string `json:"refused,omitempty"`
}

type execCommandState struct {
	mu                  sync.Mutex
	socket              string
	executable          string
	deniedSocketFolders []string
	groups              map[int]struct{}
}

var errCommandRefused = errors.New("command_refused")

var (
	packSeatbeltMachService       = regexp.MustCompile(`^\^(?:[A-Za-z0-9-]+\\\.){2,}(?:[A-Za-z0-9.\\\[\]-][A-Za-z0-9.\\\[\]+*-]*)?\$$`)
	packSeatbeltSystemMachService = regexp.MustCompile(`^\^com\\\.apple\\\.`)
	packSeatbeltIokitClass        = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]*$`)
)

type runtimePackGeneration struct {
	PackID   string `json:"packId"`
	Seatbelt *struct {
		MachServices     []string `json:"machServices"`
		IokitUserClients []string `json:"iokitUserClients"`
	} `json:"seatbelt"`
}

func validCommandPaths(paths []string) bool {
	if len(paths) > visor.MaxProcessArguments {
		return false
	}
	for _, path := range paths {
		if !visor.ValidAbsolutePath(path) || strings.ContainsFunc(path, func(character rune) bool { return character < 0x20 }) {
			return false
		}
	}
	return true
}

func validCommandRules(rules *commandRules) bool {
	if rules != nil && rules.Profile != "" {
		return rules.ReadViews == nil && rules.WritablePaths == nil && strings.IndexByte(rules.Profile, 0) < 0
	}
	return rules == nil || (rules.ReadViews != nil && rules.WritablePaths != nil && validCommandPaths(rules.ReadViews) && validCommandPaths(rules.WritablePaths))
}

func validMcpServerRules(rules *mcpServerRules) bool {
	if rules == nil {
		return true
	}
	if rules.Boundary == nil || len(rules.Boundary) > visor.MaxProcessArguments {
		return false
	}
	if len(rules.Boundary) > 0 && !visor.ValidAbsolutePath(rules.Boundary[0]) {
		return false
	}
	if rules.PackStore != "" && !visor.ValidAbsolutePath(rules.PackStore) {
		return false
	}
	for _, argument := range rules.Boundary {
		if strings.IndexByte(argument, 0) >= 0 {
			return false
		}
	}
	return true
}

func ownExecutable() (string, error) {
	executable, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.EvalSymlinks(executable)
}

func (place *outerServer) localEnvironment(fields *outerSpawnFields) []string {
	state := &place.commands
	environment := []string{}
	if fields.CommandRules != nil && state.socket != "" {
		environment = append(environment, commandLauncherEnvironment+"="+state.executable, commandSocketEnvironment+"="+state.socket)
	}
	if fields.McpServers != nil {
		if executable, err := ownExecutable(); err == nil {
			environment = append(environment, mcpLauncherEnvironment+"="+executable)
		}
	}
	return environment
}

func commandLiteral(value string) string {
	return `"` + strings.ReplaceAll(strings.ReplaceAll(value, `\`, `\\`), `"`, `\"`) + `"`
}

func commandPathForms(path string) []string {
	forms := []string{path}
	for _, alias := range commandPrivateAliases {
		if path == alias || strings.HasPrefix(path, alias+"/") {
			forms = append(forms, "/private"+path)
		}
	}
	if resolved, err := filepath.EvalSymlinks(path); err == nil && resolved != path {
		forms = append(forms, resolved)
	}
	return forms
}

func commandSubpaths(paths []string) string {
	seen := map[string]bool{}
	filters := []string{}
	for _, path := range paths {
		for _, form := range commandPathForms(path) {
			if !seen[form] {
				seen[form] = true
				filters = append(filters, "(subpath "+commandLiteral(form)+")")
			}
		}
	}
	return strings.Join(filters, " ")
}

func commandCanonicalPath(path string) string {
	cleaned := filepath.Clean(path)
	if resolved, err := filepath.EvalSymlinks(cleaned); err == nil {
		return resolved
	}
	parent := filepath.Dir(cleaned)
	if parent == cleaned {
		return cleaned
	}
	return filepath.Join(commandCanonicalPath(parent), filepath.Base(cleaned))
}

func commandCanonicalWithin(path string, roots []string) bool {
	for _, root := range roots {
		canonicalRoot := commandCanonicalPath(root)
		if path == canonicalRoot || strings.HasPrefix(path, strings.TrimSuffix(canonicalRoot, "/")+"/") {
			return true
		}
	}
	return false
}

func commandViewsBelow(views []string, roots []string) []string {
	below := []string{}
	for _, view := range views {
		canonical := commandCanonicalPath(view)
		inside, holdsRoot := false, false
		for _, root := range roots {
			if strings.HasPrefix(canonical, strings.TrimSuffix(root, "/")+"/") {
				inside = true
			}
			if root == canonical || strings.HasPrefix(root, strings.TrimSuffix(canonical, "/")+"/") {
				holdsRoot = true
			}
		}
		if inside && !holdsRoot {
			below = append(below, view)
		}
	}
	return below
}

func commandProfile(request commandRequest, rules commandRules, extraDeniedSocketFolders []string) string {
	deniedSockets := []string{}
	seenDenied := map[string]bool{}
	for _, folder := range slices.Concat(rules.DeniedSocketFolders, extraDeniedSocketFolders) {
		if folder == "" || !visor.ValidAbsolutePath(folder) {
			continue
		}
		if !seenDenied[folder] {
			seenDenied[folder] = true
			deniedSockets = append(deniedSockets, folder)
		}
	}
	deniedSocketClause := ""
	if len(deniedSockets) > 0 {
		deniedSocketClause = "(deny file-write* network-outbound network-inbound network-bind " + commandSubpaths(deniedSockets) + ")"
	}
	if rules.Profile != "" {
		if deniedSocketClause != "" {
			return rules.Profile + " " + deniedSocketClause
		}
		return rules.Profile
	}
	devices := []string{}
	for _, device := range commandWritableDevices {
		devices = append(devices, "(literal "+commandLiteral(device)+")")
	}
	for _, prefix := range commandWritableDevicePrefixes {
		devices = append(devices, "(prefix "+commandLiteral(prefix)+")")
	}
	profile := []string{"(version 1)", "(allow default)", "(deny file-write*)", "(allow file-write* " + strings.Join(devices, " ") + ")", commandDeveloperToolCache}
	if len(request.WritableRoots) > 0 {
		profile = append(profile, "(allow file-write* "+commandSubpaths(request.WritableRoots)+")")
	}
	if len(rules.ReadViews) > 0 {
		profile = append(profile, "(deny file-write* "+commandSubpaths(rules.ReadViews)+")")
		own := []string{}
		ownRoots := []string{}
		seen := map[string]bool{}
		for _, root := range request.WritableRoots {
			canonical := commandCanonicalPath(root)
			if !seen[canonical] && commandCanonicalWithin(canonical, rules.WritablePaths) {
				seen[canonical] = true
				own = append(own, "(subpath "+commandLiteral(canonical)+")")
				ownRoots = append(ownRoots, canonical)
			}
		}
		if len(own) > 0 {
			profile = append(profile, "(allow file-write* "+strings.Join(own, " ")+")")
			if inside := commandViewsBelow(rules.ReadViews, ownRoots); len(inside) > 0 {
				profile = append(profile, "(deny file-write* "+commandSubpaths(inside)+")")
			}
		}
	}
	if !request.Network {
		profile = append(profile, "(deny network*)", "(allow network* (remote unix-socket))", "(allow network* (local unix-socket))")
	}
	if deniedSocketClause != "" {
		profile = append(profile, deniedSocketClause)
	}
	return strings.Join(profile, " ")
}

func validCommandRequest(request commandRequest) bool {
	if request.Protocol != commandProtocol || len(request.Arguments) == 0 || len(request.Arguments) > visor.MaxProcessArguments || len(request.Environment) > visor.MaxProcessEnvironmentEntries {
		return false
	}
	if !validCommandPaths(request.WritableRoots) || !visor.ValidAbsolutePath(request.Cwd) || !visor.ValidAbsolutePath(request.Arguments[0]) {
		return false
	}
	for _, argument := range request.Arguments {
		if strings.IndexByte(argument, 0) >= 0 {
			return false
		}
	}
	for _, entry := range request.Environment {
		name, _, found := strings.Cut(entry, "=")
		if !found || name == "" || strings.IndexByte(entry, 0) >= 0 {
			return false
		}
	}
	return true
}

func writeCommandFrame(connection net.Conn, value any) error {
	payload, err := json.Marshal(value)
	if err != nil {
		return err
	}
	frame := make([]byte, 4+len(payload))
	binary.BigEndian.PutUint32(frame, uint32(len(payload)))
	copy(frame[4:], payload)
	_, err = connection.Write(frame)
	return err
}

func readLocalFrame(connection io.Reader, buffered []byte) ([]byte, error) {
	for len(buffered) < 4 {
		chunk := make([]byte, 4-len(buffered))
		count, err := connection.Read(chunk)
		if err != nil {
			return nil, visor.ErrFrameTruncated
		}
		buffered = append(buffered, chunk[:count]...)
	}
	length := binary.BigEndian.Uint32(buffered[:4])
	if length == 0 || length > maximumCommandRequestBytes {
		return nil, visor.ErrFrameTooLarge
	}
	payload := buffered[4:]
	if uint32(len(payload)) > length {
		return nil, visor.ErrInvalidFrame
	}
	rest := make([]byte, int(length)-len(payload))
	if _, err := io.ReadFull(connection, rest); err != nil {
		return nil, visor.ErrFrameTruncated
	}
	return append(payload, rest...), nil
}

func decodeLocalFrame(payload []byte, value any) error {
	decoder := json.NewDecoder(bytes.NewReader(payload))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(value); err != nil {
		return visor.ErrInvalidFrame
	}
	return nil
}

func readCommandFrame(connection io.Reader, buffered []byte, value any) error {
	payload, err := readLocalFrame(connection, buffered)
	if err != nil {
		return err
	}
	return decodeLocalFrame(payload, value)
}

func receivedFiles(control []byte) []*os.File {
	messages, err := syscall.ParseSocketControlMessage(control)
	if err != nil {
		return nil
	}
	files := []*os.File{}
	for _, message := range messages {
		descriptors, err := syscall.ParseUnixRights(&message)
		if err != nil {
			continue
		}
		for _, descriptor := range descriptors {
			syscall.CloseOnExec(descriptor)
			files = append(files, os.NewFile(uintptr(descriptor), "command"))
		}
	}
	return files
}

func (place *outerServer) commandRulesOf(processID int) (commandRules, bool) {
	started := map[int]*commandRules{}
	for _, process := range place.server.Running() {
		if process.Direct {
			started[process.PID] = commandRulesOfData(process.Data)
		}
	}
	parents, err := parentProcessIDs()
	if err != nil {
		return commandRules{}, false
	}
	current := processID
	for depth := 0; depth < maximumCommandAncestorDepth && current > 1; depth++ {
		if rules, found := started[current]; found {
			if rules == nil {
				return commandRules{}, false
			}
			return *rules, true
		}
		current = parents[current]
	}
	return commandRules{}, false
}

func (place *outerServer) holdCommandGroup(group int, held bool) {
	state := &place.commands
	state.mu.Lock()
	defer state.mu.Unlock()
	if state.groups == nil {
		state.groups = map[int]struct{}{}
	}
	if held {
		state.groups[group] = struct{}{}
	} else {
		delete(state.groups, group)
	}
}

func (place *outerServer) stopCommands() {
	state := &place.commands
	state.mu.Lock()
	defer state.mu.Unlock()
	for group := range state.groups {
		_ = visor.DirectGroup(group).Signal(syscall.SIGKILL)
	}
}

func validMcpServerRequest(request mcpServerRequest) bool {
	if request.Protocol != mcpServerProtocol || len(request.Arguments) == 0 || len(request.Arguments) > visor.MaxProcessArguments || len(request.Environment) > visor.MaxProcessEnvironmentEntries || request.Packs == nil || len(request.Packs) > maximumMcpServerPacks {
		return false
	}
	if !visor.ValidAbsolutePath(request.Cwd) || !visor.ValidAbsolutePath(request.Arguments[0]) {
		return false
	}
	for _, argument := range request.Arguments {
		if strings.IndexByte(argument, 0) >= 0 {
			return false
		}
	}
	for _, entry := range request.Environment {
		name, _, found := strings.Cut(entry, "=")
		if !found || name == "" || strings.IndexByte(entry, 0) >= 0 {
			return false
		}
	}
	return true
}

func (place *outerServer) confinedCommand(connection *net.UnixConn) func([]byte) (*exec.Cmd, string) {
	return func(payload []byte) (*exec.Cmd, string) {
		var request commandRequest
		if decodeLocalFrame(payload, &request) != nil || !validCommandRequest(request) {
			return nil, "The exec server refused a command it could not read."
		}
		peer, err := peerProcessID(connection)
		if err != nil {
			return nil, "The exec server could not tell which process asked for this command."
		}
		rules, found := place.commandRulesOf(peer)
		if !found {
			return nil, "The exec server starts commands only for the processes it started under this environment's profile."
		}
		command := exec.Command(commandSandboxExecutable, append([]string{"-p", commandProfile(request, rules, place.commands.deniedSocketFolders)}, request.Arguments...)...)
		command.Dir, command.Env = request.Cwd, request.Environment
		return command, ""
	}
}

func mcpServerPackWithin(store string, pack string) bool {
	if store == "" || filepath.Clean(pack) != pack {
		return false
	}
	relative, err := filepath.Rel(store, pack)
	if err != nil {
		return false
	}
	parts := strings.Split(relative, string(filepath.Separator))
	if len(parts) != 2 || parts[1] != "files" || len(parts[0]) != 64 || strings.Trim(parts[0], "0123456789abcdef") != "" {
		return false
	}
	info, err := os.Stat(pack)
	return err == nil && info.IsDir()
}

func mcpServerPackSeatbelt(pack string) ([]string, string) {
	unreadable := "The exec server could not read the sandbox rules a runtime pack declares."
	payload, err := os.ReadFile(filepath.Join(filepath.Dir(pack), runtimePackGenerationFile))
	if err != nil {
		return nil, unreadable
	}
	var generation runtimePackGeneration
	if json.Unmarshal(payload, &generation) != nil {
		return nil, unreadable
	}
	declared := generation.Seatbelt
	if declared == nil {
		return []string{}, ""
	}
	if len(declared.MachServices) > maximumPackSeatbeltRules || len(declared.IokitUserClients) > maximumPackSeatbeltRules {
		return nil, fmt.Sprintf("The runtime pack %q declares more than %d Mach services or IOKit user clients.", generation.PackID, maximumPackSeatbeltRules)
	}
	rules := []string{}
	for _, service := range declared.MachServices {
		if !packSeatbeltMachService.MatchString(service) || packSeatbeltSystemMachService.MatchString(service) {
			return nil, fmt.Sprintf("The runtime pack %q declares the Mach service pattern %q, which does not begin with ^ and a literal reverse-DNS prefix of two or more labels such as ^org\\.chromium\\., or names Apple's own com.apple services, so the exec server starts no MCP server granted it.", generation.PackID, service)
		}
		rules = append(rules, `(allow mach-register mach-lookup (global-name-regex #"`+service+`"))`)
	}
	for _, class := range declared.IokitUserClients {
		if !packSeatbeltIokitClass.MatchString(class) {
			return nil, fmt.Sprintf("The runtime pack %q declares the IOKit user client %q, which is not a class name.", generation.PackID, class)
		}
		rules = append(rules, `(allow iokit-open (iokit-user-client-class "`+class+`"))`)
	}
	return rules, ""
}

func mcpServerPackProfile(packs []string, seatbelt []string) string {
	subpaths := commandSubpaths(packs)
	seen := map[string]bool{}
	ancestors := []string{}
	for _, pack := range packs {
		for _, form := range commandPathForms(pack) {
			for parent := filepath.Dir(form); !seen[parent]; parent = filepath.Dir(parent) {
				seen[parent] = true
				ancestors = append(ancestors, "(literal "+commandLiteral(parent)+")")
				if parent == "/" {
					break
				}
			}
		}
	}
	return strings.Join(append([]string{
		"(allow file-read* " + subpaths + ")",
		"(allow file-map-executable " + subpaths + ")",
		"(allow process-exec " + subpaths + ")",
		"(allow file-read-metadata " + strings.Join(ancestors, " ") + ")",
	}, seatbelt...), " ")
}

func isBwrapBoundary(launch []string) bool {
	return len(launch) > 0 && launch[len(launch)-1] == "--" && slices.Contains(launch[:len(launch)-1], "/usr/bin/bwrap")
}

func mcpServerBoundary(boundary []string, packs []string, seatbelt []string) ([]string, bool) {
	launch := slices.Clone(boundary)
	if len(packs) == 0 || len(launch) == 0 {
		return launch, true
	}
	if len(launch) == 3 && launch[0] == commandSandboxExecutable && launch[1] == "-p" {
		launch[2] = launch[2] + " " + mcpServerPackProfile(packs, seatbelt)
		return launch, true
	}
	if !isBwrapBoundary(launch) {
		return nil, false
	}
	last := len(launch) - 1
	binds := []string{}
	for _, pack := range packs {
		binds = append(binds, "--ro-bind", pack, pack)
	}
	return slices.Concat(launch[:last], binds, launch[last:]), true
}

func mcpServerCommand(rules mcpServerRules) func([]byte) (*exec.Cmd, string) {
	return func(payload []byte) (*exec.Cmd, string) {
		var request mcpServerRequest
		if decodeLocalFrame(payload, &request) != nil || !validMcpServerRequest(request) {
			return nil, "The exec server refused an MCP server it could not read."
		}
		seatbelt := []string{}
		for _, pack := range request.Packs {
			if !mcpServerPackWithin(rules.PackStore, pack) {
				return nil, "The exec server gives an MCP server only runtime packs of this computer's store."
			}
			declared, refusal := mcpServerPackSeatbelt(pack)
			if refusal != "" {
				return nil, refusal
			}
			seatbelt = append(seatbelt, declared...)
		}
		boundary, admitted := mcpServerBoundary(rules.Boundary, request.Packs, seatbelt)
		if !admitted {
			return nil, "This environment's boundary cannot admit an MCP server's runtime packs."
		}
		if isBwrapBoundary(boundary) {
			last := len(boundary) - 1
			bwrapExtra := []string{"--clearenv", "--chdir", request.Cwd}
			for _, entry := range request.Environment {
				name, value, ok := strings.Cut(entry, "=")
				if !ok || name == "" {
					continue
				}
				bwrapExtra = append(bwrapExtra, "--setenv", name, value)
			}
			bwrapExtra = append(bwrapExtra, "--setenv", mcpServerConfinedEnvironment, "1")
			launch := slices.Concat(boundary[:last], bwrapExtra, boundary[last:], request.Arguments)
			command := exec.Command(launch[0], launch[1:]...)
			command.Dir = "/"
			command.Env = []string{"PATH=/usr/bin:/bin", "LANG=C"}
			return command, ""
		}
		launch := append(boundary, request.Arguments...)
		command := exec.Command(launch[0], launch[1:]...)
		command.Dir, command.Env = request.Cwd, request.Environment
		if len(rules.Boundary) > 0 {
			command.Env = append(slices.Clone(request.Environment), mcpServerConfinedEnvironment+"=1")
		}
		return command, ""
	}
}

func localChannelPair() (*net.UnixConn, *os.File, error) {
	syscall.ForkLock.RLock()
	pair, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM, 0)
	if err == nil {
		syscall.CloseOnExec(pair[0])
		syscall.CloseOnExec(pair[1])
	}
	syscall.ForkLock.RUnlock()
	if err != nil {
		return nil, nil, err
	}
	own := os.NewFile(uintptr(pair[0]), "mcp-channel")
	defer own.Close()
	runner := os.NewFile(uintptr(pair[1]), "mcp-channel-runner")
	connection, err := net.FileConn(own)
	if err != nil {
		_ = runner.Close()
		return nil, nil, err
	}
	channel, isUnix := connection.(*net.UnixConn)
	if !isUnix {
		_ = connection.Close()
		_ = runner.Close()
		return nil, nil, errCommandRefused
	}
	return channel, runner, nil
}

func (place *outerServer) serveMcpChannel(channel *net.UnixConn, rules mcpServerRules) {
	defer channel.Close()
	for {
		head := make([]byte, 1)
		control := make([]byte, syscall.CmsgSpace(4*4))
		count, controlCount, _, _, err := channel.ReadMsgUnix(head, control)
		if err != nil || count == 0 {
			return
		}
		files := receivedFiles(control[:controlCount])
		if len(files) != 1 {
			for _, file := range files {
				_ = file.Close()
			}
			continue
		}
		connection, err := net.FileConn(files[0])
		_ = files[0].Close()
		if err != nil {
			continue
		}
		if requester, isUnix := connection.(*net.UnixConn); isUnix {
			go place.serveAcknowledgedLocal(requester, mcpServerCommand(rules))
		} else {
			_ = connection.Close()
		}
	}
}

func (place *outerServer) serveAcknowledgedLocal(connection *net.UnixConn, start func([]byte) (*exec.Cmd, string)) {
	if _, err := connection.Write([]byte{mcpRequesterReceived}); err != nil {
		_ = connection.Close()
		return
	}
	place.serveLocal(connection, start)
}

func (place *outerServer) serveLocal(connection *net.UnixConn, start func([]byte) (*exec.Cmd, string)) {
	defer connection.Close()
	refuse := func(message string) {
		_ = writeCommandFrame(connection, commandResult{ExitCode: commandRefusedExitCode, Refused: message})
	}
	_ = connection.SetReadDeadline(time.Now().Add(visor.ConnectionDeadline))
	head := make([]byte, 65_536)
	control := make([]byte, syscall.CmsgSpace(3*4))
	count, controlCount, _, _, err := connection.ReadMsgUnix(head, control)
	if err != nil {
		return
	}
	files := receivedFiles(control[:controlCount])
	defer func() {
		for _, file := range files {
			_ = file.Close()
		}
	}()
	payload, err := readLocalFrame(connection, head[:count])
	if err != nil || len(files) != 3 {
		refuse("The exec server refused a request it could not read.")
		return
	}
	_ = connection.SetReadDeadline(time.Time{})
	command, refusal := start(payload)
	if command == nil {
		refuse(refusal)
		return
	}
	command.Stdin, command.Stdout, command.Stderr = files[0], files[1], files[2]
	command.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := command.Start(); err != nil {
		refuse("The exec server could not start this process.")
		return
	}
	group := command.Process.Pid
	place.holdCommandGroup(group, true)
	for _, file := range files {
		_ = file.Close()
	}
	files = nil
	var stopping sync.Mutex
	finished := false
	go func() {
		_, _ = io.Copy(io.Discard, connection)
		stopping.Lock()
		defer stopping.Unlock()
		if finished {
			return
		}
		_ = syscall.Kill(-group, syscall.SIGTERM)
		time.AfterFunc(visor.ProcessStopDelay, func() {
			stopping.Lock()
			defer stopping.Unlock()
			if !finished {
				_ = syscall.Kill(-group, syscall.SIGKILL)
			}
		})
	}()
	waitErr := command.Wait()
	stopping.Lock()
	_ = visor.DirectGroup(group).Signal(syscall.SIGKILL)
	finished = true
	stopping.Unlock()
	place.holdCommandGroup(group, false)
	result := commandResult{}
	var exited *exec.ExitError
	if errors.As(waitErr, &exited) {
		result.ExitCode = exited.ExitCode()
		if status, ok := exited.Sys().(syscall.WaitStatus); ok && status.Signaled() {
			result.ExitSignal = visor.SignalName(status.Signal())
			result.ExitCode = 128 + int(status.Signal())
		}
	} else if waitErr != nil {
		result.ExitCode = -1
	}
	_ = writeCommandFrame(connection, result)
}

func (place *outerServer) listenForCommands(ctx context.Context, socket string) error {
	executable, err := ownExecutable()
	if err != nil {
		return visor.ErrListenerClosed
	}
	_ = os.Remove(socket)
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		return visor.ErrListenerClosed
	}
	listener.SetUnlinkOnClose(true)
	if err := os.Chmod(socket, 0o600); err != nil {
		_ = listener.Close()
		return visor.ErrListenerClosed
	}
	place.commands.socket, place.commands.executable, place.commands.groups = socket, executable, map[int]struct{}{}
	go func() {
		<-ctx.Done()
		_ = listener.Close()
		place.stopCommands()
	}()
	go func() {
		for {
			connection, err := listener.AcceptUnix()
			if err != nil {
				return
			}
			go place.serveLocal(connection, place.confinedCommand(connection))
		}
	}()
	return nil
}

func parseCommandArguments(arguments []string) (string, commandRequest, bool) {
	request := commandRequest{Protocol: commandProtocol, WritableRoots: []string{}}
	socket := ""
	for index := 0; index < len(arguments); index++ {
		switch arguments[index] {
		case "--socket", "--root":
			if index+1 >= len(arguments) {
				return "", request, false
			}
			if arguments[index] == "--socket" {
				socket = arguments[index+1]
			} else {
				request.WritableRoots = append(request.WritableRoots, arguments[index+1])
			}
			index++
		case "--network":
			request.Network = true
		case "--":
			request.Arguments = arguments[index+1:]
			return socket, request, socket != "" && len(request.Arguments) > 0
		default:
			return "", request, false
		}
	}
	return "", request, false
}

func dialExecServer(socket string) (*net.UnixConn, error) {
	return net.DialUnix("unix", nil, &net.UnixAddr{Name: socket, Net: "unix"})
}

func runCommand(arguments []string) int {
	socket, request, ok := parseCommandArguments(arguments)
	if !ok {
		fmt.Fprintln(os.Stderr, "exec-server:invalid_configuration")
		return 2
	}
	cwd, err := os.Getwd()
	if err != nil {
		fmt.Fprintln(os.Stderr, "exec-server: this command's working folder cannot be read")
		return commandRefusedExitCode
	}
	request.Cwd, request.Environment = cwd, os.Environ()
	connection, err := dialExecServer(socket)
	if err != nil {
		fmt.Fprintln(os.Stderr, "exec-server: the exec server that starts this environment's commands cannot be reached")
		return commandRefusedExitCode
	}
	return relayToExecServer(connection, request)
}

func mcpChannelConnection() (*net.UnixConn, error) {
	channelFile := os.NewFile(mcpClientChannelDescriptor, "mcp-channel")
	if channelFile == nil {
		return nil, errCommandRefused
	}
	channelConnection, err := net.FileConn(channelFile)
	_ = channelFile.Close()
	if err != nil {
		return nil, err
	}
	defer channelConnection.Close()
	channel, isUnix := channelConnection.(*net.UnixConn)
	if !isUnix {
		return nil, errCommandRefused
	}
	pair, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM, 0)
	if err != nil {
		return nil, err
	}
	own := os.NewFile(uintptr(pair[0]), "mcp-server")
	defer own.Close()
	peer := os.NewFile(uintptr(pair[1]), "mcp-server-peer")
	defer peer.Close()
	_, _, err = channel.WriteMsgUnix([]byte{0}, syscall.UnixRights(pair[1]), nil)
	if err != nil {
		return nil, err
	}
	connection, err := net.FileConn(own)
	if err != nil {
		return nil, err
	}
	requester, isUnix := connection.(*net.UnixConn)
	if !isUnix {
		_ = connection.Close()
		return nil, errCommandRefused
	}
	received := make([]byte, 1)
	_ = requester.SetReadDeadline(time.Now().Add(visor.ConnectionDeadline))
	if _, err := io.ReadFull(requester, received); err != nil || received[0] != mcpRequesterReceived {
		_ = requester.Close()
		return nil, errCommandRefused
	}
	_ = requester.SetReadDeadline(time.Time{})
	return requester, nil
}

func parseMcpServerArguments(arguments []string) ([]string, []string, bool) {
	packs := []string{}
	for index := 0; index < len(arguments); index++ {
		switch arguments[index] {
		case "--pack":
			if index+1 >= len(arguments) {
				return nil, nil, false
			}
			packs = append(packs, arguments[index+1])
			index++
		case "--":
			return packs, arguments[index+1:], index+1 < len(arguments)
		default:
			return nil, nil, false
		}
	}
	return nil, nil, false
}

func runMcpServer(arguments []string) int {
	packs, launch, ok := parseMcpServerArguments(arguments)
	if !ok {
		fmt.Fprintln(os.Stderr, "exec-server:invalid_configuration")
		return 2
	}
	cwd, err := os.Getwd()
	if err != nil {
		fmt.Fprintln(os.Stderr, "exec-server: this MCP server's working folder cannot be read")
		return commandRefusedExitCode
	}
	connection, err := mcpChannelConnection()
	if err != nil {
		fmt.Fprintln(os.Stderr, "exec-server: this process holds no channel to the exec server of its environment")
		return commandRefusedExitCode
	}
	return relayToExecServer(connection, mcpServerRequest{Protocol: mcpServerProtocol, Cwd: cwd, Environment: os.Environ(), Packs: packs, Arguments: launch})
}

func relayToExecServer(connection *net.UnixConn, request any) int {
	defer connection.Close()
	payload, err := json.Marshal(request)
	if err != nil || len(payload) > maximumCommandRequestBytes {
		fmt.Fprintln(os.Stderr, "exec-server: this process is too large to start")
		return commandRefusedExitCode
	}
	frame := make([]byte, 4+len(payload))
	binary.BigEndian.PutUint32(frame, uint32(len(payload)))
	copy(frame[4:], payload)
	written, _, err := connection.WriteMsgUnix(frame, syscall.UnixRights(0, 1, 2), nil)
	if err == nil && written < len(frame) {
		_, err = connection.Write(frame[written:])
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "exec-server: this process could not be sent to the exec server")
		return commandRefusedExitCode
	}
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	received := make(chan syscall.Signal, 1)
	go func() {
		caught := <-signals
		if number, isSignal := caught.(syscall.Signal); isSignal {
			received <- number
		}
		_ = connection.Close()
	}()
	var result commandResult
	if err := readCommandFrame(connection, nil, &result); err != nil {
		select {
		case number := <-received:
			return 128 + int(number)
		default:
		}
		fmt.Fprintln(os.Stderr, "exec-server: the exec server stopped this process")
		return commandRefusedExitCode
	}
	if result.Refused != "" {
		fmt.Fprintln(os.Stderr, "exec-server: "+result.Refused)
	}
	return result.ExitCode
}
