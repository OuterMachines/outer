package main

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/outermachines/visor/guest"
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
		return visor.ErrProcessRefused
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

func (command *hostedCommand) Signal(number syscall.Signal) error {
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
		return visor.ErrProcessRefused
	}
	select {
	case delivered := <-answer:
		if delivered {
			return nil
		}
		return syscall.ESRCH
	case <-command.lost:
		forget()
		return visor.ErrProcessRefused
	case <-time.After(visor.ConnectionDeadline):
		forget()
		return visor.ErrProcessRefused
	}
}

func (command *hostedCommand) Release() {
	command.released.Do(func() {
		command.host.track(command, false)
		_ = command.connection.Close()
	})
}

func (command *hostedCommand) Direct() bool { return false }

func validHostedLaunch(fields *outerSpawnFields, request *visor.ProcessRequest) bool {
	if fields.Within == "" {
		return true
	}
	if fields.CommandHost || fields.CommandRules != nil || fields.McpServers != nil || request.ArtifactDigest != "" || len(request.Arguments) == 0 {
		return false
	}
	return request.Arguments[0] != "" && !strings.ContainsFunc(request.Arguments[0], func(character rune) bool { return character < 0x20 })
}

func commandHostOf(process *visor.Process) *commandHostChannel {
	if process == nil {
		return nil
	}
	data, _ := process.Data().(*outerProcess)
	if data == nil {
		return nil
	}
	return data.host
}

func (place *outerServer) Await(server *visor.Server, request *visor.ProcessRequest) error {
	fields := spawnFieldsOf(request)
	if fields.Within == "" {
		return nil
	}
	host := server.RunningProcess(request.LeaseID, request.Epoch, fields.Within)
	channel := commandHostOf(host)
	if channel == nil {
		return nil
	}
	timer := time.NewTimer(commandHostServesWithin)
	defer timer.Stop()
	select {
	case <-channel.serving:
		return nil
	case <-host.Done():
		return visor.Refused(visor.ErrProcessRefused, "the process that runs this place's commands ended while it started, so this command did not run")
	case <-timer.C:
		return visor.Refused(visor.ErrStartUnanswered, "the process that runs this place's commands had not started after %d seconds, so this command did not run", int(commandHostServesWithin.Seconds()))
	}
}

func closeFiles(files ...*os.File) {
	for _, file := range files {
		if file != nil {
			_ = file.Close()
		}
	}
}

func (place *outerServer) Launch(running func(processID string) *visor.Process, request *visor.ProcessRequest, egressEnvironment []string) (*visor.Launch, error) {
	hostProcess := running(spawnFieldsOf(request).Within)
	host := commandHostOf(hostProcess)
	if host == nil {
		return nil, visor.ErrProcessRefused
	}
	if info, err := os.Stat(request.Cwd); err != nil || !info.IsDir() {
		return nil, visor.ErrProcessRefused
	}
	pipes := make([]*os.File, 0, 8)
	for range 4 {
		read, write, err := os.Pipe()
		if err != nil {
			closeFiles(pipes...)
			return nil, visor.ErrProcessRefused
		}
		pipes = append(pipes, read, write)
	}
	stdinRead, stdinWrite, stdoutRead, stdoutWrite := pipes[0], pipes[1], pipes[2], pipes[3]
	stderrRead, stderrWrite, controlRead, controlWrite := pipes[4], pipes[5], pipes[6], pipes[7]
	connection, peer, err := localChannelPair()
	if err != nil {
		closeFiles(pipes...)
		return nil, visor.ErrProcessRefused
	}
	sent := host.send([]*os.File{peer, stdinRead, stdoutWrite, stderrWrite, controlRead})
	defer closeFiles(peer, stdinRead, stdoutWrite, stderrWrite, controlRead)
	refuse := func() (*visor.Launch, error) {
		closeFiles(stdinWrite, stdoutRead, stderrRead, controlWrite)
		_ = connection.Close()
		return nil, visor.ErrProcessRefused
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
	case <-time.After(visor.ConnectionDeadline):
		_, _ = refuse()
		return nil, visor.Refused(visor.ErrStartUnanswered, "the process that runs this place's commands did not say within %d seconds that this one started, so it was not run", int(visor.ConnectionDeadline.Seconds()))
	}
	if report.Kind == hostedReportStarted && report.PID > 1 {
		command.group = report.PID
		if !host.track(command, true) {
			return refuse()
		}
	}
	pid := report.PID
	if command.group <= 1 {
		pid = hostProcess.PID()
	}
	return &visor.Launch{
		PID:         pid,
		Group:       command,
		KeepsJobs:   command.group > 1,
		Stdin:       stdinWrite,
		StdoutRead:  stdoutRead,
		StdoutWrite: stdoutWrite,
		StderrRead:  stderrRead,
		StderrWrite: stderrWrite,
		Control:     controlWrite,
		Wait: func(ctx context.Context) (int, string) {
			exit, ended := hostedOutcome(ctx, command, report)
			if ended && exit.Signal != 0 {
				return -1, visor.SignalName(syscall.Signal(exit.Signal))
			}
			if ended {
				return exit.ExitCode, ""
			}
			return -1, ""
		},
	}, nil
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
	_ = command.Signal(syscall.SIGTERM)
	if report, ended, finished := await(time.After(visor.ProcessStopDelay)); finished {
		return report, ended
	}
	if err := command.Signal(syscall.SIGKILL); err != nil && !errors.Is(err, syscall.ESRCH) {
		return hostedReport{}, false
	}
	report, ended, _ := await(time.After(visor.ConnectionDeadline))
	return report, ended
}
