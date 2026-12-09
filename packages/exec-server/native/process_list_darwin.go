package main

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"os"
	"os/user"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

const (
	procInfoSyscall        = 336
	procInfoListPids       = 1
	kernelProcesses        = 14
	kernelAllProcesses     = 0
	kernelProcessInfoSize  = 648
	procInfoPidInfo        = 2
	procAllPids            = 1
	procPidTaskInfo        = 4
	procPidBsdInfo         = 3
	procBsdInfoSize        = 136
	procTaskInfoSize       = 96
	kernelNode             = 1
	kernelProcessArguments = 49
	processFlagSessionLead = 0x20
	processFlagTerminal    = 0x80
	processFlagExiting     = 0x4
	processStatusStopped   = 4
	processStatusZombie    = 5
	noTerminalDevice       = 0xffffffff
)

type listedProcess struct {
	pid        int
	ppid       int
	pgid       int
	uid        int
	ruid       int
	gid        int
	rgid       int
	jobs       int
	terminal   uint32
	foreground int
	status     uint32
	flags      uint32
	nice       int
	name       string
	shortName  string
	executable string
	arguments  []string
	started    time.Time
	resident   uint64
	virtual    uint64
	processor  time.Duration
	priority   int
	running    bool
}

func procInfo(call int, pid int, flavor int, buffer []byte) (int, error) {
	var pointer uintptr
	if len(buffer) > 0 {
		pointer = uintptr(unsafe.Pointer(&buffer[0]))
	}
	count, _, errno := syscall.Syscall6(procInfoSyscall, uintptr(call), uintptr(pid), uintptr(flavor), 0, pointer, uintptr(len(buffer)))
	if errno != 0 {
		return 0, errno
	}
	return int(int32(count)), nil
}

func rawSysctl(mib []int32) ([]byte, error) {
	size := uintptr(0)
	if _, _, errno := syscall.Syscall6(syscall.SYS___SYSCTL, uintptr(unsafe.Pointer(&mib[0])), uintptr(len(mib)), 0, uintptr(unsafe.Pointer(&size)), 0, 0); errno != 0 {
		return nil, errno
	}
	buffer := make([]byte, size+64)
	size = uintptr(len(buffer))
	if _, _, errno := syscall.Syscall6(syscall.SYS___SYSCTL, uintptr(unsafe.Pointer(&mib[0])), uintptr(len(mib)), uintptr(unsafe.Pointer(&buffer[0])), uintptr(unsafe.Pointer(&size)), 0, 0); errno != 0 {
		return nil, errno
	}
	return buffer[:size], nil
}

func sysctlNumber(name string) uint64 {
	query := []int32{0, 3}
	mib := make([]int32, 12)
	size := uintptr(len(mib) * 4)
	encoded := []byte(name)
	if _, _, errno := syscall.Syscall6(syscall.SYS___SYSCTL, uintptr(unsafe.Pointer(&query[0])), 2, uintptr(unsafe.Pointer(&mib[0])), uintptr(unsafe.Pointer(&size)), uintptr(unsafe.Pointer(&encoded[0])), uintptr(len(encoded))); errno != 0 {
		return 0
	}
	value, err := rawSysctl(mib[:size/4])
	if err != nil {
		return 0
	}
	switch len(value) {
	case 4:
		return uint64(binary.LittleEndian.Uint32(value))
	case 8:
		return binary.LittleEndian.Uint64(value)
	}
	return 0
}

func cString(raw []byte) string {
	if end := bytes.IndexByte(raw, 0); end >= 0 {
		return string(raw[:end])
	}
	return string(raw)
}

func processArguments(pid int) (string, []string) {
	raw, err := rawSysctl([]int32{kernelNode, kernelProcessArguments, int32(pid)})
	if err != nil || len(raw) < 4 {
		return "", nil
	}
	count := int(binary.LittleEndian.Uint32(raw))
	rest := raw[4:]
	end := bytes.IndexByte(rest, 0)
	if end < 0 {
		return "", nil
	}
	executable := string(rest[:end])
	rest = rest[end:]
	for len(rest) > 0 && rest[0] == 0 {
		rest = rest[1:]
	}
	arguments := make([]string, 0, count)
	for len(arguments) < count && len(rest) > 0 {
		end = bytes.IndexByte(rest, 0)
		if end < 0 {
			arguments = append(arguments, string(rest))
			break
		}
		arguments = append(arguments, string(rest[:end]))
		rest = rest[end+1:]
	}
	return executable, arguments
}

func describeProcess(pid int, ticks float64) (listedProcess, bool) {
	info := make([]byte, procBsdInfoSize)
	if count, err := procInfo(procInfoPidInfo, pid, procPidBsdInfo, info); err != nil || count != procBsdInfoSize {
		return listedProcess{}, false
	}
	word := func(offset int) uint32 { return binary.LittleEndian.Uint32(info[offset:]) }
	process := listedProcess{
		pid:        int(word(12)),
		ppid:       int(word(16)),
		uid:        int(word(20)),
		gid:        int(word(24)),
		ruid:       int(word(28)),
		rgid:       int(word(32)),
		shortName:  cString(info[48:64]),
		name:       cString(info[64:96]),
		pgid:       int(word(100)),
		jobs:       int(word(104)),
		terminal:   word(108),
		foreground: int(word(112)),
		nice:       int(int32(word(116))),
		flags:      word(0),
		status:     word(4),
		started:    time.Unix(int64(binary.LittleEndian.Uint64(info[120:])), int64(binary.LittleEndian.Uint64(info[128:]))*1000),
	}
	if process.name == "" {
		process.name = process.shortName
	}
	task := make([]byte, procTaskInfoSize)
	if count, err := procInfo(procInfoPidInfo, pid, procPidTaskInfo, task); err == nil && count == procTaskInfoSize {
		process.virtual = binary.LittleEndian.Uint64(task[0:])
		process.resident = binary.LittleEndian.Uint64(task[8:])
		total := float64(binary.LittleEndian.Uint64(task[16:]) + binary.LittleEndian.Uint64(task[24:]))
		process.processor = time.Duration(total * ticks)
		process.running = binary.LittleEndian.Uint32(task[88:]) > 0
		process.priority = int(int32(binary.LittleEndian.Uint32(task[92:])))
	}
	if process.status != processStatusZombie {
		process.executable, process.arguments = processArguments(pid)
	}
	return process, true
}

func kernelProcessTable() map[int]listedProcess {
	every := map[int]listedProcess{}
	raw, err := rawSysctl([]int32{kernelNode, kernelProcesses, kernelAllProcesses})
	if err != nil {
		return every
	}
	for offset := 0; offset+kernelProcessInfoSize <= len(raw); offset += kernelProcessInfoSize {
		entry := raw[offset : offset+kernelProcessInfoSize]
		word := func(at int) uint32 { return binary.LittleEndian.Uint32(entry[at:]) }
		process := listedProcess{
			pid:        int(int32(word(40))),
			ppid:       int(int32(word(560))),
			pgid:       int(int32(word(564))),
			uid:        int(word(420)),
			ruid:       int(word(392)),
			gid:        int(word(400)),
			rgid:       int(word(400)),
			terminal:   word(572),
			foreground: int(int32(word(576))),
			status:     uint32(entry[36]),
			nice:       int(int8(entry[242])),
			shortName:  cString(entry[243:260]),
			started:    time.Unix(int64(binary.LittleEndian.Uint64(entry[0:])), int64(word(8))*1000),
		}
		process.name = process.shortName
		if process.terminal != noTerminalDevice {
			process.flags = processFlagTerminal
		}
		every[process.pid] = process
	}
	return every
}

func visibleProcesses() ([]listedProcess, error) {
	needed, err := procInfo(procInfoListPids, procAllPids, 0, nil)
	if err != nil {
		return nil, err
	}
	buffer := make([]byte, needed+256*4)
	count, err := procInfo(procInfoListPids, procAllPids, 0, buffer)
	if err != nil {
		return nil, err
	}
	ticks := 1.0
	if frequency := sysctlNumber("hw.tbfrequency"); frequency > 0 {
		ticks = float64(time.Second) / float64(frequency)
	}
	every := kernelProcessTable()
	processes := []listedProcess{}
	for offset := 0; offset+4 <= count; offset += 4 {
		pid := int(int32(binary.LittleEndian.Uint32(buffer[offset:])))
		if pid < 0 {
			continue
		}
		if process, found := describeProcess(pid, ticks); found {
			processes = append(processes, process)
		} else if process, found := every[pid]; found {
			processes = append(processes, process)
		}
	}
	sort.Slice(processes, func(left, right int) bool { return processes[left].pid < processes[right].pid })
	return processes, nil
}

func (process listedProcess) commandLine() string {
	if len(process.arguments) == 0 {
		if process.status == processStatusZombie {
			return "<defunct>"
		}
		return "(" + process.name + ")"
	}
	return strings.Map(func(character rune) rune {
		if character < 0x20 || character == 0x7f {
			return '?'
		}
		return character
	}, strings.Join(process.arguments, " "))
}

func (process listedProcess) commandName() string {
	if len(process.arguments) > 0 && process.arguments[0] != "" {
		return process.arguments[0]
	}
	if process.executable != "" {
		return process.executable
	}
	return process.name
}

var userNames = map[int]string{}

func (process listedProcess) userName() string {
	if name, found := userNames[process.uid]; found {
		return name
	}
	name := strconv.Itoa(process.uid)
	if process.uid == os.Getuid() && os.Getenv("USER") != "" {
		name = os.Getenv("USER")
	} else if found, err := user.LookupId(name); err == nil {
		name = found.Username
	}
	userNames[process.uid] = name
	return name
}

func (process listedProcess) terminalName(short bool) string {
	if process.terminal == noTerminalDevice || process.flags&processFlagTerminal == 0 {
		return "??"
	}
	minor := process.terminal & 0xffffff
	if short {
		return "s" + pad3(int(minor))
	}
	return "ttys" + pad3(int(minor))
}

func (process listedProcess) state() string {
	letter := "S"
	switch {
	case process.status == processStatusZombie:
		letter = "Z"
	case process.status == processStatusStopped:
		letter = "T"
	case process.running:
		letter = "R"
	}
	if process.flags&processFlagExiting != 0 {
		letter += "E"
	}
	if process.nice > 0 {
		letter += "N"
	} else if process.nice < 0 {
		letter += "<"
	}
	if process.flags&processFlagSessionLead != 0 {
		letter += "s"
	}
	if process.flags&processFlagTerminal != 0 && process.foreground == process.pgid {
		letter += "+"
	}
	return letter
}

func pad3(value int) string {
	return fmt.Sprintf("%03d", value)
}
