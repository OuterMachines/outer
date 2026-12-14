package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"unsafe"

	"github.com/outermachines/visor/guest"
)

const (
	jobRoot = "/workspace/.outer-job"
	jobWork = jobRoot + "/work"
	jobUID  = 65534
	jobPath = "/usr/local/bin:/usr/bin:/bin"
)

var jobEnvironment = []string{"PATH=" + jobPath, "LANG=C.UTF-8", "HOME=/home/job", "TMPDIR=/tmp", "TMP=/tmp", "TEMP=/tmp"}

func runGuestJob(args []string) int {
	if os.Geteuid() != 0 || len(args) == 0 {
		return 1
	}
	switch args[0] {
	case "outcome":
		if len(args) == 1 {
			f, err := os.Open(jobRoot + "/.outcome")
			if err != nil {
				return 1
			}
			defer f.Close()
			if _, err := io.Copy(os.Stdout, io.LimitReader(f, 64)); err == nil {
				return 0
			}
		}
	case "open":
		if len(args) == 2 && openJobRoot(args[1]) == nil {
			return 0
		}
	case "put", "get", "output":
		if len(args) == 3 && transferJobFile(args[0], args[1], args[2]) == nil {
			return 0
		}
	case "lookup", "run":
		if len(args) >= 2 {
			return launchJob(args)
		}
	case "inside":
		return insideJob(args[1:])
	}
	return 1
}

func openJobRoot(challenge string) error {
	nonce, err := hex.DecodeString(challenge)
	if err != nil || len(nonce) != sha256.Size {
		return errCommandRefused
	}
	if err := os.MkdirAll("/workspace", 0755); err != nil {
		return err
	}
	if err := os.Mkdir(jobRoot, 0700); err != nil {
		return err
	}
	for _, name := range []string{"work", "tmp", "home", "home/job"} {
		dir := filepath.Join(jobRoot, name)
		if err := os.Mkdir(dir, 0755); err != nil {
			return err
		}
		if name != "home" {
			if err := os.Chown(dir, jobUID, jobUID); err != nil {
				return err
			}
		}
	}
	if err := os.Chmod(jobRoot, 0755); err != nil {
		return err
	}
	self, err := os.Open("/proc/self/exe")
	if err != nil {
		return err
	}
	defer self.Close()
	hash := sha256.New()
	size, err := io.Copy(hash, self)
	if err != nil {
		return err
	}
	boot, err := os.ReadFile("/proc/sys/kernel/random/boot_id")
	if err != nil {
		return err
	}
	var system syscall.Sysinfo_t
	if err := syscall.Sysinfo(&system); err != nil {
		return err
	}
	if launchJob([]string{"check"}) != 0 {
		return errCommandRefused
	}
	return json.NewEncoder(os.Stdout).Encode(map[string]any{
		"challenge":   challenge,
		"execServer":  fmt.Sprintf("sha256:%x", hash.Sum(nil)),
		"bytes":       size,
		"bootId":      strings.TrimSpace(string(boot)),
		"cpuCount":    runtime.NumCPU(),
		"memoryBytes": uint64(system.Totalram) * uint64(system.Unit),
	})
}

func transferJobFile(action, path, limit string) error {
	count, err := strconv.ParseInt(limit, 10, 64)
	if err != nil || count < 0 || !filepath.IsLocal(path) || filepath.Clean(path) != path || path == "." || strings.Contains(path, "\\") {
		return errCommandRefused
	}
	dir, err := syscall.Open(jobWork, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
	if err != nil {
		return err
	}
	defer func() { syscall.Close(dir) }()
	parts := strings.Split(path, "/")
	for _, part := range parts[:len(parts)-1] {
		if action != "get" {
			if err := syscall.Mkdirat(dir, part, 0700); err != nil && !errors.Is(err, syscall.EEXIST) {
				return err
			}
		}
		child, err := syscall.Openat(dir, part, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
		if err != nil {
			return err
		}
		syscall.Close(dir)
		dir = child
		if action != "get" {
			if err := syscall.Fchown(dir, jobUID, jobUID); err != nil {
				return err
			}
		}
	}
	if action == "output" {
		return nil
	}
	flags := syscall.O_RDONLY | syscall.O_NONBLOCK
	if action == "put" {
		flags = syscall.O_WRONLY | syscall.O_CREAT | syscall.O_EXCL
	}
	fd, err := syscall.Openat(dir, parts[len(parts)-1], flags|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0400)
	if err != nil {
		return err
	}
	file := os.NewFile(uintptr(fd), path)
	defer file.Close()
	hash := sha256.New()
	if action == "put" {
		if _, err := io.CopyN(io.MultiWriter(hash, file), os.Stdin, count); err != nil {
			return err
		}
		var extra [1]byte
		if n, err := os.Stdin.Read(extra[:]); n != 0 || err != io.EOF {
			return errCommandRefused
		}
		if err := file.Chown(jobUID, jobUID); err != nil {
			return err
		}
	} else {
		var before, after syscall.Stat_t
		if err := syscall.Fstat(fd, &before); err != nil {
			return err
		}
		if before.Mode&syscall.S_IFMT != syscall.S_IFREG || before.Nlink != 1 || before.Uid != jobUID || before.Size < 0 || before.Size > count {
			return errCommandRefused
		}
		if _, err := io.CopyN(io.MultiWriter(hash, os.Stdout), file, before.Size); err != nil {
			return err
		}
		if err := syscall.Fstat(fd, &after); err != nil {
			return err
		}
		if before.Size != after.Size || before.Mtim != after.Mtim || before.Ctim != after.Ctim || after.Nlink != 1 {
			return errCommandRefused
		}
	}
	_, err = fmt.Fprintf(os.Stderr, "%x", hash.Sum(nil))
	return err
}

func launchJob(args []string) int {
	cmd := exec.Command("/proc/self/exe", append([]string{"job", "inside"}, args...)...)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Cloneflags: syscall.CLONE_NEWNS | syscall.CLONE_NEWPID | syscall.CLONE_NEWIPC | syscall.CLONE_NEWNET | syscall.CLONE_NEWUTS,
		Pdeathsig:  syscall.SIGKILL,
	}
	if args[0] == "run" {
		result, err := os.OpenFile(jobRoot+"/.outcome", os.O_CREATE|os.O_EXCL|os.O_WRONLY|syscall.O_NOFOLLOW, 0600)
		if err != nil {
			return 125
		}
		defer result.Close()
		cmd.ExtraFiles = []*os.File{result}
	}
	cmd.Env = jobEnvironment
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() < 0 {
			return 125
		}
		return cmd.ProcessState.ExitCode()
	}
	return 0
}

func bindJobSystemPath(path string) error {
	stat, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	target := filepath.Join(jobRoot, path)
	if stat.IsDir() {
		if err := os.MkdirAll(target, 0755); err != nil {
			return err
		}
	} else {
		if err := os.MkdirAll(filepath.Dir(target), 0755); err != nil {
			return err
		}
		file, err := os.OpenFile(target, os.O_CREATE|os.O_RDONLY|syscall.O_NOFOLLOW, 0644)
		if err != nil {
			return err
		}
		if err := file.Close(); err != nil {
			return err
		}
	}
	if err := syscall.Mount(path, target, "", syscall.MS_BIND, ""); err != nil {
		return err
	}
	flags := uintptr(syscall.MS_BIND | syscall.MS_REMOUNT | syscall.MS_RDONLY | syscall.MS_NOSUID)
	if !strings.HasPrefix(path, "/dev/") {
		flags |= syscall.MS_NODEV
	}
	return syscall.Mount("", target, "", flags, "")
}

func isolateJobFiles() error {
	if err := syscall.Mount("", "/", "", syscall.MS_REC|syscall.MS_PRIVATE, ""); err != nil {
		return err
	}
	for _, path := range []string{
		"/usr", "/bin", "/sbin", "/lib", "/lib64",
		"/etc/ld.so.cache", "/etc/alternatives", "/etc/localtime", "/etc/os-release", "/etc/fonts", "/etc/passwd", "/etc/group", "/etc/nsswitch.conf",
		"/dev/null", "/dev/zero", "/dev/full", "/dev/urandom", "/dev/random",
	} {
		if err := bindJobSystemPath(path); err != nil {
			return err
		}
	}
	if err := os.MkdirAll(jobRoot+"/proc", 0555); err != nil {
		return err
	}
	if err := syscall.Mount("proc", jobRoot+"/proc", "proc", syscall.MS_RDONLY|syscall.MS_NODEV|syscall.MS_NOSUID|syscall.MS_NOEXEC, ""); err != nil {
		return err
	}
	if err := syscall.Chroot(jobRoot); err != nil {
		return err
	}
	if err := os.Chdir("/work"); err != nil {
		return err
	}
	if err := syscall.Setgroups(nil); err != nil {
		return err
	}
	if err := syscall.Setgid(jobUID); err != nil {
		return err
	}
	if err := syscall.Setuid(jobUID); err != nil {
		return err
	}
	return dropEveryCapability()
}

func disableJobNetworking() error {
	const (
		loadWord     = 0x20
		equal        = 0x15
		result       = 0x06
		forbidden    = 0x00050000 | uint32(syscall.EPERM)
		permit       = 0x7fff0000
		prSetSeccomp = 22
		filterMode   = 2
		ioUringSetup = 425
	)
	var arch uint32
	switch runtime.GOARCH {
	case "arm64":
		arch = 0xc00000b7
	case "amd64":
		arch = 0xc000003e
	default:
		return errCommandRefused
	}
	rules := []syscall.SockFilter{
		{Code: loadWord, K: 4},
		{Code: equal, K: arch, Jt: 1},
		{Code: result, K: forbidden},
		{Code: loadWord, K: 0},
		{Code: syscall.BPF_ALU | syscall.BPF_AND | syscall.BPF_K, K: 0x3fffffff},
		{Code: equal, K: syscall.SYS_SOCKET, Jt: 1},
		{Code: equal, K: ioUringSetup, Jf: 1},
		{Code: result, K: forbidden},
		{Code: result, K: permit},
	}
	program := syscall.SockFprog{Len: uint16(len(rules)), Filter: &rules[0]}
	_, _, errno := syscall.RawSyscall6(syscall.SYS_PRCTL, prSetSeccomp, filterMode, uintptr(unsafe.Pointer(&program)), 0, 0, 0)
	runtime.KeepAlive(rules)
	if errno != 0 {
		return errno
	}
	return nil
}

func insideJob(args []string) int {
	if len(args) == 0 || os.Getpid() != 1 {
		return 125
	}
	runtime.LockOSThread()
	syscall.Umask(0022)
	const rlimitNproc = 6
	for limit, maximum := range map[int]uint64{rlimitNproc: 64, syscall.RLIMIT_NOFILE: 1024, syscall.RLIMIT_CORE: 0} {
		if err := syscall.Setrlimit(limit, &syscall.Rlimit{Cur: maximum, Max: maximum}); err != nil {
			return 125
		}
	}
	if isolateJobFiles() != nil || disableJobNetworking() != nil {
		return 125
	}
	syscall.Umask(0077)
	if args[0] == "check" {
		return 0
	}
	if len(args) < 2 || (args[0] != "run" && args[0] != "lookup") {
		return 125
	}
	name := args[1]
	if executableStatus(executableQuestion{Cwd: "/work", Name: name, Path: jobPath}) != "present" {
		return 127
	}
	resolved, err := exec.LookPath(name)
	if err != nil || !filepath.IsAbs(resolved) {
		return 127
	}
	if args[0] == "lookup" {
		return 0
	}
	outcome := os.NewFile(3, "job outcome")
	syscall.CloseOnExec(3)
	defer outcome.Close()
	command := exec.Command(resolved, args[2:]...)
	command.Args[0] = name
	command.Env = jobEnvironment
	command.Stdin, command.Stdout, command.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := command.Run(); err != nil {
		if command.ProcessState == nil {
			return 125
		}
		if status, ok := command.ProcessState.Sys().(syscall.WaitStatus); ok && status.Signaled() {
			_, _ = io.WriteString(outcome, visor.SignalName(status.Signal()))
			return 125
		}
		code := command.ProcessState.ExitCode()
		if code == 125 {
			_, _ = io.WriteString(outcome, "exit")
		}
		return code
	}
	reapEveryChild()
	var status syscall.WaitStatus
	if _, err := syscall.Wait4(-1, &status, syscall.WNOHANG, nil); err != syscall.ECHILD {
		_, _ = io.WriteString(outcome, "jobs")
		return 125
	}
	return 0
}
