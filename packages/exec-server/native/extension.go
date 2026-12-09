package main

import (
	"bytes"
	"encoding/json"
	"net"
	"slices"

	"github.com/outermachines/visor/guest"
)

type outerServer struct {
	server         *visor.Server
	commands       execCommandState
	jobEnvironment map[string]string
}

type outerSpawnFields struct {
	JobEnvironment bool            `json:"jobEnvironment,omitempty"`
	CommandRules   *commandRules   `json:"commandRules,omitempty"`
	McpServers     *mcpServerRules `json:"mcpServers,omitempty"`
	CommandHost    bool            `json:"commandHost,omitempty"`
	Within         string          `json:"within,omitempty"`
}

type outerProcess struct {
	commands *commandRules
	host     *commandHostChannel
}

func outerExtension(place *outerServer) *visor.Extension {
	return &visor.Extension{
		Name:  outerName,
		Usage: usage,
		Actions: map[string]visor.Action{
			"launch_attempt": {Fenced: true},
			"verify_runtime": {Run: func(server *visor.Server) { server.VerifyInstalledRuntimes() }},
		},
		Spawn: place,
		Subcommands: map[string]func(arguments []string) int{
			"command":      runCommand,
			"mcp-server":   runMcpServer,
			"command-host": runCommandHost,
			"hold":         runHold,
			"joined":       runJoined,
			"own-sockets":  runOwnSockets,
			"dial":         runDial,
			"join":         runJoin,
		},
		Tool:  runProcessTool,
		Names: outerNames,
		Guest: func(server *visor.Server) visor.LinkHooks {
			build := newExecServerBuild()
			go build.digestSelf()
			server.SetAgentDigest(build.ownDigest)
			return (&outerLink{server: server}).hooks()
		},
	}
}

func spawnFieldsOf(request *visor.ProcessRequest) *outerSpawnFields {
	if fields, ok := request.Extension.(*outerSpawnFields); ok && fields != nil {
		return fields
	}
	return &outerSpawnFields{}
}

func commandRulesOfData(data any) *commandRules {
	if process, ok := data.(*outerProcess); ok && process != nil {
		return process.commands
	}
	return nil
}

func closeMcpChannel(channel *net.UnixConn) {
	if channel != nil {
		_ = channel.Close()
	}
}

func (place *outerServer) Claim(fields map[string]json.RawMessage) ([]string, bool, error) {
	keys := []string{}
	launches := false
	if value, present := fields["within"]; present {
		if _, err := visor.DecodeReference(value); err != nil {
			return nil, false, err
		}
		keys = append(keys, "within")
		launches = true
	} else if _, present := fields["executable"]; present {
		if value, present := fields["jobEnvironment"]; present {
			if string(value) != "true" {
				return nil, false, visor.ErrInvalidFrame
			}
			keys = append(keys, "jobEnvironment")
		}
	}
	if _, present := fields["commandRules"]; present {
		keys = append(keys, "commandRules")
	}
	if _, present := fields["mcpServers"]; present {
		keys = append(keys, "mcpServers")
	}
	if value, present := fields["commandHost"]; present {
		if !bytes.Equal(bytes.TrimSpace(value), []byte("true")) {
			return nil, false, visor.ErrInvalidFrame
		}
		keys = append(keys, "commandHost")
	}
	return keys, launches, nil
}

func (place *outerServer) Decode(payload []byte, request *visor.ProcessRequest) bool {
	var fields outerSpawnFields
	if json.Unmarshal(payload, &fields) != nil {
		return false
	}
	if !validCommandRules(fields.CommandRules) || !validMcpServerRules(fields.McpServers) || !validHostedLaunch(&fields, request) {
		return false
	}
	request.Extension = &fields
	return true
}

func (place *outerServer) Prepare(request *visor.ProcessRequest, egressEnvironment []string) (visor.Prepared, error) {
	fields := spawnFieldsOf(request)
	prepared := visor.Prepared{}
	var host *commandHostChannel
	var mcpChannel *net.UnixConn
	if fields.CommandHost {
		channel, hostEnd, err := localChannelPair()
		if err != nil {
			return visor.Prepared{}, err
		}
		host = newCommandHostChannel(channel)
		prepared.ExtraFiles = append(prepared.ExtraFiles, hostEnd)
	}
	if fields.McpServers != nil {
		channel, runnerEnd, err := localChannelPair()
		if err != nil {
			closeFiles(prepared.ExtraFiles...)
			return visor.Prepared{}, err
		}
		mcpChannel = channel
		prepared.ExtraFiles = append(prepared.ExtraFiles, runnerEnd)
	}
	environment := request.Environment
	if fields.JobEnvironment && request.Executable != "" {
		environment = withJobEnvironment(environment, place.jobEnvironment)
	}
	prepared.Environment = slices.Concat(environment, egressEnvironment, place.localEnvironment(fields))
	var pulse *placePulse
	if slices.Contains(prepared.Environment, placePulseRequest) {
		var pulseEntry string
		if pulse, pulseEntry = placePulseOf(prepared.Environment); pulse != nil {
			prepared.Environment = append(prepared.Environment, pulseEntry)
		}
	}
	prepared.Data = &outerProcess{commands: fields.CommandRules, host: host}
	prepared.Started = func(process *visor.Process) {
		if pulse != nil {
			pulse.write()
			go pulse.beat(process.Done())
		}
		if mcpChannel != nil {
			go place.serveMcpChannel(mcpChannel, mcpServerRules{Boundary: slices.Clone(fields.McpServers.Boundary), PackStore: fields.McpServers.PackStore})
		}
	}
	prepared.Exited = func(exitCode int, exitSignal string) {
		closeMcpChannel(mcpChannel)
		host.abandon(exitCode == 0 && exitSignal == "")
	}
	prepared.Abort = func() {
		closeMcpChannel(mcpChannel)
		host.close()
		pulse.close()
	}
	return prepared, nil
}
