package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	processToolMatched  = 0
	processToolNone     = 1
	processToolSyntax   = 2
	processToolFailed   = 3
	commandHostArgument = "command-host"
	mcpServerArgument   = "mcp-server"
)

var processSignals = []struct {
	name   string
	number syscall.Signal
}{
	{"HUP", syscall.SIGHUP}, {"INT", syscall.SIGINT}, {"QUIT", syscall.SIGQUIT}, {"ILL", syscall.SIGILL},
	{"TRAP", syscall.SIGTRAP}, {"ABRT", syscall.SIGABRT}, {"EMT", syscall.SIGEMT}, {"FPE", syscall.SIGFPE},
	{"KILL", syscall.SIGKILL}, {"BUS", syscall.SIGBUS}, {"SEGV", syscall.SIGSEGV}, {"SYS", syscall.SIGSYS},
	{"PIPE", syscall.SIGPIPE}, {"ALRM", syscall.SIGALRM}, {"TERM", syscall.SIGTERM}, {"URG", syscall.SIGURG},
	{"STOP", syscall.SIGSTOP}, {"TSTP", syscall.SIGTSTP}, {"CONT", syscall.SIGCONT}, {"CHLD", syscall.SIGCHLD},
	{"TTIN", syscall.SIGTTIN}, {"TTOU", syscall.SIGTTOU}, {"IO", syscall.SIGIO}, {"XCPU", syscall.SIGXCPU},
	{"XFSZ", syscall.SIGXFSZ}, {"VTALRM", syscall.SIGVTALRM}, {"PROF", syscall.SIGPROF}, {"WINCH", syscall.SIGWINCH},
	{"INFO", syscall.SIGINFO}, {"USR1", syscall.SIGUSR1}, {"USR2", syscall.SIGUSR2},
}

func runProcessTool(name string, arguments []string) (int, bool) {
	switch name {
	case "ps":
		return runPs(arguments, os.Stdout, os.Stderr), true
	case "pgrep":
		return runProcessMatch("pgrep", arguments, os.Stdout, os.Stderr), true
	case "pkill":
		return runProcessMatch("pkill", arguments, os.Stdout, os.Stderr), true
	case "killall":
		return runKillall(arguments, os.Stdout, os.Stderr), true
	}
	return 0, false
}

func signalNamed(text string) (syscall.Signal, bool) {
	if number, err := strconv.Atoi(text); err == nil {
		return syscall.Signal(number), number >= 0 && number < 32
	}
	upper := strings.TrimPrefix(strings.ToUpper(text), "SIG")
	if upper == "IOT" {
		return syscall.SIGABRT, true
	}
	for _, signal := range processSignals {
		if signal.name == upper {
			return signal.number, true
		}
	}
	return 0, false
}

func shortSignalName(number syscall.Signal) string {
	for _, signal := range processSignals {
		if signal.number == number {
			return signal.name
		}
	}
	return strconv.Itoa(int(number))
}

func signalList() string {
	names := make([]string, 0, len(processSignals))
	for _, signal := range processSignals {
		names = append(names, signal.name)
	}
	return strings.Join(names, " ")
}

func ownExecutablePath() string {
	executable, err := os.Executable()
	if err != nil {
		return ""
	}
	if resolved, err := filepath.EvalSymlinks(executable); err == nil {
		return resolved
	}
	return executable
}

func sessionProcesses() ([]listedProcess, error) {
	listed, err := visibleProcesses()
	if err != nil {
		return nil, err
	}
	own := ownExecutablePath()
	processes := listed[:0]
	for _, process := range listed {
		machinery := len(process.arguments) > 1 && (process.arguments[1] == commandHostArgument || process.arguments[1] == mcpServerArgument)
		if machinery && own != "" && process.executable == own {
			continue
		}
		processes = append(processes, process)
	}
	return processes, nil
}

func splitList(value string) []string {
	return strings.FieldsFunc(value, func(character rune) bool {
		return character == ',' || character == ' ' || character == '\t'
	})
}

type processSelection struct {
	pids      map[int]bool
	groups    map[int]bool
	parents   map[int]bool
	terminals map[string]bool
	users     map[string]bool
	realUsers map[string]bool
	gids      map[int]bool
}

func numbers(value string, into map[int]bool, ownGroup bool) bool {
	for _, entry := range splitList(value) {
		number, err := strconv.Atoi(entry)
		if err != nil || number < 0 {
			return false
		}
		if number == 0 && ownGroup {
			number = syscall.Getpgrp()
		}
		into[number] = true
	}
	return true
}

func names(value string, into map[string]bool) {
	for _, entry := range splitList(value) {
		into[entry] = true
	}
}

func terminalMatches(wanted map[string]bool, process listedProcess) bool {
	short, long := process.terminalName(true), process.terminalName(false)
	return wanted[short] || wanted[long] || wanted["/dev/"+long] || wanted[strings.TrimPrefix(long, "tty")]
}

func userMatches(wanted map[string]bool, uid int, process listedProcess) bool {
	if wanted[strconv.Itoa(uid)] {
		return true
	}
	return uid == os.Getuid() && wanted[process.userName()]
}

func (selection processSelection) any() bool {
	return len(selection.pids)+len(selection.groups)+len(selection.parents)+len(selection.terminals)+len(selection.users)+len(selection.realUsers)+len(selection.gids) > 0
}

func (selection processSelection) admits(process listedProcess) bool {
	if len(selection.pids) > 0 && !selection.pids[process.pid] {
		return false
	}
	if len(selection.groups) > 0 && !selection.groups[process.pgid] {
		return false
	}
	if len(selection.parents) > 0 && !selection.parents[process.ppid] {
		return false
	}
	if len(selection.terminals) > 0 && !terminalMatches(selection.terminals, process) {
		return false
	}
	if len(selection.users) > 0 && !userMatches(selection.users, process.uid, process) {
		return false
	}
	if len(selection.realUsers) > 0 && !userMatches(selection.realUsers, process.ruid, process) {
		return false
	}
	if len(selection.gids) > 0 && !selection.gids[process.rgid] {
		return false
	}
	return true
}

func newSelection() processSelection {
	return processSelection{pids: map[int]bool{}, groups: map[int]bool{}, parents: map[int]bool{}, terminals: map[string]bool{}, users: map[string]bool{}, realUsers: map[string]bool{}, gids: map[int]bool{}}
}

type psKeyword struct {
	header string
	right  bool
	value  func(process listedProcess, now time.Time) string
}

func processorClock(duration time.Duration) string {
	hundredths := duration.Milliseconds() / 10
	return fmt.Sprintf("%d:%02d.%02d", hundredths/6000, (hundredths/100)%60, hundredths%100)
}

func elapsedClock(duration time.Duration) string {
	seconds := int64(duration.Seconds())
	if seconds < 0 {
		seconds = 0
	}
	days, hours, minutes := seconds/86400, (seconds/3600)%24, (seconds/60)%60
	clock := fmt.Sprintf("%02d:%02d", minutes, seconds%60)
	if days > 0 {
		return fmt.Sprintf("%d-%02d:%s", days, hours, clock)
	}
	if hours > 0 {
		return fmt.Sprintf("%02d:%s", hours, clock)
	}
	return clock
}

func startedAt(started time.Time, now time.Time) string {
	switch {
	case now.Sub(started) < 24*time.Hour:
		return started.Format("3:04PM")
	case now.Sub(started) < 7*24*time.Hour:
		return started.Format("Mon03PM")
	}
	return started.Format("2Jan06")
}

func percent(part float64, whole float64) string {
	if whole <= 0 {
		return "0.0"
	}
	return strconv.FormatFloat(part*100/whole, 'f', 1, 64)
}

var physicalMemory = float64(sysctlNumber("hw.memsize"))

func psKeywords() map[string]psKeyword {
	number := func(header string, read func(process listedProcess) int) psKeyword {
		return psKeyword{header: header, right: true, value: func(process listedProcess, _ time.Time) string { return strconv.Itoa(read(process)) }}
	}
	text := func(header string, read func(process listedProcess) string) psKeyword {
		return psKeyword{header: header, value: func(process listedProcess, _ time.Time) string { return read(process) }}
	}
	command := func(header string) psKeyword {
		return text(header, func(process listedProcess) string { return process.commandLine() })
	}
	started := func(header string) psKeyword {
		return psKeyword{header: header, value: func(process listedProcess, now time.Time) string { return startedAt(process.started, now) }}
	}
	processor := psKeyword{header: "%CPU", right: true, value: func(process listedProcess, now time.Time) string {
		return percent(process.processor.Seconds(), now.Sub(process.started).Seconds())
	}}
	memory := psKeyword{header: "%MEM", right: true, value: func(process listedProcess, _ time.Time) string {
		return percent(float64(process.resident), physicalMemory)
	}}
	clock := psKeyword{header: "TIME", right: true, value: func(process listedProcess, _ time.Time) string { return processorClock(process.processor) }}
	state := text("STAT", func(process listedProcess) string { return process.state() })
	nice := number("NI", func(process listedProcess) int { return process.nice })
	zero := func(header string) psKeyword {
		return psKeyword{header: header, right: true, value: func(listedProcess, time.Time) string { return "0" }}
	}
	return map[string]psKeyword{
		"pid":     number("PID", func(process listedProcess) int { return process.pid }),
		"ppid":    number("PPID", func(process listedProcess) int { return process.ppid }),
		"pgid":    number("PGID", func(process listedProcess) int { return process.pgid }),
		"pgrp":    number("PGID", func(process listedProcess) int { return process.pgid }),
		"tpgid":   number("TPGID", func(process listedProcess) int { return process.foreground }),
		"jobc":    number("JOBC", func(process listedProcess) int { return process.jobs }),
		"uid":     number("UID", func(process listedProcess) int { return process.uid }),
		"ruid":    number("RUID", func(process listedProcess) int { return process.ruid }),
		"gid":     number("GID", func(process listedProcess) int { return process.gid }),
		"rgid":    number("RGID", func(process listedProcess) int { return process.rgid }),
		"user":    text("USER", func(process listedProcess) string { return process.userName() }),
		"ruser":   text("RUSER", func(process listedProcess) string { return process.userName() }),
		"comm":    text("COMM", func(process listedProcess) string { return process.commandName() }),
		"ucomm":   text("UCOMM", func(process listedProcess) string { return process.name }),
		"command": command("COMMAND"),
		"args":    command("ARGS"),
		"cmd":     command("CMD"),
		"stat":    state,
		"state":   state,
		"tt":      text("TT", func(process listedProcess) string { return process.terminalName(true) }),
		"tty":     text("TTY", func(process listedProcess) string { return process.terminalName(false) }),
		"time":    clock,
		"cputime": clock,
		"etime": psKeyword{header: "ELAPSED", right: true, value: func(process listedProcess, now time.Time) string {
			return elapsedClock(now.Sub(process.started))
		}},
		"etimes": psKeyword{header: "ELAPSED", right: true, value: func(process listedProcess, now time.Time) string {
			return strconv.FormatInt(int64(now.Sub(process.started).Seconds()), 10)
		}},
		"start":   started("STARTED"),
		"started": started("STARTED"),
		"stime":   started("STIME"),
		"lstart": psKeyword{header: "STARTED", value: func(process listedProcess, _ time.Time) string {
			return process.started.Format("Mon Jan _2 15:04:05 2006")
		}},
		"%cpu":  processor,
		"pcpu":  processor,
		"%mem":  memory,
		"pmem":  memory,
		"rss":   number("RSS", func(process listedProcess) int { return int(process.resident / 1024) }),
		"vsz":   number("VSZ", func(process listedProcess) int { return int(process.virtual / 1024) }),
		"nice":  nice,
		"ni":    nice,
		"pri":   number("PRI", func(process listedProcess) int { return process.priority }),
		"wchan": text("WCHAN", func(listedProcess) string { return "-" }),
		"c":     zero("C"),
		"cpu":   zero("CPU"),
		"flags": number("F", func(process listedProcess) int { return int(process.flags) }),
	}
}

type psColumn struct {
	keyword psKeyword
	header  string
}

func psFormat(value string, keywords map[string]psKeyword) ([]psColumn, string) {
	columns := []psColumn{}
	for _, entry := range splitList(value) {
		name, header, renamed := strings.Cut(entry, "=")
		keyword, found := keywords[strings.ToLower(name)]
		if !found {
			return nil, name
		}
		column := psColumn{keyword: keyword, header: keyword.header}
		if renamed {
			column.header = header
		}
		columns = append(columns, column)
	}
	return columns, ""
}

const psUsage = "usage: ps [-AaCcEefhjlMmrSTvwXx] [-O fmt | -o fmt] [-G gid[,gid...]]\n          [-g grp[,grp...]] [-u [uid,uid...]]\n          [-p pid[,pid...]] [-t tty[,tty...]] [-U user[,user...]]\n       ps [-L]\n"

func psDefault(keywords map[string]psKeyword, names string, headers map[string]string) []psColumn {
	columns, _ := psFormat(names, keywords)
	for index := range columns {
		if header, found := headers[splitList(names)[index]]; found {
			columns[index].header = header
		}
	}
	return columns
}

func psBsdCluster(token string) bool {
	if token == "" || token == "-" {
		return false
	}
	if !strings.HasPrefix(token, "-") {
		return true
	}
	letters := token[1:]
	return strings.HasPrefix(letters, "au") && strings.Trim(letters, "auxwhjlvcmre") == ""
}

func runPs(arguments []string, out io.Writer, failures io.Writer) int {
	keywords := psKeywords()
	selection := newSelection()
	columns := []psColumn{}
	added := []psColumn{}
	layout := ""
	bsd := len(arguments) > 0 && psBsdCluster(arguments[0])
	executableOnly, sortBy := false, ""
	tokens := arguments
	if bsd && !strings.HasPrefix(arguments[0], "-") {
		tokens = append([]string{"-" + arguments[0]}, arguments[1:]...)
	}
	positional := []string{}
	for index := 0; index < len(tokens); index++ {
		token := tokens[index]
		if token == "--" {
			positional = append(positional, tokens[index+1:]...)
			break
		}
		if !strings.HasPrefix(token, "-") || token == "-" {
			positional = append(positional, token)
			continue
		}
		flags := token[1:]
		for position := 0; position < len(flags); position++ {
			flag := flags[position]
			valued := strings.IndexByte("oOptUuGg", flag) >= 0 && !(bsd && index == 0 && (flag == 'u' || flag == 'g'))
			value := ""
			if valued {
				value = flags[position+1:]
				if value == "" {
					if index+1 >= len(tokens) {
						fmt.Fprintf(failures, "ps: option requires an argument -- %c\n%s", flag, psUsage)
						return processToolNone
					}
					index++
					value = tokens[index]
				}
				position = len(flags)
			}
			switch flag {
			case 'o', 'O':
				parsed, unknown := psFormat(value, keywords)
				if unknown != "" {
					fmt.Fprintf(failures, "ps: %s: keyword not found\nps: no valid keywords; valid keywords:\n", unknown)
					return processToolNone
				}
				if flag == 'o' {
					columns = append(columns, parsed...)
				} else {
					added = append(added, parsed...)
				}
			case 'p':
				if !numbers(value, selection.pids, false) {
					fmt.Fprintf(failures, "ps: illegal process id: %s\n", value)
					return processToolNone
				}
			case 't':
				names(value, selection.terminals)
			case 'U':
				names(value, selection.realUsers)
			case 'u':
				if bsd && index == 0 {
					layout = "user"
				} else {
					names(value, selection.users)
				}
			case 'G':
				if !numbers(value, selection.gids, false) {
					fmt.Fprintf(failures, "ps: illegal group id: %s\n", value)
					return processToolNone
				}
			case 'g':
				if !(bsd && index == 0) && !numbers(value, selection.groups, true) {
					fmt.Fprintf(failures, "ps: illegal process group: %s\n", value)
					return processToolNone
				}
			case 'f':
				layout = "full"
			case 'j':
				layout = "jobs"
			case 'l':
				layout = "long"
			case 'v':
				layout = "memory"
			case 'c':
				executableOnly = true
			case 'm':
				sortBy = "memory"
			case 'r':
				sortBy = "processor"
			case 'L':
				listed := make([]string, 0, len(keywords))
				for name := range keywords {
					listed = append(listed, name)
				}
				sort.Strings(listed)
				fmt.Fprintln(out, strings.Join(listed, " "))
				return processToolMatched
			case 'A', 'a', 'x', 'X', 'e', 'E', 'd', 'h', 'w', 'C', 'S', 'T', 'M':
			default:
				fmt.Fprintf(failures, "ps: illegal option -- %c\n%s", flag, psUsage)
				return processToolNone
			}
		}
	}
	for _, entry := range positional {
		if !numbers(entry, selection.pids, false) {
			fmt.Fprintf(failures, "ps: illegal argument: %s\n%s", entry, psUsage)
			return processToolNone
		}
	}
	if len(columns) == 0 {
		switch layout {
		case "user":
			columns = psDefault(keywords, "user,pid,%cpu,%mem,vsz,rss,tt,stat,start,time,command", nil)
		case "full":
			columns = psDefault(keywords, "uid,pid,ppid,c,stime,tty,time,command", map[string]string{"command": "CMD"})
		case "jobs":
			columns = psDefault(keywords, "user,pid,ppid,pgid,jobc,stat,tt,time,command", nil)
		case "long":
			columns = psDefault(keywords, "uid,pid,ppid,cpu,pri,nice,vsz,rss,wchan,stat,tt,time,command", nil)
		case "memory":
			columns = psDefault(keywords, "pid,stat,time,vsz,rss,%cpu,%mem,command", nil)
		default:
			if bsd || len(added) > 0 {
				columns = psDefault(keywords, "pid,tt,stat,time,command", nil)
			} else {
				columns = psDefault(keywords, "pid,tty,time,command", map[string]string{"command": "CMD"})
			}
		}
		if len(added) > 0 {
			columns = append(columns[:1:1], append(added, columns[1:]...)...)
		}
	}
	if executableOnly {
		for index, column := range columns {
			if column.keyword.header == "COMMAND" || column.keyword.header == "ARGS" || column.keyword.header == "CMD" {
				columns[index].keyword.value = func(process listedProcess, _ time.Time) string { return process.name }
			}
		}
	}
	processes, err := sessionProcesses()
	if err != nil {
		fmt.Fprintf(failures, "ps: could not list this place's processes: %v\n", err)
		return processToolNone
	}
	shown := []listedProcess{}
	for _, process := range processes {
		if selection.admits(process) {
			shown = append(shown, process)
		}
	}
	switch sortBy {
	case "memory":
		sort.SliceStable(shown, func(left, right int) bool { return shown[left].resident > shown[right].resident })
	case "processor":
		sort.SliceStable(shown, func(left, right int) bool { return shown[left].processor > shown[right].processor })
	}
	writeTable(out, columns, shown, time.Now())
	if selection.any() && len(shown) == 0 {
		return processToolNone
	}
	return processToolMatched
}

func writeTable(out io.Writer, columns []psColumn, processes []listedProcess, now time.Time) {
	rows := make([][]string, len(processes))
	widths := make([]int, len(columns))
	header := false
	for index, column := range columns {
		widths[index] = len(column.header)
		header = header || column.header != ""
	}
	for row, process := range processes {
		rows[row] = make([]string, len(columns))
		for index, column := range columns {
			value := column.keyword.value(process, now)
			rows[row][index] = value
			widths[index] = max(widths[index], len(value))
		}
	}
	line := func(cells []string) {
		parts := make([]string, len(cells))
		for index, cell := range cells {
			switch {
			case columns[index].keyword.right:
				parts[index] = strings.Repeat(" ", widths[index]-len(cell)) + cell
			case index == len(cells)-1:
				parts[index] = cell
			default:
				parts[index] = cell + strings.Repeat(" ", widths[index]-len(cell))
			}
		}
		fmt.Fprintln(out, strings.TrimRight(strings.Join(parts, " "), " "))
	}
	if header {
		headers := make([]string, len(columns))
		for index, column := range columns {
			headers[index] = column.header
		}
		line(headers)
	}
	for _, row := range rows {
		line(row)
	}
}

func ancestorsOf(processes []listedProcess) map[int]bool {
	parents := map[int]int{}
	for _, process := range processes {
		parents[process.pid] = process.ppid
	}
	ancestors := map[int]bool{}
	for current := os.Getppid(); current > 1 && !ancestors[current]; current = parents[current] {
		ancestors[current] = true
		if _, known := parents[current]; !known {
			break
		}
	}
	return ancestors
}

func readPidFile(path string) (int, error) {
	content, err := os.ReadFile(path)
	if err != nil {
		return 0, err
	}
	fields := strings.Fields(string(content))
	if len(fields) == 0 {
		return 0, errors.New("empty")
	}
	return strconv.Atoi(fields[0])
}

const (
	pgrepUsage = "usage: pgrep [-Lafilnoqvx] [-d delim] [-F pidfile] [-G gid]\n             [-P ppid] [-U uid] [-g pgrp] [-t tty] [-u euid] pattern ...\n"
	pkillUsage = "usage: pkill [-signal] [-ILafilnovx] [-F pidfile] [-G gid]\n             [-P ppid] [-U uid] [-g pgrp] [-t tty] [-u euid] pattern ...\n"
)

func runProcessMatch(tool string, arguments []string, out io.Writer, failures io.Writer) int {
	kill := tool == "pkill"
	usage := pgrepUsage
	if kill {
		usage = pkillUsage
	}
	selection := newSelection()
	number := syscall.SIGTERM
	fullArguments, ignoreCase, long, newest, oldest, quiet, invert, exact, ancestors := false, false, false, false, false, false, false, false, false
	delimiter, pidFile := "\n", ""
	patterns := []string{}
	for index := 0; index < len(arguments); index++ {
		token := arguments[index]
		if token == "--" {
			patterns = append(patterns, arguments[index+1:]...)
			break
		}
		if !strings.HasPrefix(token, "-") || token == "-" {
			patterns = append(patterns, token)
			continue
		}
		if kill {
			if signal, found := signalNamed(token[1:]); found {
				number = signal
				continue
			}
		}
		flags := token[1:]
		for position := 0; position < len(flags); position++ {
			flag := flags[position]
			if strings.IndexByte("dFGPUgtu", flag) >= 0 {
				value := flags[position+1:]
				if value == "" {
					if index+1 >= len(arguments) {
						fmt.Fprintf(failures, "%s: option requires an argument -- %c\n%s", tool, flag, usage)
						return processToolSyntax
					}
					index++
					value = arguments[index]
				}
				position = len(flags)
				valid := true
				switch flag {
				case 'd':
					delimiter = value
					valid = !kill
				case 'F':
					pidFile = value
				case 'G':
					valid = numbers(value, selection.gids, false)
				case 'P':
					valid = numbers(value, selection.parents, false)
				case 'g':
					valid = numbers(value, selection.groups, true)
				case 'U':
					names(value, selection.realUsers)
				case 'u':
					names(value, selection.users)
				case 't':
					names(value, selection.terminals)
				}
				if !valid {
					fmt.Fprintf(failures, "%s: illegal argument for -%c: %s\n%s", tool, flag, value, usage)
					return processToolSyntax
				}
				continue
			}
			switch flag {
			case 'a':
				ancestors = true
			case 'f':
				fullArguments = true
			case 'i':
				ignoreCase = true
			case 'l':
				long = true
			case 'n':
				newest = true
			case 'o':
				oldest = true
			case 'q':
				quiet = !kill
			case 'v':
				invert = true
			case 'x':
				exact = true
			case 'I', 'L':
			default:
				fmt.Fprintf(failures, "%s: illegal option -- %c\n%s", tool, flag, usage)
				return processToolSyntax
			}
		}
	}
	if newest && oldest {
		fmt.Fprintf(failures, "%s: -n and -o are mutually exclusive\n%s", tool, usage)
		return processToolSyntax
	}
	if len(patterns) == 0 && !selection.any() && pidFile == "" {
		fmt.Fprint(failures, usage)
		return processToolSyntax
	}
	expressions := make([]*regexp.Regexp, 0, len(patterns))
	for _, pattern := range patterns {
		source := pattern
		if exact {
			source = "^(?:" + source + ")$"
		}
		if ignoreCase {
			source = "(?i)" + source
		}
		expression, err := regexp.Compile(source)
		if err != nil {
			fmt.Fprintf(failures, "%s: Cannot compile regular expression `%s' (%v)\n", tool, pattern, err)
			return processToolSyntax
		}
		expressions = append(expressions, expression)
	}
	if pidFile != "" {
		pid, err := readPidFile(pidFile)
		if err != nil {
			fmt.Fprintf(failures, "%s: Cannot read pidfile `%s'\n", tool, pidFile)
			return processToolFailed
		}
		selection.pids[pid] = true
	}
	processes, err := sessionProcesses()
	if err != nil {
		fmt.Fprintf(failures, "%s: Cannot get this place's process list: %v\n", tool, err)
		return processToolFailed
	}
	excluded := map[int]bool{os.Getpid(): true}
	if !ancestors && !invert {
		for pid := range ancestorsOf(processes) {
			excluded[pid] = true
		}
	}
	matched := []listedProcess{}
	for _, process := range processes {
		if excluded[process.pid] || !selection.admits(process) {
			continue
		}
		subject := process.name
		if fullArguments {
			subject = process.commandLine()
		}
		hit := len(expressions) == 0
		for _, expression := range expressions {
			hit = hit || expression.MatchString(subject)
		}
		if len(expressions) > 0 && hit == invert {
			continue
		}
		matched = append(matched, process)
	}
	if (newest || oldest) && len(matched) > 1 {
		pick := matched[0]
		for _, process := range matched[1:] {
			if (newest && process.started.After(pick.started)) || (oldest && process.started.Before(pick.started)) {
				pick = process
			}
		}
		matched = []listedProcess{pick}
	}
	label := func(process listedProcess) string {
		if !long {
			return strconv.Itoa(process.pid)
		}
		if fullArguments {
			return strconv.Itoa(process.pid) + " " + process.commandLine()
		}
		return strconv.Itoa(process.pid) + " " + process.name
	}
	if !kill {
		if !quiet && len(matched) > 0 {
			labels := make([]string, len(matched))
			for index, process := range matched {
				labels[index] = label(process)
			}
			fmt.Fprint(out, strings.Join(labels, delimiter)+"\n")
		}
		if len(matched) == 0 {
			return processToolNone
		}
		return processToolMatched
	}
	signalled, failed := 0, false
	for _, process := range matched {
		if err := syscall.Kill(process.pid, number); err != nil {
			if err == syscall.ESRCH {
				continue
			}
			fmt.Fprintf(failures, "pkill: signalling pid %d: %v\n", process.pid, err)
			failed = true
			continue
		}
		signalled++
		if long {
			fmt.Fprintln(out, label(process))
		}
	}
	switch {
	case failed && signalled == 0:
		return processToolFailed
	case signalled == 0:
		return processToolNone
	}
	return processToolMatched
}

const killallUsage = "usage: killall [-delmsvqz] [-help] [-I] [-u user] [-t tty] [-c cmd] [-SIGNAL] [cmd]...\n"

func runKillall(arguments []string, out io.Writer, failures io.Writer) int {
	number := syscall.SIGTERM
	show, verbose, quiet, matching := false, false, false, false
	selection := newSelection()
	commandName := ""
	targets := []string{}
	for index := 0; index < len(arguments); index++ {
		token := arguments[index]
		if token == "--" {
			targets = append(targets, arguments[index+1:]...)
			break
		}
		if !strings.HasPrefix(token, "-") || token == "-" {
			targets = append(targets, token)
			continue
		}
		option := token[1:]
		switch option {
		case "help":
			fmt.Fprint(failures, killallUsage)
			return processToolNone
		case "l":
			fmt.Fprintln(out, signalList())
			return processToolMatched
		case "s", "d":
			show = true
			continue
		case "v":
			verbose = true
			continue
		case "q":
			quiet = true
			continue
		case "m":
			matching = true
			continue
		case "e", "z", "I":
			continue
		case "u", "t", "c":
			if index+1 >= len(arguments) {
				fmt.Fprint(failures, killallUsage)
				return processToolNone
			}
			index++
			switch option {
			case "u":
				names(arguments[index], selection.users)
			case "t":
				names(arguments[index], selection.terminals)
			case "c":
				commandName = arguments[index]
			}
			continue
		}
		if signal, found := signalNamed(option); found {
			number = signal
			continue
		}
		fmt.Fprintf(failures, "killall: unknown signal %s; valid signals:\n%s\n", option, signalList())
		return processToolNone
	}
	if len(targets) == 0 && commandName == "" && !selection.any() {
		fmt.Fprint(failures, killallUsage)
		return processToolNone
	}
	expressions := []*regexp.Regexp{}
	if matching {
		for _, target := range targets {
			expression, err := regexp.Compile(target)
			if err != nil {
				fmt.Fprintf(failures, "killall: %s: %v\n", target, err)
				return processToolNone
			}
			expressions = append(expressions, expression)
		}
	}
	processes, err := sessionProcesses()
	if err != nil {
		fmt.Fprintf(failures, "killall: could not list this place's processes: %v\n", err)
		return processToolNone
	}
	named := func(process listedProcess, target string) bool {
		return process.name == target || process.shortName == target || (len(target) > len(process.shortName) && len(process.shortName) >= 15 && strings.HasPrefix(target, process.shortName))
	}
	signalled := 0
	for _, process := range processes {
		if process.pid == os.Getpid() || !selection.admits(process) {
			continue
		}
		if commandName != "" && !named(process, commandName) {
			continue
		}
		hit := len(targets) == 0
		for index, target := range targets {
			if matching {
				hit = hit || expressions[index].MatchString(process.name)
			} else {
				hit = hit || named(process, target)
			}
		}
		if !hit {
			continue
		}
		if show {
			fmt.Fprintf(out, "kill -%s %d\n", shortSignalName(number), process.pid)
			signalled++
			continue
		}
		if err := syscall.Kill(process.pid, number); err != nil {
			continue
		}
		if verbose {
			fmt.Fprintf(out, "kill -%s %d\n", shortSignalName(number), process.pid)
		}
		signalled++
	}
	if signalled == 0 {
		if !quiet {
			fmt.Fprintln(failures, "No matching processes belonging to you were found")
		}
		return processToolNone
	}
	return processToolMatched
}
