# VM network (`outer-vm-network`)

The network behind a VM's network card. It is a user-mode network on the host,
for one VM, that opens every connection the guest makes through Outer's egress
broker, so programs that ignore proxy variables (browsers, native apps,
`curl --noproxy '*'`) reach the web under the same rules as a Task's commands.

It is adapted from Cua's network gateway (cua-netgw), which is built on
gvisor-tap-vsock: `native/NOTICE` says which files and how, and
`native/LICENSES` holds their licenses.

## What the guest sees

- DHCP and DNS at the gateway address. The guest needs no setting of its own.
- DNS answers every name with an address of its own range (`198.18.0.0/15` by
  default) and appends the pair to the `names` file, so a VM restored from saved
  memory, onto a new process, still reaches the names it looked up. IPv6 and
  other record types get no answer, and names without a dot, `.local`,
  `localhost` and reverse zones it did not hand out get NXDOMAIN.
- Each TCP connection is opened as `CONNECT <name>:<port>` to the egress broker,
  or `CONNECT <address>:<port>` for a connection made to an address outside the
  range, with the credential in the egress file. The guest's connection is
  accepted only once the broker answers 200, and is reset otherwise.
- UDP reaches only the resolver, whatever address it is sent to. Nothing else
  leaves.

## Running it

`outer-vm-network -config <file>` takes a JSON configuration:

- `subnet`, `gateway_ip`, `gateway_mac`: the VM's network. `guest_ip` and
  `guest_mac` together pin the guest's address.
- `listen`: `vfkit` (`unixgram://<path>`, Apple Virtualization's file-handle
  network device, after a `VFKT` greeting), `tap` (a Linux tap device by name,
  opened in this process's own network namespace) or `tap_socket` (a Unix socket
  path where root hands over an open tap device: the process takes one
  descriptor, from a sender whose uid is 0, of a tap device without packet
  information, answers `ok`, and stops listening).
- `egress_file`: holds the broker's proxy address with its credential. It is read
  again whenever it changes, so whoever owns the credential can replace it while
  the VM runs; while it is missing, every connection is refused.
- `names`, `name_range`, `ready_file`, `log_level`, `dial_timeout_seconds`.

It writes its process id to `ready_file` once it listens, serves one VM, and
exits when that VM's device disconnects or the process that started it ends.

`bun run --cwd packages/vm-network build:native` builds it for darwin-arm64,
linux-arm64 and linux-x64 into `.build/`, with the Go toolchain the script pins.
The Apple Virtualization packs carry the darwin build beside their helper, and
each Firecracker release folder carries its Linux build as `network`.
