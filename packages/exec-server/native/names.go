package main

import "github.com/outermachines/visor/guest"

const outerLinkProtocol = "outer.place-join.v1"

var outerNames = visor.Names{
	Log:             "exec-server",
	Host:            "Gateway",
	Machine:         "place",
	Owner:           "Outer",
	LinkProtocol:    outerLinkProtocol,
	GuestExecutable: outerGuestExecutable,
	DialArgument:    "outer.dial=",
	BootDialFile:    "/private/var/run/outer-boot/dial",
	SetupFolder:     outerSetupFolder,
	EgressAnchor:    outerEgressAnchor,
	WorkspaceRoot:   "/workspace/outer-folders",
	ServiceDomain:   "outer",
	ServiceVariable: "OUTER_SERVICE_",
}
