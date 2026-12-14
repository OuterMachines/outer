package main

import (
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
)

type commandHost struct {
	mu       sync.Mutex
	confined bool
	folder   string
	groups   map[*hostGroup]struct{}
	ending   bool
}

type hostGroup struct {
	mu   sync.Mutex
	pgid int
	gone bool
}

func (group *hostGroup) signal(number syscall.Signal) bool {
	group.mu.Lock()
	defer group.mu.Unlock()
	if group.gone {
		return false
	}
	err := syscall.Kill(-group.pgid, number)
	if errors.Is(err, syscall.ESRCH) {
		group.gone = true
	}
	return err == nil
}

func (host *commandHost) hold(group *hostGroup, held bool) {
	host.mu.Lock()
	defer host.mu.Unlock()
	if held {
		host.groups[group] = struct{}{}
	} else {
		delete(host.groups, group)
	}
}

func (host *commandHost) end() {
	host.mu.Lock()
	host.ending = true
	groups := []*hostGroup{}
	for group := range host.groups {
		groups = append(groups, group)
	}
	host.mu.Unlock()
	if host.confined {
		endSandbox()
	}
	for _, group := range groups {
		group.signal(syscall.SIGKILL)
	}
	os.Exit(0)
}

func runCommandHost(arguments []string) int {
	if len(arguments) != 0 {
		fmt.Fprintln(os.Stderr, "exec-server:invalid_configuration")
		return 2
	}
	_ = os.NewFile(3, "control").Close()
	channelFile := os.NewFile(commandHostDescriptor, "command-host")
	if channelFile == nil {
		fmt.Fprintln(os.Stderr, "exec-server: this command host holds no channel to its exec server")
		return commandRefusedExitCode
	}
	connection, err := net.FileConn(channelFile)
	_ = channelFile.Close()
	if err != nil {
		fmt.Fprintln(os.Stderr, "exec-server: this command host holds no channel to its exec server")
		return commandRefusedExitCode
	}
	channel, isUnix := connection.(*net.UnixConn)
	if !isUnix {
		fmt.Fprintln(os.Stderr, "exec-server: this command host's channel is not a local socket")
		return commandRefusedExitCode
	}
	folder, err := os.Getwd()
	if err != nil {
		folder = "/"
	}
	host := &commandHost{confined: sandboxHoldsOnlyThis(), folder: folder, groups: map[*hostGroup]struct{}{}}
	if _, err := channel.Write([]byte{commandHostServing}); err != nil {
		return commandRefusedExitCode
	}
	go serveExecutableQuestions()
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	go func() {
		<-signals
		host.end()
	}()
	for {
		head := make([]byte, 1)
		control := make([]byte, syscall.CmsgSpace(hostedCommandDescriptors*4))
		count, controlCount, _, _, err := channel.ReadMsgUnix(head, control)
		if err != nil || count == 0 {
			host.end()
		}
		files := receivedFiles(control[:controlCount])
		if len(files) != hostedCommandDescriptors {
			closeFiles(files...)
			continue
		}
		go host.serve(files)
	}
}

func hostedExecutable(name string, environment []string, folder string) string {
	if strings.Contains(name, "/") {
		return name
	}
	search := commandHostDefaultPath
	for _, entry := range environment {
		if value, found := strings.CutPrefix(entry, commandHostPathAssignment); found {
			search = value
		}
	}
	for _, directory := range filepath.SplitList(search) {
		if directory == "" {
			directory = "."
		}
		candidate := filepath.Join(directory, name)
		located := candidate
		if !filepath.IsAbs(located) {
			located = filepath.Join(folder, located)
		}
		if info, err := os.Stat(located); err == nil && info.Mode().IsRegular() && syscall.Access(located, 1) == nil {
			if !filepath.IsAbs(candidate) && !strings.Contains(candidate, "/") {
				return "./" + candidate
			}
			return candidate
		}
	}
	return name
}

func givenUp(connection net.Conn) bool {
	held, isSystem := connection.(syscall.Conn)
	if !isSystem {
		return false
	}
	raw, err := held.SyscallConn()
	if err != nil {
		return false
	}
	ended := false
	_ = raw.Control(func(descriptor uintptr) {
		count, _, err := syscall.Recvfrom(int(descriptor), make([]byte, 1), syscall.MSG_PEEK|syscall.MSG_DONTWAIT)
		ended = err == nil && count == 0
	})
	return ended
}

func (host *commandHost) serve(files []*os.File) {
	socket, stdin, stdout, stderr, control := files[0], files[1], files[2], files[3], files[4]
	defer closeFiles(stdin, stdout, stderr, control)
	connection, err := net.FileConn(socket)
	_ = socket.Close()
	if err != nil {
		return
	}
	defer connection.Close()
	var writes sync.Mutex
	report := func(value hostedReport) bool {
		writes.Lock()
		defer writes.Unlock()
		return writeCommandFrame(connection, value) == nil
	}
	var start hostedStart
	if readCommandFrame(connection, nil, &start) != nil || len(start.Arguments) == 0 {
		return
	}
	if givenUp(connection) {
		return
	}
	folder := host.folder
	if info, err := os.Stat(start.Cwd); err == nil && info.IsDir() {
		folder = start.Cwd
	}
	launch := func(path string, arguments []string) *exec.Cmd {
		return &exec.Cmd{Path: path, Args: arguments, Env: start.Environment, Dir: folder, Stdin: stdin, Stdout: stdout, Stderr: stderr, ExtraFiles: []*os.File{control}, SysProcAttr: &syscall.SysProcAttr{Setpgid: true}}
	}
	path := hostedExecutable(start.Arguments[0], start.Environment, folder)
	command := launch(path, start.Arguments)
	err = command.Start()
	if errors.Is(err, syscall.ENOEXEC) {
		command = launch("/bin/sh", append([]string{"sh", path}, start.Arguments[1:]...))
		err = command.Start()
	}
	host.mu.Lock()
	ending := host.ending
	host.mu.Unlock()
	if err != nil || ending {
		if err == nil {
			_ = command.Process.Kill()
			_ = command.Wait()
		} else {
			fmt.Fprintf(stderr, "exec-server: %s could not run: %v\n", start.Arguments[0], err)
		}
		report(hostedReport{Kind: hostedReportUnstarted})
		return
	}
	group := &hostGroup{pgid: command.Process.Pid}
	host.hold(group, true)
	defer host.hold(group, false)
	closeFiles(stdin, stdout, stderr, control)
	if !report(hostedReport{Kind: hostedReportStarted, PID: command.Process.Pid}) {
		group.signal(syscall.SIGKILL)
	}
	go func() {
		_ = command.Wait()
		exit := hostedReport{Kind: hostedReportExited, ExitCode: -1}
		if status, ok := command.ProcessState.Sys().(syscall.WaitStatus); ok {
			if status.Signaled() {
				exit.Signal = int(status.Signal())
			} else {
				exit.ExitCode = status.ExitStatus()
			}
		}
		report(exit)
	}()
	for {
		var order hostedSignal
		if readCommandFrame(connection, nil, &order) != nil {
			break
		}
		report(hostedReport{Kind: hostedReportSignalled, Sequence: order.Sequence, Delivered: group.signal(syscall.Signal(order.Signal))})
	}
	group.signal(syscall.SIGKILL)
}
