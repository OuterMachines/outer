package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const maximumProcessInstallChunkBytes = 784_896
const maximumRuntimeArtifactBytes = int64(536_870_912)
const maximumProcessAdmissionBytes = 65_536
const maximumProcessArguments = 4_096
const maximumProcessEnvironmentEntries = 4_096
const maximumVerifiedRuntimeArtifacts = 4
const processStopDelay = time.Second
const handedOverAdoptionBound = 30 * time.Second
const backgroundJobsCheck = time.Second

var errProcessRefused = errors.New("process_refused")
var errStartUnanswered = errors.New("start_unanswered")

type execProcessRequest struct {
	Protocol       string          `json:"protocol"`
	CommandID      string          `json:"commandId"`
	LeaseID        string          `json:"leaseId"`
	Epoch          uint64          `json:"epoch"`
	Action         string          `json:"action"`
	ProcessID      string          `json:"processId"`
	ArtifactDigest string          `json:"artifactDigest,omitempty"`
	Offset         int64           `json:"offset,omitempty"`
	Data           string          `json:"data,omitempty"`
	Final          bool            `json:"final,omitempty"`
	Admission      string          `json:"admission,omitempty"`
	TimeoutMs      uint64          `json:"timeoutMs,omitempty"`
	EgressID       string          `json:"egressId,omitempty"`
	StdoutOffset   int64           `json:"stdoutOffset,omitempty"`
	Resume         bool            `json:"resume,omitempty"`
	Opening        uint64          `json:"opening,omitempty"`
	StderrOffset   int64           `json:"stderrOffset,omitempty"`
	Executable     string          `json:"executable,omitempty"`
	Arguments      []string        `json:"arguments,omitempty"`
	Environment    []string        `json:"environment,omitempty"`
	Cwd            string          `json:"cwd,omitempty"`
	JobEnvironment bool            `json:"jobEnvironment,omitempty"`
	CommandRules   *commandRules   `json:"commandRules,omitempty"`
	McpServers     *mcpServerRules `json:"mcpServers,omitempty"`
	BackgroundJobs string          `json:"backgroundJobs,omitempty"`
	CommandHost    bool            `json:"commandHost,omitempty"`
	Within         string          `json:"within,omitempty"`
}

type execProcessResponse struct {
	Protocol       string  `json:"protocol"`
	CommandID      string  `json:"commandId"`
	LeaseID        string  `json:"leaseId"`
	Epoch          uint64  `json:"epoch"`
	ProcessID      string  `json:"processId"`
	State          string  `json:"state"`
	Offset         int64   `json:"offset"`
	Stdout         string  `json:"stdout"`
	Stderr         string  `json:"stderr"`
	StdoutOffset   int64   `json:"stdoutOffset"`
	StderrOffset   int64   `json:"stderrOffset"`
	ExitCode       *int    `json:"exitCode"`
	ExitSignal     string  `json:"exitSignal,omitempty"`
	PID            *int    `json:"pid"`
	ArtifactDigest *string `json:"artifactDigest"`
	HoldMs         *int64  `json:"holdMs,omitempty"`
	RssBytes       *int64  `json:"rssBytes,omitempty"`
	CPUTimeMs      *int64  `json:"cpuTimeMs,omitempty"`
	Jobs           bool    `json:"jobs,omitempty"`
}

type execProcess struct {
	id             string
	leaseID        string
	epoch          uint64
	stdin          io.WriteCloser
	stdout         *execProcessOutput
	stderr         *execProcessOutput
	stream         *execProcessStream
	cancel         context.CancelFunc
	done           chan struct{}
	exitCode       int
	exitSignal     string
	timedOut       bool
	pid            int
	artifactDigest string
	attached       bool
	handedOver     bool
	awaitsAdoption bool
	stopped        bool
	commands       *commandRules
	mcpChannel     *net.UnixConn
	keepsJobs      bool
	leftJobs       bool
	stopRound      uint64
	group          processGroup
	host           *commandHostChannel
}

type execRuntimeState struct {
	mu        sync.Mutex
	root      string
	attached  string
	process   *execProcess
	shared    bool
	joined    map[string]*execProcess
	uploads   map[string]*execRuntimeUpload
	verified  map[string]workspaceFileStamp
	jobsMu    sync.Mutex
	jobs      map[string]processGroup
	stopRound uint64
}

type execRuntimeUpload struct {
	file   *os.File
	digest string
	offset int64
}

func decodeProcess(fields map[string]json.RawMessage) (execProcessRequest, error) {
	protocol, err := decodeString(fields["protocol"])
	if err != nil || protocol != "outer.exec-process.v1" {
		return execProcessRequest{}, errInvalidFrame
	}
	action, err := decodeString(fields["action"])
	if err != nil {
		return execProcessRequest{}, errInvalidFrame
	}
	keys := []string{"protocol", "commandId", "leaseId", "epoch", "action", "processId"}
	switch action {
	case "install":
		keys = append(keys, "artifactDigest", "offset", "data", "final")
	case "spawn":
		keys = append(keys, "admission", "timeoutMs", "arguments", "environment", "cwd")
		if value, present := fields["within"]; present {
			if _, err := decodeReference(value); err != nil {
				return execProcessRequest{}, err
			}
			keys = append(keys, "within")
		} else if _, present := fields["executable"]; present {
			keys = append(keys, "executable")
			if value, present := fields["jobEnvironment"]; present {
				if string(value) != "true" {
					return execProcessRequest{}, errInvalidFrame
				}
				keys = append(keys, "jobEnvironment")
			}
		} else {
			keys = append(keys, "artifactDigest")
		}
		if _, present := fields["commandRules"]; present {
			keys = append(keys, "commandRules")
		}
		if _, present := fields["mcpServers"]; present {
			keys = append(keys, "mcpServers")
		}
		if value, present := fields["egressId"]; present {
			if _, err := decodeReference(value); err != nil {
				return execProcessRequest{}, err
			}
			keys = append(keys, "egressId")
		}
		if value, present := fields["backgroundJobs"]; present {
			if kept, err := decodeString(value); err != nil || kept != "kept" {
				return execProcessRequest{}, errInvalidFrame
			}
			keys = append(keys, "backgroundJobs")
		}
		if value, present := fields["commandHost"]; present {
			if !bytes.Equal(bytes.TrimSpace(value), []byte("true")) {
				return execProcessRequest{}, errInvalidFrame
			}
			keys = append(keys, "commandHost")
		}
	case "attach":
		if _, present := fields["stdoutOffset"]; !present {
			return execProcessRequest{}, errInvalidFrame
		}
		keys = append(keys, "stdoutOffset", "stderrOffset")
		if value, present := fields["resume"]; present {
			if !bytes.Equal(bytes.TrimSpace(value), []byte("true")) {
				return execProcessRequest{}, errInvalidFrame
			}
			keys = append(keys, "resume")
		}
		if _, present := fields["opening"]; present {
			keys = append(keys, "opening")
		}
	case "stop":
		keys = append(keys, "stdoutOffset", "stderrOffset")
	case "inspect", "sample", "hand_over":
	default:
		return execProcessRequest{}, errInvalidFrame
	}
	if !exactKeys(fields, keys...) {
		return execProcessRequest{}, errInvalidFrame
	}
	payload, err := json.Marshal(fields)
	if err != nil {
		return execProcessRequest{}, errInvalidFrame
	}
	var request execProcessRequest
	if json.Unmarshal(payload, &request) != nil {
		return execProcessRequest{}, errInvalidFrame
	}
	for _, key := range []string{"commandId", "leaseId", "processId"} {
		if _, err := decodeReference(fields[key]); err != nil {
			return execProcessRequest{}, err
		}
	}
	if _, err := decodeEpoch(fields["epoch"]); err != nil {
		return execProcessRequest{}, err
	}
	if action == "install" || (action == "spawn" && request.Executable == "" && request.Within == "") {
		if len(request.ArtifactDigest) != 71 || !strings.HasPrefix(request.ArtifactDigest, "sha256:") {
			return execProcessRequest{}, errInvalidFrame
		}
		decoded, err := hex.DecodeString(request.ArtifactDigest[7:])
		if err != nil || hex.EncodeToString(decoded) != request.ArtifactDigest[7:] {
			return execProcessRequest{}, errInvalidFrame
		}
	}
	if action == "install" {
		data, err := base64.StdEncoding.Strict().DecodeString(request.Data)
		if err != nil || len(data) > maximumProcessInstallChunkBytes {
			return execProcessRequest{}, errInvalidFrame
		}
	}
	if request.StdoutOffset < 0 || request.StderrOffset < 0 {
		return execProcessRequest{}, errInvalidFrame
	}
	if action == "install" && (request.Offset < 0 || request.Offset > maximumRuntimeArtifactBytes) {
		return execProcessRequest{}, errInvalidFrame
	}
	if action == "spawn" {
		admission, err := base64.StdEncoding.Strict().DecodeString(request.Admission)
		if err != nil || len(admission) == 0 || len(admission) > maximumProcessAdmissionBytes || request.TimeoutMs == 0 {
			return execProcessRequest{}, errInvalidFrame
		}
		if !validProcessLaunch(fields, request) || !validCommandRules(request.CommandRules) || !validMcpServerRules(request.McpServers) || !validHostedLaunch(request) {
			return execProcessRequest{}, errInvalidFrame
		}
	}
	return request, nil
}

func validProcessLaunch(fields map[string]json.RawMessage, request execProcessRequest) bool {
	if _, present := fields["executable"]; present && !validAbsolutePath(request.Executable) {
		return false
	}
	if !validAbsolutePath(request.Cwd) || len(request.Arguments) > maximumProcessArguments || len(request.Environment) > maximumProcessEnvironmentEntries {
		return false
	}
	if bytes.Equal(bytes.TrimSpace(fields["arguments"]), []byte("null")) || bytes.Equal(bytes.TrimSpace(fields["environment"]), []byte("null")) {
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

func validAbsolutePath(value string) bool {
	return filepath.IsAbs(value) && strings.IndexByte(value, 0) < 0
}

func execProcessDeadline(timeoutMs uint64) (context.Context, context.CancelFunc) {
	if timeoutMs > uint64(math.MaxInt64/int64(time.Millisecond)) {
		return context.WithCancel(context.Background())
	}
	return context.WithTimeout(context.Background(), time.Duration(timeoutMs)*time.Millisecond)
}

func (state *execRuntimeState) stop() {
	state.stopAllBut(nil)
}

func (state *execRuntimeState) stopAllBut(kept *execProcess) {
	if state.process != nil && state.process != kept {
		state.process.cancel()
		_ = state.process.stdin.Close()
	}
	for _, joined := range state.joined {
		joined.cancel()
		_ = joined.stdin.Close()
	}
	for processID := range state.uploads {
		state.discardUpload(processID)
	}
	state.jobsMu.Lock()
	for _, group := range state.jobs {
		_ = group.signal(syscall.SIGKILL)
		group.release()
	}
	state.jobs = nil
	state.stopRound++
	state.jobsMu.Unlock()
}

func (state *execRuntimeState) keepJobs(processID string, group processGroup, stopRound uint64) bool {
	state.jobsMu.Lock()
	defer state.jobsMu.Unlock()
	if state.stopRound != stopRound {
		_ = group.signal(syscall.SIGKILL)
		group.release()
		return false
	}
	if group.signal(0) != nil {
		group.release()
		return false
	}
	if state.jobs == nil {
		state.jobs = map[string]processGroup{}
	}
	state.jobs[processID] = group
	go state.forgetJobsWhenGone(processID, group)
	return true
}

func (state *execRuntimeState) forgetJobsWhenGone(processID string, group processGroup) {
	for {
		time.Sleep(backgroundJobsCheck)
		state.jobsMu.Lock()
		kept := state.jobs[processID] == group
		if kept && group.signal(0) != nil {
			delete(state.jobs, processID)
			group.release()
			kept = false
		}
		state.jobsMu.Unlock()
		if !kept {
			return
		}
	}
}

func (state *execRuntimeState) keptJobs(processID string) bool {
	state.jobsMu.Lock()
	defer state.jobsMu.Unlock()
	_, kept := state.jobs[processID]
	return kept
}

func (state *execRuntimeState) endJobs(processID string) {
	state.jobsMu.Lock()
	defer state.jobsMu.Unlock()
	if group, kept := state.jobs[processID]; kept {
		_ = group.signal(syscall.SIGKILL)
		group.release()
		delete(state.jobs, processID)
	}
}

func (state *execRuntimeState) joinedUnstopped() bool {
	for _, joined := range state.joined {
		if !joined.stopped {
			return true
		}
	}
	return false
}

func (state *execRuntimeState) adopt(from uint64, to uint64) {
	if process := state.process; process != nil && process.epoch == from {
		process.epoch = to
		if process.handedOver {
			process.handedOver = false
			process.awaitsAdoption = true
			go state.stopUnadopted(process, to)
		}
	}
	for _, joined := range state.joined {
		if joined.epoch == from {
			joined.epoch = to
		}
	}
	for processID := range state.uploads {
		state.discardUpload(processID)
	}
}

func (state *execRuntimeState) guardsWorkspaces(epoch uint64) bool {
	process := state.process
	if process == nil || process.epoch != epoch || state.shared {
		return false
	}
	select {
	case <-process.done:
		return false
	default:
		return true
	}
}

func (state *execRuntimeState) handedOverTo(previous *fenceMetadata, next fenceMetadata) *execProcess {
	process := state.process
	if previous == nil || process == nil || !process.handedOver || process.leaseID != next.LeaseID || process.epoch != previous.Epoch || next.Epoch <= previous.Epoch || state.joinedUnstopped() {
		return nil
	}
	select {
	case <-process.done:
		return nil
	default:
	}
	process.epoch = next.Epoch
	process.handedOver = false
	process.awaitsAdoption = true
	go state.stopUnadopted(process, next.Epoch)
	return process
}

func (state *execRuntimeState) stopUnadopted(process *execProcess, epoch uint64) {
	select {
	case <-process.done:
		return
	case <-time.After(handedOverAdoptionBound):
	}
	state.mu.Lock()
	defer state.mu.Unlock()
	if process.awaitsAdoption && !process.attached && process.epoch == epoch {
		process.cancel()
		_ = process.stdin.Close()
	}
}

func (state *execRuntimeState) shutdown() {
	state.mu.Lock()
	state.stop()
	running := []*execProcess{}
	if state.process != nil {
		running = append(running, state.process)
	}
	for _, joined := range state.joined {
		running = append(running, joined)
	}
	state.mu.Unlock()
	deadline := time.After(processStopDelay + 4*time.Second)
	for _, process := range running {
		select {
		case <-process.done:
		case <-deadline:
			_ = process.group.signal(syscall.SIGKILL)
		}
	}
}

func (state *execRuntimeState) discardUpload(processID string) {
	upload := state.uploads[processID]
	if upload == nil {
		return
	}
	name := upload.file.Name()
	_ = upload.file.Close()
	_ = os.Remove(name)
	delete(state.uploads, processID)
}

func (server *execServer) processRuntime(request execProcessRequest) (execProcessResponse, error) {
	if request.Action == "spawn" && request.Within != "" {
		if err := server.awaitCommandHost(request); err != nil {
			return execProcessResponse{}, err
		}
	}
	server.mu.RLock()
	defer server.mu.RUnlock()
	if server.terminal || server.current == nil || request.LeaseID != server.current.LeaseID || request.Epoch != server.current.Epoch {
		return execProcessResponse{}, errProcessRefused
	}
	state := &server.runtime
	state.mu.Lock()
	defer state.mu.Unlock()
	response := execProcessResponse{Protocol: strings.Replace(request.Protocol, "outer.exec-process.", "outer.exec-process-response.", 1), CommandID: request.CommandID, LeaseID: request.LeaseID, Epoch: request.Epoch, ProcessID: request.ProcessID, State: "ready"}
	if request.Action == "install" {
		offset, err := state.install(request)
		response.Offset = offset
		return response, err
	}
	if request.Action == "spawn" {
		if state.process != nil {
			select {
			case <-state.process.done:
				state.process = nil
				state.shared = false
			default:
				if state.process.epoch != request.Epoch {
					return response, errProcessRefused
				}
			}
		}
		joins := state.process != nil && state.process.id != request.ProcessID
		if (state.process != nil && !joins) || state.joined[request.ProcessID] != nil {
			return response, errProcessRefused
		}
		environment := server.egress.processEnvironment(request.LeaseID, request.Epoch)
		if request.EgressID != "" {
			environment = nil
			server.egressMu.Lock()
			if scoped := server.egressByID[request.EgressID]; scoped != nil {
				environment = scoped.processEnvironment(request.LeaseID, request.Epoch)
			}
			server.egressMu.Unlock()
		}
		var process *execProcess
		var err error
		if request.Within != "" {
			process, err = state.spawnWithin(request, environment)
		} else {
			if request.JobEnvironment && request.Executable != "" {
				request.Environment = withJobEnvironment(request.Environment, server.jobEnvironment)
			}
			process, err = state.spawn(request, append(environment, server.localEnvironment(request)...))
		}
		if err != nil {
			return response, err
		}
		if process.mcpChannel != nil {
			go server.serveMcpChannel(process.mcpChannel, mcpServerRules{Boundary: slices.Clone(request.McpServers.Boundary), PackStore: request.McpServers.PackStore})
		}
		if joins {
			if state.joined == nil {
				state.joined = map[string]*execProcess{}
			}
			state.joined[request.ProcessID] = process
			state.shared = true
		} else {
			state.process = process
			state.shared = false
		}
	}
	process := state.process
	if process == nil || process.id != request.ProcessID {
		process = state.joined[request.ProcessID]
	}
	if process == nil && request.Action == "inspect" {
		if state.keptJobs(request.ProcessID) {
			exitCode := -1
			response.State, response.ExitCode, response.Jobs = "exited", &exitCode, true
			return response, nil
		}
	}
	if process == nil && request.Action == "stop" {
		state.endJobs(request.ProcessID)
		state.discardUpload(request.ProcessID)
		exitCode := -1
		response.State, response.ExitCode = "exited", &exitCode
		response.StdoutOffset, response.StderrOffset = request.StdoutOffset, request.StderrOffset
		return response, nil
	}
	if process == nil || process.leaseID != request.LeaseID || process.epoch != request.Epoch {
		return response, errProcessRefused
	}
	if process.handedOver && request.Action != "inspect" && request.Action != "stop" {
		return response, errProcessRefused
	}
	if request.Action == "inspect" {
		process.awaitsAdoption = false
	}
	switch request.Action {
	case "attach":
		return response, errProcessRefused
	case "hand_over":
		select {
		case <-process.done:
			return response, errProcessRefused
		default:
		}
		if process != state.process || process.artifactDigest == "" || process.attached || state.joinedUnstopped() {
			return response, errProcessRefused
		}
		process.handedOver = true
	case "sample":
		select {
		case <-process.done:
			return response, errProcessRefused
		default:
		}
		if !process.group.direct() {
			return response, errProcessRefused
		}
		rss, cpu, err := sampleProcess(process.pid)
		if err != nil {
			return response, errProcessRefused
		}
		response.RssBytes, response.CPUTimeMs = &rss, &cpu
	case "stop":
		process.cancel()
		_ = process.stdin.Close()
		select {
		case <-process.done:
		case <-time.After(5 * time.Second):
			return response, errProcessRefused
		}
		state.endJobs(request.ProcessID)
		process.stopped = true
		stopped, processID := process, request.ProcessID
		forget := func() {
			if state.joined[processID] == stopped {
				delete(state.joined, processID)
			}
			if state.process == stopped {
				state.process = nil
				state.shared = false
			}
		}
		if !process.attached || process.stream == nil || !process.stream.forgetWhenEnded(func() {
			state.mu.Lock()
			forget()
			state.mu.Unlock()
		}) {
			forget()
		}
	}
	response.State = "running"
	response.PID = &process.pid
	if process.artifactDigest != "" {
		response.ArtifactDigest = &process.artifactDigest
	}
	if process.attached || request.Action == "stop" {
		response.StdoutOffset, response.StderrOffset = request.StdoutOffset, request.StderrOffset
	} else {
		response.StdoutOffset = process.stdout.acknowledged()
		response.StderrOffset = process.stderr.acknowledged()
	}
	select {
	case <-process.done:
		response.State = "exited"
		exitCode := process.exitCode
		response.ExitCode = &exitCode
		response.ExitSignal = process.exitSignal
		response.Jobs = state.keptJobs(process.id)
	default:
	}
	return response, nil
}

func (state *execRuntimeState) install(request execProcessRequest) (offset int64, err error) {
	if state.root == "" || (state.process != nil && state.process.id == request.ProcessID) || state.joined[request.ProcessID] != nil {
		return 0, errProcessRefused
	}
	defer func() {
		if err != nil {
			state.discardUpload(request.ProcessID)
		}
	}()
	if err := os.MkdirAll(state.root, 0700); err != nil {
		return 0, errProcessRefused
	}
	upload := state.uploads[request.ProcessID]
	if upload == nil {
		if request.Offset != 0 {
			return 0, errProcessRefused
		}
		file, err := os.CreateTemp(state.root, ".upload-")
		if err != nil {
			return 0, errProcessRefused
		}
		upload = &execRuntimeUpload{file: file, digest: request.ArtifactDigest}
		if state.uploads == nil {
			state.uploads = map[string]*execRuntimeUpload{}
		}
		state.uploads[request.ProcessID] = upload
	}
	if request.ArtifactDigest != upload.digest || request.Offset != upload.offset {
		return 0, errProcessRefused
	}
	data, _ := base64.StdEncoding.Strict().DecodeString(request.Data)
	if upload.offset+int64(len(data)) > maximumRuntimeArtifactBytes {
		return 0, errProcessRefused
	}
	if _, err := upload.file.Write(data); err != nil {
		return 0, errProcessRefused
	}
	upload.offset += int64(len(data))
	if !request.Final {
		return upload.offset, nil
	}
	if _, err := upload.file.Seek(0, io.SeekStart); err != nil {
		return 0, errProcessRefused
	}
	hash := sha256.New()
	if _, err := io.Copy(hash, upload.file); err != nil {
		return 0, errProcessRefused
	}
	if "sha256:"+hex.EncodeToString(hash.Sum(nil)) != request.ArtifactDigest {
		return 0, errProcessRefused
	}
	name := upload.file.Name()
	if err := upload.file.Chmod(0500); err != nil {
		return 0, errProcessRefused
	}
	if err := upload.file.Sync(); err != nil {
		return 0, errProcessRefused
	}
	if err := upload.file.Close(); err != nil {
		return 0, errProcessRefused
	}
	installed := filepath.Join(state.root, request.ArtifactDigest[7:])
	if err := os.Rename(name, installed); err != nil {
		return 0, errProcessRefused
	}
	if stamp, ok := runtimeArtifactStamp(installed); ok {
		state.rememberVerified(request.ArtifactDigest, stamp)
	}
	delete(state.uploads, request.ProcessID)
	return upload.offset, nil
}

func runtimeArtifactName(name string) bool {
	if len(name) != 64 {
		return false
	}
	decoded, err := hex.DecodeString(name)
	return err == nil && hex.EncodeToString(decoded) == name
}

func runtimeArtifactStamp(path string) (workspaceFileStamp, bool) {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return workspaceFileStamp{}, false
	}
	stamp, err := workspaceStampOf(info)
	return stamp, err == nil
}

func hashRuntimeArtifact(path string) (string, workspaceFileStamp, bool) {
	file, err := os.Open(path)
	if err != nil {
		return "", workspaceFileStamp{}, false
	}
	defer file.Close()
	before, err := file.Stat()
	if err != nil || !before.Mode().IsRegular() {
		return "", workspaceFileStamp{}, false
	}
	opened, err := workspaceStampOf(before)
	if err != nil {
		return "", workspaceFileStamp{}, false
	}
	hash := sha256.New()
	if _, err := io.Copy(hash, io.LimitReader(file, maximumRuntimeArtifactBytes+1)); err != nil {
		return "", workspaceFileStamp{}, false
	}
	after, err := file.Stat()
	if err != nil {
		return "", workspaceFileStamp{}, false
	}
	if hashed, err := workspaceStampOf(after); err != nil || hashed != opened {
		return "", workspaceFileStamp{}, false
	}
	return "sha256:" + hex.EncodeToString(hash.Sum(nil)), opened, true
}

func (state *execRuntimeState) rememberVerified(digest string, stamp workspaceFileStamp) {
	if state.verified == nil {
		state.verified = map[string]workspaceFileStamp{}
	}
	state.verified[digest] = stamp
}

func (state *execRuntimeState) knownVerified(path string, digest string) bool {
	stamp, ok := runtimeArtifactStamp(path)
	known, present := state.verified[digest]
	return ok && present && known == stamp
}

func (state *execRuntimeState) verifiedArtifact(path string, digest string) bool {
	if state.knownVerified(path, digest) {
		return true
	}
	computed, stamp, ok := hashRuntimeArtifact(path)
	if !ok || computed != digest {
		return false
	}
	state.rememberVerified(digest, stamp)
	return true
}

func (state *execRuntimeState) attachedArtifact(digest string) (string, bool) {
	if state.attached == "" || !validExecServerDigest(digest) {
		return "", false
	}
	path := filepath.Join(state.attached, "runtime", digest[7:])
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return "", false
	}
	return path, true
}

func (state *execRuntimeState) verifyInstalled() {
	state.mu.Lock()
	root := state.root
	state.mu.Unlock()
	if root == "" {
		return
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	type candidate struct {
		name     string
		modified time.Time
	}
	candidates := []candidate{}
	for _, entry := range entries {
		if !entry.Type().IsRegular() || !runtimeArtifactName(entry.Name()) {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		candidates = append(candidates, candidate{name: entry.Name(), modified: info.ModTime()})
	}
	slices.SortFunc(candidates, func(left, right candidate) int {
		return right.modified.Compare(left.modified)
	})
	for _, found := range candidates[:min(len(candidates), maximumVerifiedRuntimeArtifacts)] {
		digest := "sha256:" + found.name
		path := filepath.Join(root, found.name)
		state.mu.Lock()
		known := state.knownVerified(path, digest)
		state.mu.Unlock()
		if known {
			continue
		}
		computed, stamp, ok := hashRuntimeArtifact(path)
		if !ok || computed != digest {
			continue
		}
		state.mu.Lock()
		state.rememberVerified(digest, stamp)
		state.mu.Unlock()
	}
}

func closeMcpChannel(channel *net.UnixConn) {
	if channel != nil {
		_ = channel.Close()
	}
}

func (state *execRuntimeState) spawn(request execProcessRequest, egressEnvironment []string) (*execProcess, error) {
	executable := request.Executable
	if executable == "" {
		if state.root == "" {
			return nil, errProcessRefused
		}
		executable = filepath.Join(state.root, request.ArtifactDigest[7:])
		if attached, ok := state.attachedArtifact(request.ArtifactDigest); ok {
			executable = attached
		} else if !state.verifiedArtifact(executable, request.ArtifactDigest) {
			return nil, errProcessRefused
		}
	}
	controlRead, controlWrite, err := os.Pipe()
	if err != nil {
		return nil, errProcessRefused
	}
	defer controlRead.Close()
	inherited := []*os.File{controlRead}
	var mcpChannel *net.UnixConn
	var host *commandHostChannel
	if request.CommandHost {
		channel, hostEnd, err := localChannelPair()
		if err != nil {
			_ = controlWrite.Close()
			return nil, errProcessRefused
		}
		defer hostEnd.Close()
		host = newCommandHostChannel(channel)
		inherited = append(inherited, hostEnd)
	}
	if request.McpServers != nil {
		channel, runnerEnd, err := localChannelPair()
		if err != nil {
			_ = controlWrite.Close()
			return nil, errProcessRefused
		}
		defer runnerEnd.Close()
		mcpChannel = channel
		inherited = append(inherited, runnerEnd)
	}
	ctx, cancel := execProcessDeadline(request.TimeoutMs)
	done := make(chan struct{})
	process := &execProcess{id: request.ProcessID, leaseID: request.LeaseID, epoch: request.Epoch, cancel: cancel, done: done}
	process.stream = newExecProcessStream(ctx, done)
	process.stdout, process.stderr = process.stream.stdout, process.stream.stderr
	process.stream.end = func() {
		cancel()
		if process.stdin != nil {
			_ = process.stdin.Close()
		}
	}
	outputs, err := newProcessOutputPipes()
	if err != nil {
		cancel()
		close(done)
		_ = controlWrite.Close()
		closeMcpChannel(mcpChannel)
		host.close()
		return nil, errProcessRefused
	}
	command := exec.CommandContext(ctx, executable, request.Arguments...)
	command.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	command.Cancel = func() error { return syscall.Kill(-command.Process.Pid, syscall.SIGTERM) }
	command.Env = slices.Concat(request.Environment, egressEnvironment)
	var pulse *placePulse
	if slices.Contains(command.Env, placePulseRequest) {
		var pulseEntry string
		if pulse, pulseEntry = placePulseOf(command.Env); pulse != nil {
			command.Env = append(command.Env, pulseEntry)
		}
	}
	command.Dir = request.Cwd
	command.ExtraFiles = inherited
	command.Stdout, command.Stderr = outputs.stdoutWrite, outputs.stderrWrite
	command.WaitDelay = processStopDelay
	process.stdin, err = command.StdinPipe()
	if err != nil {
		cancel()
		close(done)
		outputs.close()
		_ = controlWrite.Close()
		closeMcpChannel(mcpChannel)
		host.close()
		pulse.close()
		return nil, errProcessRefused
	}
	widenProcessInput(process.stdin)
	if err := command.Start(); err != nil {
		cancel()
		close(done)
		outputs.close()
		_ = controlWrite.Close()
		_ = process.stdin.Close()
		closeMcpChannel(mcpChannel)
		host.close()
		pulse.close()
		return nil, errProcessRefused
	}
	if request.ArtifactDigest == "" {
		process.stream.holdUntilAttached()
	}
	copied := outputs.copyInto(process.stdout, process.stderr)
	process.pid = command.Process.Pid
	process.artifactDigest = request.ArtifactDigest
	process.commands = request.CommandRules
	process.mcpChannel = mcpChannel
	process.keepsJobs = request.BackgroundJobs == "kept"
	process.stopRound = state.stopRound
	process.group = directGroup(process.pid)
	process.host = host
	if pulse != nil {
		pulse.write()
		go pulse.beat(process.done)
	}
	go func() {
		admission, _ := base64.StdEncoding.Strict().DecodeString(request.Admission)
		if _, err := controlWrite.Write(admission); err != nil && !errors.Is(err, syscall.EPIPE) {
			cancel()
		}
	}()
	go func() {
		err := command.Wait()
		if ctx.Err() == nil {
			copied.settle(processStopDelay)
		}
		if process.keepsJobs && ctx.Err() == nil {
			process.leftJobs = state.keepJobs(process.id, process.group, process.stopRound)
		} else {
			_ = process.group.signal(syscall.SIGKILL)
		}
		copied.finish()
		process.exitCode = 0
		if err != nil && !(errors.Is(err, exec.ErrWaitDelay) && command.ProcessState != nil && command.ProcessState.Success()) {
			process.exitCode = -1
			var exited *exec.ExitError
			if errors.As(err, &exited) {
				process.exitCode = exited.ExitCode()
				if status, ok := exited.Sys().(syscall.WaitStatus); ok && status.Signaled() {
					process.exitSignal = signalName(status.Signal())
				}
			}
		}
		closeMcpChannel(mcpChannel)
		host.abandon(process.exitCode == 0 && process.exitSignal == "")
		close(process.done)
		cancel()
		_ = controlWrite.Close()
	}()
	return process, nil
}

var signalNames = map[syscall.Signal]string{
	syscall.SIGHUP:    "SIGHUP",
	syscall.SIGINT:    "SIGINT",
	syscall.SIGQUIT:   "SIGQUIT",
	syscall.SIGILL:    "SIGILL",
	syscall.SIGTRAP:   "SIGTRAP",
	syscall.SIGABRT:   "SIGABRT",
	syscall.SIGBUS:    "SIGBUS",
	syscall.SIGFPE:    "SIGFPE",
	syscall.SIGKILL:   "SIGKILL",
	syscall.SIGUSR1:   "SIGUSR1",
	syscall.SIGSEGV:   "SIGSEGV",
	syscall.SIGUSR2:   "SIGUSR2",
	syscall.SIGPIPE:   "SIGPIPE",
	syscall.SIGALRM:   "SIGALRM",
	syscall.SIGTERM:   "SIGTERM",
	syscall.SIGXCPU:   "SIGXCPU",
	syscall.SIGXFSZ:   "SIGXFSZ",
	syscall.SIGCHLD:   "SIGCHLD",
	syscall.SIGCONT:   "SIGCONT",
	syscall.SIGSTOP:   "SIGSTOP",
	syscall.SIGTSTP:   "SIGTSTP",
	syscall.SIGTTIN:   "SIGTTIN",
	syscall.SIGTTOU:   "SIGTTOU",
	syscall.SIGURG:    "SIGURG",
	syscall.SIGVTALRM: "SIGVTALRM",
	syscall.SIGPROF:   "SIGPROF",
	syscall.SIGWINCH:  "SIGWINCH",
	syscall.SIGIO:     "SIGIO",
	syscall.SIGSYS:    "SIGSYS",
}

func signalName(signal syscall.Signal) string {
	if name, known := signalNames[signal]; known {
		return name
	}
	return "SIG" + strconv.Itoa(int(signal))
}
