package main

import (
	"encoding/base64"
	"errors"
	"io"
	"net"
	"os"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	commandHostDescriptor     = 4
	hostedCommandDescriptors  = 5
	hostedCommandUnstarted    = 127
	hostedReportStarted       = "started"
	hostedReportUnstarted     = "unstarted"
	hostedReportExited        = "exited"
	hostedReportSignalled     = "signalled"
	commandHostDefaultPath    = "/usr/bin:/bin"
	commandHostPathAssignment = "PATH="
	commandHostServing        = byte(1)
	commandHostServesWithin   = 60 * time.Second
)

type processGroup interface {
	signal(syscall.Signal) error
	release()
	direct() bool
}

type directGroup int

func (group directGroup) signal(number syscall.Signal) error {
	if group <= 1 {
		return syscall.ESRCH
	}
	if number == 0 {
		reapOrphansOf(int(group))
	}
	err := syscall.Kill(-int(group), number)
	if number == syscall.SIGKILL {
		reapKilled(int(group))
	}
	return err
}

func (group directGroup) release() {}

func (group directGroup) direct() bool { return true }

type hostedStart struct {
	Arguments   []string `json:"arguments"`
	Environment []string `json:"environment"`
	Cwd         string   `json:"cwd"`
}

type hostedSignal struct {
	Sequence uint64 `json:"sequence"`
	Signal   int    `json:"signal"`
}

type hostedReport struct {
	Kind      string `json:"kind"`
	PID       int    `json:"pid,omitempty"`
	ExitCode  int    `json:"exitCode,omitempty"`
	Signal    int    `json:"signal,omitempty"`
	Sequence  uint64 `json:"sequence,omitempty"`
	Delivered bool   `json:"delivered,omitempty"`
}

type commandHostChannel struct {
	mu         sync.Mutex
	connection *net.UnixConn
	commands   map[*hostedCommand]struct{}
	ended      bool
	serving    chan struct{}
}

func newCommandHostChannel(connection *net.UnixConn) *commandHostChannel {
	channel := &commandHostChannel{connection: connection, commands: map[*hostedCommand]struct{}{}, serving: make(chan struct{})}
	go func() {
		announced := make([]byte, 1)
		if _, err := io.ReadFull(connection, announced); err == nil && announced[0] == commandHostServing {
			close(channel.serving)
		}
	}()
	return channel
}

func (channel *commandHostChannel) send(files []*os.File) error {
	descriptors := make([]int, 0, len(files))
	for _, file := range files {
		descriptors = append(descriptors, int(file.Fd()))
	}
	channel.mu.Lock()
	defer channel.mu.Unlock()
	if channel.ended {
		return errProcessRefused
	}
	_, _, err := channel.connection.WriteMsgUnix([]byte{0}, syscall.UnixRights(descriptors...), nil)
	return err
}

func (channel *commandHostChannel) track(command *hostedCommand, held bool) bool {
	channel.mu.Lock()
	defer channel.mu.Unlock()
	if held && channel.ended {
		return false
	}
	if held {
		channel.commands[command] = struct{}{}
	} else {
		delete(channel.commands, command)
	}
	return true
}

func (channel *commandHostChannel) close() {
	if channel != nil {
		_ = channel.connection.Close()
	}
}

func (channel *commandHostChannel) abandon(endedEverything bool) {
	if channel == nil {
		return
	}
	channel.mu.Lock()
	channel.ended = true
	groups := []int{}
	for command := range channel.commands {
		groups = append(groups, command.group)
	}
	channel.mu.Unlock()
	_ = channel.connection.Close()
	if !endedEverything {
		endAbandonedGroups(groups)
	}
}

type hostedCommand struct {
	connection *net.UnixConn
	host       *commandHostChannel
	writes     sync.Mutex
	mu         sync.Mutex
	sequence   uint64
	answers    map[uint64]chan bool
	started    chan hostedReport
	exited     chan hostedReport
	lost       chan struct{}
	group      int
	released   sync.Once
}

func (command *hostedCommand) write(value any) error {
	command.writes.Lock()
	defer command.writes.Unlock()
	return writeCommandFrame(command.connection, value)
}

func (command *hostedCommand) read() {
	defer close(command.lost)
	first := true
	for {
		var report hostedReport
		if err := readCommandFrame(command.connection, nil, &report); err != nil {
			return
		}
		switch report.Kind {
		case hostedReportStarted, hostedReportUnstarted:
			if first {
				first = false
				command.started <- report
			}
		case hostedReportExited:
			select {
			case command.exited <- report:
			default:
			}
		case hostedReportSignalled:
			command.mu.Lock()
			answer := command.answers[report.Sequence]
			delete(command.answers, report.Sequence)
			command.mu.Unlock()
			if answer != nil {
				answer <- report.Delivered
			}
		}
	}
}

func (command *hostedCommand) signal(number syscall.Signal) error {
	if command.group <= 1 {
		return syscall.ESRCH
	}
	answer := make(chan bool, 1)
	command.mu.Lock()
	command.sequence++
	sequence := command.sequence
	command.answers[sequence] = answer
	command.mu.Unlock()
	forget := func() {
		command.mu.Lock()
		delete(command.answers, sequence)
		command.mu.Unlock()
	}
	if err := command.write(hostedSignal{Sequence: sequence, Signal: int(number)}); err != nil {
		forget()
		return errProcessRefused
	}
	select {
	case delivered := <-answer:
		if delivered {
			return nil
		}
		return syscall.ESRCH
	case <-command.lost:
		forget()
		return errProcessRefused
	case <-time.After(connectionDeadline):
		forget()
		return errProcessRefused
	}
}

func (command *hostedCommand) release() {
	command.released.Do(func() {
		command.host.track(command, false)
		_ = command.connection.Close()
	})
}

func (command *hostedCommand) direct() bool { return false }

func validHostedLaunch(request execProcessRequest) bool {
	if request.Within == "" {
		return true
	}
	if request.CommandHost || request.CommandRules != nil || request.McpServers != nil || request.ArtifactDigest != "" || len(request.Arguments) == 0 {
		return false
	}
	return request.Arguments[0] != "" && !strings.ContainsFunc(request.Arguments[0], func(character rune) bool { return character < 0x20 })
}

func (state *execRuntimeState) commandHost(request execProcessRequest) *execProcess {
	host := state.process
	if host == nil || host.id != request.Within {
		host = state.joined[request.Within]
	}
	if host == nil || host.host == nil || host.leaseID != request.LeaseID || host.epoch != request.Epoch {
		return nil
	}
	select {
	case <-host.done:
		return nil
	default:
		return host
	}
}

func (server *execServer) awaitCommandHost(request execProcessRequest) error {
	host := server.startedCommandHost(request)
	if host == nil {
		return nil
	}
	timer := time.NewTimer(commandHostServesWithin)
	defer timer.Stop()
	select {
	case <-host.host.serving:
		return nil
	case <-host.done:
		return refusedBecause(errProcessRefused, "the process that runs this place's commands ended while it started, so this command did not run")
	case <-timer.C:
		return refusedBecause(errStartUnanswered, "the process that runs this place's commands had not started after %d seconds, so this command did not run", int(commandHostServesWithin.Seconds()))
	}
}

func (server *execServer) startedCommandHost(request execProcessRequest) *execProcess {
	server.mu.RLock()
	defer server.mu.RUnlock()
	if server.terminal || server.current == nil || request.LeaseID != server.current.LeaseID || request.Epoch != server.current.Epoch {
		return nil
	}
	server.runtime.mu.Lock()
	defer server.runtime.mu.Unlock()
	return server.runtime.commandHost(request)
}

func closeFiles(files ...*os.File) {
	for _, file := range files {
		if file != nil {
			_ = file.Close()
		}
	}
}

func (state *execRuntimeState) spawnWithin(request execProcessRequest, egressEnvironment []string) (*execProcess, error) {
	hostProcess := state.commandHost(request)
	if hostProcess == nil {
		return nil, errProcessRefused
	}
	host := hostProcess.host
	if info, err := os.Stat(request.Cwd); err != nil || !info.IsDir() {
		return nil, errProcessRefused
	}
	pipes := make([]*os.File, 0, 8)
	for range 4 {
		read, write, err := os.Pipe()
		if err != nil {
			closeFiles(pipes...)
			return nil, errProcessRefused
		}
		pipes = append(pipes, read, write)
	}
	stdinRead, stdinWrite, stdoutRead, stdoutWrite := pipes[0], pipes[1], pipes[2], pipes[3]
	stderrRead, stderrWrite, controlRead, controlWrite := pipes[4], pipes[5], pipes[6], pipes[7]
	connection, peer, err := localChannelPair()
	if err != nil {
		closeFiles(pipes...)
		return nil, errProcessRefused
	}
	sent := host.send([]*os.File{peer, stdinRead, stdoutWrite, stderrWrite, controlRead})
	defer closeFiles(peer, stdinRead, stdoutWrite, stderrWrite, controlRead)
	refuse := func() (*execProcess, error) {
		closeFiles(stdinWrite, stdoutRead, stderrRead, controlWrite)
		_ = connection.Close()
		return nil, errProcessRefused
	}
	if sent != nil {
		return refuse()
	}
	command := &hostedCommand{connection: connection, host: host, answers: map[uint64]chan bool{}, started: make(chan hostedReport, 1), exited: make(chan hostedReport, 1), lost: make(chan struct{})}
	go command.read()
	if command.write(hostedStart{Arguments: request.Arguments, Environment: slices.Concat(request.Environment, egressEnvironment), Cwd: request.Cwd}) != nil {
		return refuse()
	}
	var report hostedReport
	select {
	case report = <-command.started:
	case <-command.lost:
		return refuse()
	case <-time.After(connectionDeadline):
		_, _ = refuse()
		return nil, refusedBecause(errStartUnanswered, "the process that runs this place's commands did not say within %d seconds that this one started, so it was not run", int(connectionDeadline.Seconds()))
	}
	if report.Kind == hostedReportStarted && report.PID > 1 {
		command.group = report.PID
		if !host.track(command, true) {
			return refuse()
		}
	}
	pid := report.PID
	if command.group <= 1 {
		pid = hostProcess.pid
	}
	ctx, cancel := execProcessDeadline(request.TimeoutMs)
	done := make(chan struct{})
	process := &execProcess{id: request.ProcessID, leaseID: request.LeaseID, epoch: request.Epoch, cancel: cancel, done: done, pid: pid, group: command, keepsJobs: request.BackgroundJobs == "kept", stopRound: state.stopRound}
	process.stream = newExecProcessStream(ctx, done)
	process.stdout, process.stderr = process.stream.stdout, process.stream.stderr
	process.stdin = stdinWrite
	process.stream.end = func() {
		cancel()
		_ = process.stdin.Close()
	}
	process.stream.holdUntilAttached()
	outputs := &processOutputPipes{stdoutRead: stdoutRead, stdoutWrite: stdoutWrite, stderrRead: stderrRead, stderrWrite: stderrWrite}
	widenProcessInput(process.stdin)
	go func() {
		admission, _ := base64.StdEncoding.Strict().DecodeString(request.Admission)
		if _, err := controlWrite.Write(admission); err != nil && !errors.Is(err, syscall.EPIPE) {
			cancel()
		}
	}()
	go func() {
		copied := outputs.copyInto(process.stdout, process.stderr)
		exit, ended := hostedOutcome(ctx, command, report)
		if ctx.Err() == nil {
			copied.settle(processStopDelay)
		}
		process.exitCode = -1
		if ended && exit.Signal != 0 {
			process.exitSignal = signalName(syscall.Signal(exit.Signal))
		} else if ended {
			process.exitCode = exit.ExitCode
		}
		if process.keepsJobs && ctx.Err() == nil && command.group > 1 {
			process.leftJobs = state.keepJobs(process.id, command, process.stopRound)
		} else {
			_ = command.signal(syscall.SIGKILL)
			command.release()
		}
		copied.finish()
		close(process.done)
		cancel()
		_ = controlWrite.Close()
	}()
	return process, nil
}

func hostedOutcome(ctx interface{ Done() <-chan struct{} }, command *hostedCommand, started hostedReport) (hostedReport, bool) {
	if started.Kind == hostedReportUnstarted {
		return hostedReport{Kind: hostedReportExited, ExitCode: hostedCommandUnstarted}, true
	}
	await := func(bound <-chan time.Time) (hostedReport, bool, bool) {
		select {
		case report := <-command.exited:
			return report, true, true
		case <-command.lost:
			return hostedReport{}, false, true
		case <-bound:
			return hostedReport{}, false, false
		}
	}
	select {
	case report := <-command.exited:
		return report, true
	case <-command.lost:
		return hostedReport{}, false
	case <-ctx.Done():
	}
	_ = command.signal(syscall.SIGTERM)
	if report, ended, finished := await(time.After(processStopDelay)); finished {
		return report, ended
	}
	_ = command.signal(syscall.SIGKILL)
	report, ended, _ := await(nil)
	return report, ended
}
