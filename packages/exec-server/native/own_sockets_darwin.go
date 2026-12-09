package main

func runOwnSockets(arguments []string) int {
	return ownSocketsRefused("only Linux keeps a command from other programs' abstract Unix sockets this way; Seatbelt keeps it from every socket its profile does not name")
}
