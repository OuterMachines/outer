# Hosted Gateway

A hosted computer runs exactly one gateway. On exe.dev the VM boots the gateway
image directly under the `hosted` boot contract. Provisioning hands exe.dev a
setup script that writes the gateway's settings (`OUTER_COMPUTER_ID`,
`OUTER_PAIRING_APPROVER_KEY` and, when the computer has a name,
`OUTER_COMPUTER_DISPLAY_NAME`) to `/etc/outer/gateway.env`. exe.dev places that
script at `/exe.dev/setup` and leaves running it to the image, so the image's
entrypoint runs it before it reads the settings file; the settings always exist
before the gateway starts and no restart is needed. On first start the
entrypoint also makes the computer's internal and shutdown tokens and keeps them in
`/etc/outer/gateway-tokens.env` (mode 0600), so no credential ever travels in
the setup script. The image itself sets the scheduled on-computer
snapshot settings: a backup every hour, the newest 24 kept, in
`/var/lib/outer/backups` (`OUTER_BACKUP_ROOT`), inside the image's
`/var/lib/outer` volume, so the backups last as long as the substrate's volume
and not only as long as the container; off-site backup is optional. A gateway with neither setup
script nor settings file starts with the image environment alone and the
`hosted` contract refuses it for the missing computer id; a setup script that
fails, or a settings path that is not a readable file, stops the start, so a
provisioned computer never boots without the identity provisioning chose for
it.

A hosted computer is private by default, and its image names no network. It is
reached through one of the gateway's own network options, the one the Outer
product offers for hosted computers (Tailscale): provisioning writes
`OUTER_NETWORK_OPTIONS` into `/etc/outer/gateway.env`, turning that option on
and every other option off, so the gateway's main listener stays on
`127.0.0.1:4040` and the option's helper, started by the gateway as `outer`,
holds the computer's tailnet device and its `ts.net` certificate and forwards
each admitted connection into the gateway's forwarded front entrance. The
helper starts with an empty environment in the option's private folder under
the gateway's temporary folder, writes nothing outside it, and the folder goes
when the option stops. Nothing
is installed as root for networking, no system `tailscaled` runs and no reverse
proxy sits in front of the gateway. The entrypoint runs as root, starts the
gateway only once the secret store's wrap key exists (below), and runs root
setup requests from other plugins. The gateway runs as the `outer` user, with
`outer`'s home.

Setting the computer up joins its device through the option's browser sign-in
link by default. At that moment the computer is reachable only over exe.dev's
SSH front door, so the provider reads the option's state there: it runs
`outer-gateway-network <option>` as root, which hands over the wrap key and
any credential, then prints the option's state as one JSON line, from the file
the gateway writes for each option in `OUTER_NETWORK_OPTION_SPOOL`
(`/var/lib/outer/network-options/<option>.json`, mode 0600, owned by `outer`
and read as `outer`): `starting`, `needs_you` with the sign-in link and what to
do, `joined` with the https address, or `failed` with the option's reason while
it starts itself again. The entrypoint removes those files before each start of
the gateway, so after a restart the command answers only what the running
gateway has written, and until it writes, waits up to twenty seconds and then
says Outer is still starting. The provisioning computer asks every three seconds and
shows each new state in the setup's progress, the link included, and the
`needs_you` step waits for the person without timing out. Once the answer is
`joined`, provisioning pairs with the computer at that address, through this
computer's own option of the same kind when it has one. When the person
chooses to join with an auth key instead, the key, held in the provisioning
computer's secret store for that person and option, travels only on that
command's standard input; the script writes it as `outer` to
`<option>.credential` (mode 0600) in the same folder, the gateway reads and
removes it before it opens the option, and hands it to the option for its
first start only; it is never in the setup script, the settings, the image, an
exe.dev API call, the remote argv or the secret store of either computer once
the device has joined. A computer whose sign-in has lapsed cannot be reached
over the tailnet, so `gateway.internal.fleet.provisioning.network` reads the
same answer over the same channel, with the fresh sign-in link the option
shows then. Every other plugin's root step reaches the computer after pairing.
The gateway leaves each one in `$OUTER_RUNTIME_ROOT/setup`
(`OUTER_SETUP_SPOOL`), and again when its script changes; the service manager
runs them as root one at a time and records in `<plugin>.applied` what it
applied and in `<plugin>.failed` what failed, with its exit code and last line
of error.

Root never writes through a path the `outer` user controls. Root's own files
live in `/etc/outer`, a folder only root writes: the tokens, the gateway's pid
(`gateway.pid`), its restart mark (`gateway.restart`) and the logs of the
setups root runs (`logs/`). The setup spool, the network option folder and the
gateway's store belong to the `outer` user, so whatever root must change or read
there it does as `outer`, through `setpriv`: the entrypoint makes both folders,
mode 0700 whatever the umask, moves a request to run, records what it applied
and removes it as `outer`, `outer-gateway-network` writes a credential and
reads an option's state as `outer`, and an update puts a store back as
`outer`. A link the
`outer` user plants in its own folders therefore leads nowhere it could not
write itself.

Agent work never runs unconfined as `outer` (NET-100). The person's Tasks run
in this computer's sandbox, bubblewrap, which the image ships with util-linux's
`nsenter`: a Task's processes run under `outer`'s uid, see the system's
read-only folders, their own Task folders and the paths the sandbox grants, and
see neither `/etc/outer`, the setup spool, the runtime root's own files, the
store nor the keys. OpenCode reaches its model there through the Linux sandbox
bridge. `outer`'s login shell is `/usr/sbin/nologin`, and the entrypoint starts
the gateway as `outer` with no `SHELL`, so the gateway, which takes its
account's shell from `SHELL`, finds none and this computer offers no
unconfined environment: the person's own `local-computer` environments say they
cannot run anything because this computer runs Tasks only in its sandbox, a new
Space is born with `local-computer-sandboxed` attached as its default, and
attaching an own environment is refused with `place_cannot_run`. The
model-only environment, which runs no command, still runs there, so a Space's
Reviewer answers Approve for me requests without a card to the person.

bubblewrap needs unprivileged user namespaces and a fresh `/proc`. The image
also ships `procps`, because the gateway checks each process it starts with
`ps`. On exe.dev, which boots the image as a KVM VM with root and systemd and
no Docker seccomp profile or masked `/proc` paths, the sandbox needs none of
the settings below; that rests on the VM's kernel and is expected to work, but
it is not proven, since nothing here reaches exe.dev.

A Docker container refuses both by default, so both compose files run the
`gateway` container, and only it, with these settings and nothing wider: no
`--privileged`, no capability, no unconfined seccomp or AppArmor and no device.

- `security_opt: seccomp=./seccomp-bubblewrap.json`, a path relative to the
  compose file. The profile is Docker 29.9.1's default seccomp profile (moby's
  `profiles/seccomp/default.json`, SHA-256
  `785b2429264afba4d594320337cb17f144f3c7d51585f9805eef72e28f4f9334`) with
  one entry added at its end, which allows `clone`, `mount`, `pivot_root`,
  `setns`, `umount2` and `unshare`. Without `CAP_SYS_ADMIN` the default
  refuses `clone` with namespace flags, `mount`, `setns`, `umount2` and
  `unshare`, and it refuses `pivot_root` to every process. bubblewrap uses
  `clone` and `unshare` to make a sandbox's user, mount, network and process
  namespaces, and `mount`, `pivot_root` and `umount2` to build the sandbox's
  root inside them. The Linux sandbox bridge uses `setns`, through `nsenter`,
  to put a Task's sandbox in the bridge's network namespace. The container has
  no `CAP_SYS_ADMIN`, so each call works only inside a user namespace the
  process made itself. Without the entry, bubblewrap stops with
  `No permissions to create new namespace`.
- `security_opt: systempaths=unconfined` stops Docker masking paths under
  `/proc` and binding some of them read-only. The kernel lets a user namespace
  mount a new `/proc` only where the container's own `/proc` is fully visible,
  so without it bubblewrap stops with
  `Can't mount proc on /newroot/proc: Operation not permitted`. It also leaves
  `/proc/sys` and `/proc/sysrq-trigger` writable to root in the container, and
  dropping capabilities does not change that: root there could write
  `/proc/sys/kernel/core_pattern` and so run a program as the host's root. No
  process in the `gateway` container is root, so none can: the entrypoint, the
  gateway and its health check run as `outer`, and bubblewrap is root only
  inside the user namespace it makes, which is `outer` outside it, where a
  Task's processes run as `outer`'s uid. The `init` service, which runs as
  root, has neither setting. An operator's
  `docker exec --user 0` into the `gateway` container would start a root
  process there.
- `user: "10001:10001"`, `cap_drop: ALL` and
  `security_opt: no-new-privileges:true`: the gateway needs no capability, and
  bubblewrap holds the ones it uses only inside the user namespace it makes.

A Docker host that enforces AppArmor, as Ubuntu does, also confines the
container with Docker's default AppArmor profile, which refuses mounts. That
host is not proven here, since this one runs no AppArmor.

The image's health check (`outer-gateway-ready`) asks the gateway for
`/gateway/ready` and `/gateway/v1/auth/setup` on its own loopback port under
every contract. The image exposes no port, and provisioning never shares the
exe.dev proxy for the gateway's own port.

The gateway's secret store is `wrapped-encrypted-file`, and its wrap key is
made for each hosted computer by the person's computer when it provisions it:
32 random bytes in hex, sent as the first line of `outer-gateway-network`'s
standard input in the first root session. The script writes the key to
`/etc/outer/secret-store-wrap-key` (owner root, mode 0600, in a folder only
root writes) unless a key is already there, so a provisioning that is retried
keeps the first key, and it writes a credential before the key, so the gateway,
which the entrypoint starts once the key exists, finds the credential at its
first start; the sessions that only read the option's state send an empty
first line. The key is never in the image, the setup
script, the settings, an exe.dev API call, the remote argv, a log or the
Journal, and the person's computer keeps no copy. The gateway runs as `outer`
and cannot open that file, so for every gateway it starts the entrypoint, as
root, opens it on descriptor 3 and names it with
`OUTER_SECRET_STORE_WRAP_PASSPHRASE_FILE=/dev/fd/3`; the gateway reads the key
through that descriptor, and the processes it starts do not inherit it. The
secrets therefore last as long as the disk does. When the disk is destroyed
they are gone with it: the person's computer lists the hosted computer as
destroyed, and a hosted computer made again is a new VM whose provisioning
writes a new key, so its secret store starts empty and the credentials it needs
are stored on it again. A computer that has lost only its key file cannot read
its own computer key: each gateway the entrypoint starts stops moments after it
starts listening, its log naming `secret_store_key_missing`, and the entrypoint
starts it again, so the hosted computer never stays up to answer the person's
computer. Nothing on it makes a key of its own. Any gateway whose wrap key is
missing answers a request that needs a secret, such as the first person's
setup, with 503 and the code `secret_store_key_missing`, saying that the
computer's secret key file is missing.

`docker-compose.yml` runs the same image for one gateway on a host you run
yourself, reached through the network option `OUTER_NETWORK_OPTIONS` turns on,
with no reverse proxy and no published port: the gateway's main listener is
loopback inside its container. `docker-compose.public.yml` adds a Caddy for the
public exposure modes, which forwards into the gateway's forwarded front
entrance (below).

A compose-run gateway, under `hosted-compose` or `self-host`, has no
provisioning computer to make its wrap key, and no root process runs in its
container. Both compose files start the `gateway` service as `outer`
(`user: "10001:10001"`), with every capability dropped and
`no-new-privileges`, so nothing in it starts as root and nothing can become
root. The steps that need root run before it, in the one-shot `init` service
of the same compose file, which starts the same image's `outer-gateway-init`
as root with Docker's default seccomp profile and masked paths, no network and
no capability but `CHOWN`. When `/etc/outer/secret-store-wrap-key` does not
exist yet, `init` writes 32 random bytes in hex there (mode 0600), and at
every start it makes `outer` the key's owner. The `gateway` service starts only
once `init` has exited successfully; its entrypoint, as `outer`, opens the key
and hands it to the gateway on descriptor 3, as on a hosted computer. Making
the key is a step of the `init` service and not of the image because each
computer's key is its own. The folders and their owners, `/etc/outer` owned by
root and the image's `/var/lib/outer` by `outer`, are the same for every
container and are set by the image build; the host folder
`OUTER_RUNTIME_SUBSTRATE_MOUNT` names must be writable by uid 10001. In both
compose files `/etc/outer` is a named volume of its own,
`gateway-configuration` in `docker-compose.yml` and
`outer-selfhost-configuration` in `docker-compose.self-host.yml`, mounted by
`init` and `gateway` only, a folder only root writes; `init` mounts no
substrate, and an empty tmpfs at the image's `/var/lib/outer` volume, so
making it again leaves no anonymous volume behind. The sandbox never binds
`/etc/outer`, so a Task cannot read the key. An image update recreates the
containers and keeps their volumes, so the key, and with it the secrets in the
substrate, lasts across updates. Keep that volume with the substrate: a substrate whose
key volume was removed holds secrets no new key reads.

## Files

- `Dockerfile` compiles one declared Linux Gateway target in its builder with
  `products/outer/scripts/build-hosted-gateway.mjs`, and copies only that
  executable plus its release-manifest resources into a Node/Bun-free runtime
  image. That script is the one builder of every hosted Linux Gateway, the
  image's and each in-place update target the release publishes: it builds one
  target through `build-runtime-executable.mjs`, with the product's trusted
  host boundaries, the source revision `releaseSourceRevision` gives, that
  target as its only runtime target and only the product's default plugins
  bundled. Every other plugin comes from the plugin marketplace the Gateway
  reads at `OUTER_MARKETPLACE_CATALOG_URL`, or at the address the build was
  given with `--marketplace-catalog-url`; a Gateway with neither offers the
  default plugins only.
- `gateway-entrypoint.sh` is the image entrypoint: when the settings file named
  by its second argument does not exist yet it runs the setup script named by
  its first argument, exports the settings file, makes the computer's root tokens
  once when the environment supplies none, under the `hosted` contract makes
  the setup spool and the network option folder as `outer`, runs setup requests
  from `$OUTER_RUNTIME_ROOT/setup` as root and waits for the secret store's wrap
  key, then runs the gateway executable named by its third argument, with the
  wrap key on descriptor 3 and the remaining arguments, as `outer` with
  `outer`'s home through `setpriv` when it runs as root. It decides to start a gateway and records the
  gateway's pid in `/etc/outer/gateway.pid` while it holds the update lock,
  `/opt/outer/update/lock`, so an update step that holds the gateway down
  always reads the pid of the gateway it must stop.
- `gateway-init.sh`, installed as `outer-gateway-init`, is what the compose
  files' `init` service runs as root before the `gateway` service: it makes
  the secret store's wrap key when there is none and gives it to `outer`.
- `gateway-ready.sh` is the image health check and the readiness probe the
  exe.dev provider runs over SSH. The public overlay starts Caddy only once it
  passes.
- `gateway-network.sh`, installed as `outer-gateway-network`, is the hosted
  computer's network step over the provider's setup channel: it takes the wrap
  key and a credential from its standard input, hands them over as above, and
  prints the named network option's state as its one line of output.
- `gateway-update.sh`, installed as `outer-gateway-update`, carries out an
  in-place update of a hosted computer's Gateway (below). The entrypoint runs
  its `recover` step at every start and its `expire` step every second, holds
  the Gateway down while an update holds it, and starts a Gateway whose update
  is not kept yet with `OUTER_GATEWAY_UPDATE_PROBATION=true`.
- `docker-compose.yml` runs one `gateway`, after its `init` service, on a
  bridge network for its outbound connections and with no published port. It
  requires `OUTER_RUNTIME_SUBSTRATE_MOUNT`, which is mounted at
  `/var/lib/outer`, and `OUTER_NETWORK_OPTIONS`, and keeps `/etc/outer`, with
  the secret store's wrap key, in the named `gateway-configuration` volume; it
  has no shared named substrate or Docker socket. `OUTER_GATEWAY_ENV_FILE`
  names the settings file.
  In both compose files the marketplace catalog and roster SHA-256 values are
  optional: a release that bundles its plugins records none and starts without
  them, and the Gateway itself refuses to start a release that has a
  marketplace when they are missing. The execution-cell catalog SHA-256 is
  optional too: a hosted release records none, and admission never reads it.
  The public overlay and the self-host file pin Caddy's image,
  `caddy:2-alpine`, by the digest of its multi-platform index, as they require
  the Gateway image by digest.
- `seccomp-bubblewrap.json` is the seccomp profile both compose files give
  the `gateway` container: Docker's default plus the six namespace calls
  bubblewrap needs, as above.
- `docker-compose.self-host.yml` is the opt-in Docker self-host entrypoint. It
  uses `gateway.self-host.env.template`, a named `outer-selfhost-substrate`
  volume, the named `outer-selfhost-configuration` volume for `/etc/outer` and
  its wrap key, and loopback host publishing by default; Caddy is available only
  through the optional `caddy` profile, and forwards into the gateway's
  forwarded front entrance like the public overlay's.
- Every Caddyfile forwards into the gateway's forwarded front entrance, the
  unix socket `/run/outer-front/gateway.sock` in a volume only the gateway and
  Caddy mount (the image makes `/run/outer-front` owned by `outer`, mode 0700,
  so the volume starts that way), presenting `OUTER_GATEWAY_FRONT_TOKEN` as
  `Outer-Front-Token` and stating the caller's address as `Outer-Front-Caller`
  and `https` as `Outer-Front-Scheme`. The gateway admits only a forwarder with
  that token there, takes the stated caller as the request's address and https
  as its scheme, so a sign-in cookie is Secure and the local-token routes
  refuse, and drops every Forwarded, X-Forwarded and X-Real-Ip header it is
  sent; a request that reaches the gateway any other way is never taken as
  forwarded. `Caddyfile` serves the DNS-named site under Caddy's internal
  authority, for the self-host profile.
- `Caddyfile.webhooks-only` is the recommended public exposure rendering: only
  `/gateway/v1/webhooks/*` reaches the gateway and every other public request
  receives a Caddy 403.
- `Caddyfile.full-public` forwards the complete gateway surface and is reserved
  for explicitly opted-in full-public computers.
- `docker-compose.public.yml` is the public exposure overlay. It gives the
  gateway its forwarded front entrance and the front token, publishes 443,
  requires `OUTER_GATEWAY_PUBLIC_BASE_URL` and `OUTER_GATEWAY_FRONT_TOKEN`, and
  defaults to the webhooks-only Caddyfile.
- `gateway.env.template` enumerates the `hosted-compose` boot environment
  contract: the `hosted` contract plus the network options, the exposure mode,
  process label and off-site backup settings only the compose path needs.
- `gateway.self-host.env.template` enumerates the Docker self-host boot
  environment contract without Tailscale, provider-volume, or offsite-backup
  fields. It sets no `OUTER_MARKETPLACE_ROOT`: the image's release bundles its
  plugins, and a release that bundles its plugins needs no marketplace root,
  under `self-host` as under `hosted`. A Gateway that does not bundle them, a
  release with a marketplace or a Gateway run from source, refuses to start
  under `self-host` without one.
- `scripts/tailnet-reachability-probe.mjs` is the nightly acceptance probe:
  MagicDNS `/gateway/ready` must succeed from the test tailnet while the public
  IP refuses 443 and 4040.

## In-place Update of a Hosted Computer

A hosted computer keeps its disk, computer id, keys, store and pairings through an
update: only its Gateway's Linux release target is replaced, and the store
updates itself when the new Gateway starts. The person's updated, paired
computer starts it from the Computers page. That computer names the release, its
own, and checks the Linux target published with it
(`outer-hosted-gateway-<version>-<target>.tar.gz`, a target staged with its
`manifest/host-target.json`) against its own release catalog with Desktop's
host target checks. The release builds each such target with the image's
builder from the same commit and version, so an update installs the same
Gateway the image of that release carries, and the release catalog the
person's computer runs names each one under `hostedTargets` by its executable,
release manifest and release catalog digests. The provider then runs these
steps as root on the hosted computer; for exe.dev, each is one session over its
SSH front door:

1. `outer-gateway-update begin /opt/outer <name>` refuses while another update
   is in progress and starts an empty staging folder,
   `/opt/outer/update/staging/<name>`.
2. `outer-gateway-update receive /opt/outer <name>` reads every file of the
   target on its standard input, each as one line `<sha256> <mode> <bytes>
   <path>` followed by its bytes, and checks each file's digest as it arrives.
   The first file that does not match discards the staging and nothing else
   changes.
3. `outer-gateway-update install /opt/outer /etc/outer
   /var/lib/outer/gateway.sqlite <name> <probation seconds>` reads the
   whole roster on its standard input and checks that the staged tree holds
   exactly those files with those digests and nothing that is not a file. It
   moves the tree to `/opt/outer/targets/<name>`, writes
   `/opt/outer/update/record` (the previous target, the next one, the phase and
   the probation deadline), holds the Gateway down and stops it, copies the
   stopped store with its `-wal` and `-shm` to `/opt/outer/update/store`, swaps
   the `/opt/outer/gateway` link to the new target with one rename and records
   the phase `swapped`. The entrypoint then starts the new Gateway on
   probation: it updates the store at start as any start does, answers only
   its health and readiness checks, and admits no Task work and no other
   request until its update is kept. It exchanges no entries and no Journal
   commands with its paired computers, in either direction, and sends one
   only the same checks, its `/gateway/health` among them: a rollback puts
   back the store copied before the swap, and the computer would otherwise
   sign the entries a paired computer took from it on probation a second
   time, differently, which that computer refuses for good.
4. The hosted computer keeps the update once the new Gateway has reached a
   paired computer's health check, or after a minute when it has none:
   `outer-gateway-update commit` records the phase `committed`, removes the
   store copy and the target it replaced (unless that is the image's own) and
   restarts the Gateway off probation.
   It fails when no update is on probation, so a commit that arrives after the
   hosted computer put its update back is not taken as kept. Otherwise
   `outer-gateway-update rollback` puts back the store copy and the previous
   target and starts the previous Gateway.

An update that is not kept within its probation is put back by the hosted
computer itself, also when a step was cut off partway while the computer kept
running; one whose record already says `committed` is finished instead. While
an update is in progress the entrypoint starts a Gateway that refused its boot
settings (exit 78) again instead of ending, so a refused new Gateway is put
back like any other. A start after an update was cut off, by a kill
or a power loss, puts it back the same way before the Gateway starts, or
finishes keeping it when the record already says `committed`: the computer
comes up whole on the old Gateway and store or on the new ones, never a mix.
The entrypoint works from `/` and starts every Gateway in the folder the link
names at that start, so a target an update removed is never a working folder.

These piece-by-piece steps install a hosted computer's first Gateway. After
that the hosted computer updates itself. Its Gateway checks its release server
at start and on a timer for its channel's signed release note
(`hosted-<channel>.json` and its `.sig`), reports an update as available, and
installs it only when the person asks from any of their computers or with
`outer update`. The Gateway, which runs as `outer` and is not trusted to
replace itself, hands the update to root through the update spool the
entrypoint makes, `$OUTER_RUNTIME_ROOT/update-spool` (owned by `outer`,
`0700`, named to the Gateway as `OUTER_UPDATE_SPOOL`): it writes
`release.json`, `release.json.sig` and `gateway.tar.gz` there and renames
`apply.request.partial` to `apply.request`. The entrypoint's service manager
takes the request when no update is recorded and no setup script is running,
renames it `apply.running` and runs `outer-gateway-update apply /opt/outer
/etc/outer /var/lib/outer/gateway.sqlite <spool> 900`, logging to
`/etc/outer/logs/update.log`. Apply copies the three files, read with
`outer`'s rights, into root's `/opt/outer/update/incoming` and trusts only that
copy. The Gateway this computer runs, root-held, checks them as `nobody` with
`outer release-verify note`: the note must carry a signature by a key the
running build was made with, name the channel it follows and a newer version,
and name this computer's target with the archive's size and SHA-256. The
archive is unpacked as `nobody` and `outer release-verify roster` reads its
`manifest/host-target.json`, holds it to its roster digest and the signed
version, and names every file's digest and mode. Apply stages exactly those
files and installs them as step 3 does, with the same probation and roll-back.
A refusal writes `apply.failed` (the exit status, then the reason) and removes
the downloads; the Gateway reads it. Once the new Gateway has proved itself
it writes `commit.request`, and the service manager runs `outer-gateway-update
commit`, as step 4 does. While an update is recorded a new `apply.request` is
answered with `apply.failed` (75) and only `commit.request` is taken; a start
that finds `apply.running` left by a cut-off apply answers it with
`apply.failed` after the record is put back.

Besides the Gateway target, the image holds the entrypoint, the readiness
check, the network step and this update script, git, the certificate bundle,
the `outer` user and the settings provisioning wrote (`/etc/outer/gateway.env`
and the tokens). The update replaces none of them, and it leaves the secret store's wrap key where
provisioning wrote it, `/etc/outer/secret-store-wrap-key`, so the new Gateway
and a Gateway put back both read the secrets the old one wrote. The settings,
tokens and wrap key are this computer's identity and stay as they are. The
scripts define how an update is staged, held and put back, so a release
being installed does not rewrite how it is rolled back. They, git and the
certificates change only with a new image. Harness
CLIs such as OpenCode and other runtime packs are not on the image: each
Gateway fetches the versions its plugins pin, by digest, into its runtime
root, so they follow the new Gateway by themselves.

## Compose Setup

1. Write a root-owned, mode-0600 `/etc/outer/gateway.env`. Render it from
   `gateway.env.template`, replacing every token, endpoint and backup
   placeholder. Set `OUTER_GATEWAY_ENV_FILE=/etc/outer/gateway.env` for
   compose. The file must also carry the digest-pinned `OUTER_GATEWAY_IMAGE`,
   exact Linux executable target and SHA-256, and the release, built-in-bundle
   and runtime-pack catalog SHA-256 identities. Leave `OUTER_NETWORK_OPTIONS`
   as the template has it for a computer reached only on your tailnet: the
   gateway's own Tailscale device, and nothing else, serves it. No host
   `tailscaled`, auth key renderer or Caddy is needed for that.
2. Generate stable values for `OUTER_GATEWAY_INTERNAL_TOKEN` and
   `OUTER_GATEWAY_SHUTDOWN_TOKEN`. `OUTER_GATEWAY_INTERNAL_TOKEN` is a root key;
   pin it and keep the env file under host-local secret custody.
3. Set `OUTER_RUNTIME_SUBSTRATE_MOUNT` to the persistent host directory that
   holds the gateway's substrate, then start the stack:

   ```sh
   docker compose --file infra/gateway/docker-compose.yml \
     --env-file /etc/outer/gateway.env up -d
   ```

4. Sign the computer in to your tailnet with the link the gateway's Tailscale
   option shows, which this prints once it has one:

   ```sh
   docker compose --file infra/gateway/docker-compose.yml \
     --env-file /etc/outer/gateway.env exec gateway \
     outer-gateway-network tailscale </dev/null
   ```

   To join with an auth key instead, before the first start put the key, as
   the `outer` user and mode 0600, at
   `$OUTER_RUNTIME_SUBSTRATE_MOUNT/network-options/tailscale.credential`; the
   gateway reads and removes it at its first start. The command answers
   `joined` with the computer's `https://<device>.<tailnet>.ts.net` address
   once it is reachable there.

## Tailnet Acceptance

An acceptance run signs a compose-run gateway in to a test tailnet as above
and runs:

```sh
node infra/gateway/scripts/tailnet-reachability-probe.mjs \
  --magicdns "${OUTER_GATEWAY_DNS_NAME}" \
  --public-ip "${PROVIDER_PUBLIC_IPV4}"
```

The probe curls `https://${OUTER_GATEWAY_DNS_NAME}/gateway/ready` through
MagicDNS, then verifies the provider public IP refuses both 443 and 4040. A
host-published public gateway or Caddy port is a failed D1-private deploy.

## Public Exposure Modes

Private tailnet exposure remains the default
(`OUTER_GATEWAY_EXPOSURE_MODE=private`), with no reverse proxy. Public
ingress is available only for computers whose provider firewall profile admits it;
use the provider `gateway-default` profile for private computers and the
`public-ingress` profile for public computers, and set
`OUTER_COMPUTER_PUBLIC_INGRESS_CAPABLE=true` only on those computers. The recommended
public mode is `webhooks-only`, which publishes 443 and forwards only
`/gateway/v1/webhooks/*` into the gateway's forwarded front entrance.
Bootstrap, internal API, sockets, and web assets are stopped at Caddy with 403
in that mode. `full-public` uses `Caddyfile.full-public` and requires
`OUTER_GATEWAY_PUBLIC_EXPOSURE_SECURITY_EXIT_RECORDED=true` after the exit
gate. Either mode needs `OUTER_GATEWAY_FRONT_TOKEN`, a random value only Caddy
and the gateway hold; the network options stay as `OUTER_NETWORK_OPTIONS`
says, so a webhooks-only computer is still managed over its tailnet.

Run webhooks-only mode with the base compose file plus the public overlay:

```sh
OUTER_GATEWAY_DNS_NAME="computer.example.com" \
OUTER_GATEWAY_PUBLIC_BASE_URL="https://computer.example.com" \
OUTER_GATEWAY_FRONT_TOKEN="$(openssl rand -hex 32)" \
OUTER_GATEWAY_EXPOSURE_MODE="webhooks-only" \
OUTER_COMPUTER_PUBLIC_INGRESS_CAPABLE="true" \
OUTER_CADDYFILE="./Caddyfile.webhooks-only" \
docker compose \
  --file docker-compose.yml \
  --file docker-compose.public.yml \
  up -d
```

## Build a local image

Build a clean local image through BuildKit, retain its manifest digest, and use
only that exact loaded identity when deploying. The build requires
`OUTER_RELEASE_VERSION`, the version of the release the image is, and
`OUTER_SOURCE_REVISION`, the full commit id the source was made from, and fails
without either; the Gateway it compiles records both. It also fails when
`OUTER_RELEASE_VERSION` is not the product's version, the `version` of the
root `package.json`, and names both: a Gateway of another version would start
but place no Task. The release passes its own version and commit, and a local
build passes them as here:

```sh
metadata="$(mktemp)"
docker buildx build \
  --load \
  --platform linux/amd64 \
  --metadata-file "$metadata" \
  --build-arg OUTER_RELEASE_VERSION="$(bun -p "require('./package.json').version")" \
  --build-arg OUTER_SOURCE_REVISION="$(git rev-parse HEAD)" \
  --file infra/gateway/Dockerfile \
  --tag outer-gateway:ci \
  .
digest="$(node -e 'const value=require(process.argv[1]); process.stdout.write(value["containerimage.digest"])' "$metadata")"
export OUTER_GATEWAY_IMAGE="outer-gateway:ci@$digest"
docker image inspect "$OUTER_GATEWAY_IMAGE" >/dev/null
```

The previous image and compose smoke suites have been removed. New deployment
verification journeys must follow the end-to-end-only policy in the root
`AGENTS.md`.

## Docker Self-Host

The Docker self-host entrypoint is separate from the hosted compose path. It
does not require Tailscale, MagicDNS, or an attached provider volume.

Validate the example config:

```sh
docker compose \
  --file infra/gateway/docker-compose.self-host.yml \
  --env-file infra/gateway/gateway.self-host.env.template \
  config --quiet
```

Start the gateway on loopback with a durable named substrate volume:

```sh
docker compose \
  --file infra/gateway/docker-compose.self-host.yml \
  --env-file infra/gateway/gateway.self-host.env.template \
  up -d
```

By default the gateway is published only on `127.0.0.1:4040` and stores the
substrate in the named `outer-selfhost-substrate` Docker volume. Override
`OUTER_GATEWAY_BIND`, `OUTER_GATEWAY_HTTP_PORT`, or `OUTER_SUBSTRATE_VOLUME`
only when the operator has chosen a different local boundary.

To add local TLS termination, opt into the loopback Caddy profile:

```sh
docker compose \
  --file infra/gateway/docker-compose.self-host.yml \
  --env-file infra/gateway/gateway.self-host.env.template \
  --profile caddy \
  up -d
```

The Caddy profile binds `127.0.0.1:8443` by default and reuses the local
internal-CA `Caddyfile`; it is not required for the Docker self-host baseline.

### Gateway Image Digests

Outer releases do not publish a Gateway OCI image; `bun run release:publish`
ships the compiled Gateway archives and the hosted Linux Gateways instead.
Pin an image you build by its digest in `OUTER_GATEWAY_IMAGE` when validating
or starting the self-host compose entrypoint:

```sh
OUTER_GATEWAY_IMAGE="<registry>/outer-gateway@sha256:<digest>" \
docker compose \
  --file infra/gateway/docker-compose.self-host.yml \
  --env-file infra/gateway/gateway.self-host.env.template \
  config --quiet
```

## Update Runbook

Use this checklist for an in-place update of a compose-run gateway. Its
substrate directory is the authority: do not detach, replace, or recreate it
during an image update, nor the `gateway-configuration` volume that holds the
key its secrets are wrapped with.

### Inputs

- The computer's address: `https://<device>.<tailnet>.ts.net` as
  `outer-gateway-network tailscale` answers it, or the public DNS name in a
  public mode. The commands below call it `OUTER_GATEWAY_DNS_NAME`.
- The exact image digest exported as `OUTER_GATEWAY_IMAGE`.
- The root-owned `/etc/outer/gateway.env` settings file.
- A successful snapshot or external restore point for the attached substrate
  volume.
- The current `/gateway/version` and `/gateway/ready` responses from the running
  computer.

### Procedure

1. Confirm the active gateway is healthy before changing it.

   ```sh
   curl -fsS "https://${OUTER_GATEWAY_DNS_NAME}/gateway/version"
   curl -fsS "https://${OUTER_GATEWAY_DNS_NAME}/gateway/ready"
   ```

2. Pull the target images without changing the running containers.

   ```sh
   OUTER_GATEWAY_IMAGE="<registry>/outer-gateway@sha256:<digest>" \
     docker compose \
       --file docker-compose.yml --env-file "${OUTER_GATEWAY_ENV_FILE}" \
       pull gateway
   ```

3. Start the new gateway container against the existing substrate; with the
   public overlay, name its compose file too, and Caddy is recreated with it.

   ```sh
   OUTER_GATEWAY_IMAGE="<registry>/outer-gateway@sha256:<digest>" \
     docker compose \
       --file docker-compose.yml --env-file "${OUTER_GATEWAY_ENV_FILE}" \
       up -d --remove-orphans
   ```

4. Wait for the gateway to pass the deep readiness probe at its address. Its
   Tailscale device comes back from the state in its secret store, so it asks
   for no sign-in.

   ```sh
   curl -fsS "https://${OUTER_GATEWAY_DNS_NAME}/gateway/ready"
   ```

5. Verify the running version and client protocol surface.

   ```sh
   curl -fsS "https://${OUTER_GATEWAY_DNS_NAME}/gateway/version"
   ```

   A version mismatch or runtime-socket protocol refusal is a failed update, not
   a client workaround. Keep the new gateway running only if the version endpoint
   and skew/refusal behavior match the expected release.

### Store Updates

Gateway startup installs an empty substrate at its current schema, opens an
exact one as it is, and updates an older one in place with its sealed
migrations, copying the store aside first and putting it back when an update
fails. It refuses a future, foreign or divergent catalog before any write. Do
not start an older gateway binary against a substrate a newer one updated:
the generation fence refuses it, so restore the matching snapshot first.

### Rollback

Rollback is restore-based, not image-only:

1. Stop the updated compose stack.

   ```sh
   docker compose \
     --file docker-compose.yml --env-file "${OUTER_GATEWAY_ENV_FILE}" down
   ```

2. Restore the substrate volume from the snapshot taken before the update.
3. Re-run compose with the previous gateway image tag.
4. Verify `/gateway/ready` and `/gateway/version` at the gateway's address.

If the new gateway already advanced the substrate generation, do not run the old
image on the current volume. Restore the matching snapshot first.

### Drill Record

Record every update drill in this form:

```text
computer:
started_at:
from_image:
to_image:
preflight_version:
preflight_ready:
snapshot_ref:
compose_pull:
compose_up:
post_update_ready:
post_update_version:
rollback_tested:
operator:
notes:
```

