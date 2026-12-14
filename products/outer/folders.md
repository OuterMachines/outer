# Hosting a Volume and mounting a Folder

A computer can mount a Folder independently of its Spaces. The desktop adapter
uses the signed-in local owner session. A Task needs a separate binding and
current permission for each operation. Granting stage access alone never grants
merge or publish access.

## Pause new work

Registration, mounts, replica creation and writer moves default to `true`.
Only an explicit owner request can add a replica or move the writer. Enabling
these settings starts no copies and changes no writers. Set a variable to
`false` to pause new work. An invalid value blocks the operation and identifies
the setting to fix.

| Variable | Set on | What pauses |
| --- | --- | --- |
| `OUTER_VOLUME_REGISTRATION` | Registering Gateway | Creating new Volumes |
| `OUTER_VOLUME_MOVES` | Current writer for replica requests, both Gateways for promotion | Starting a replica or promoting a ready replica to writer |
| `OUTER_FOLDER_MOUNTS` | Computer launching `folder:webdav` | Starting a new desktop view |

Restart the affected Gateway processes after changing their settings. Apply
the move setting on every participating computer. Existing replicas can
finish copying and catch up after a publication. A ready replica stays a
replica until the owner explicitly moves the writer. Once a transfer of
authority has entered the switching state, the same operation can finish
or be canceled by the current writer. Retry with
the original operation ID and generation. Confirm the writer and generation
before changing clients.

To look through a Volume's published files, open it on the Folders page and
choose **Show files**, or open it from the Folders tab of a Space that uses it.
The app opens files up to 64 MB. For larger files, use a mount or the
Gateway file content endpoint, which serves byte ranges from a pinned revision.

Open the Volume on the Folders page and use **Host and copies** to copy
it, change its host or stop using a copy. The app checks that the destination
accepts new copies. A requested copy resumes when the destination Gateway
restarts. Changing the host requires a separate decision.

Existing registrations, current mounts, pins and individually authorized
reads, writes, receipt checks and recovery stay available. Disabling new
work does not withdraw an existing grant. To remove access, revoke it
separately. Keep computers that cannot enforce the Folder’s policy out of
its serving path.

## Manage a Volume from a paired computer

Use the signed-in owner's Gateway and `spaceFolders.volumes`. A Space binding
does not grant owner rights. Supply a `destination` when registering on
another computer. The current writer handles `replicate` and `abort`. The
destination handles `advance` and `move`. Keep the operation ID and writer
generation when retrying after a lost reply.

After `replicate`, the destination fetches and verifies missing pieces in the
background. It resumes after a restart, reconnect or storage shortage. New
publications put an outdated replica back into copying until it verifies the
new revision. A manual `advance` is optional. To remove a copying or ready
replica, use `abort` with its operation ID and generation. This leaves the
writer and the other replicas in place.

For `rename` or `revoke`, read the latest `catalogVersion` and pass it as
`expectedVersion` with the generation and a new operation ID. Inspect the
latest state again if the catalog changed. Renaming keeps the Volume ID,
writer generation and Space aliases. Deleting a file removes one path,
and unbinding a Space removes only that Space's access. Revocation retires
the entire Volume. Resolve pending writes first. Paired computers that were
offline learn of the revocation when they reconnect. Each computer reclaims
eligible data while protecting outstanding edits and pinned data.

## Mount a Folder on this computer

Use a local owner profile. Supply a separate random password of at least 24
characters in `OUTER_WEBDAV_PASSWORD` for this process only. Keep it out of
command history. Run from the repository root.

```sh
bun run --cwd products/outer folder:webdav "$FOLDER_ID"
```

Use the printed loopback URL in a WebDAV client with username `outer` and that
password. The default view is read-only. It exposes committed files, including
range reads, and follows authorized remote hosts.

For a Volume, add `--writable-volume` to allow conditional WebDAV writes.
Use a client that sends the exact ETag in `If-Match` when replacing an
existing file or holds the required lock. To create a file, use
`If-None-Match: *`. A write without a required precondition returns 428.
A stale precondition returns 412. Retain your draft, reload the current
revision and reconcile it before trying again. Upload each replacement with
its exact `Content-Length`. The adapter stages the stream privately on the
profile disk. If you need more room, set `OUTER_VOLUME_STAGING_DIRECTORY`
to an absolute directory on a disk with space for the upload.

Use read-only mounts with macOS `mount_webdav` or Linux `rclone mount`.
Use a separate WebDAV client that supports conditional writes to save your
edits. A writable mount alone cannot guarantee that a file manager protects
against concurrent changes.

Wait for client writes to finish and locks to be released before unmounting.
An authenticated `OPTIONS` on a writable view reports `X-Outer-Active-Writers`
and `X-Outer-Locks`. Keep your draft if a save is unconfirmed. Unmount in the
client, then stop the adapter. Remount after a host move to acquire the new
generation. Unmounting leaves the hosted Folder and Space settings intact.

## Keep a Volume file offline

```sh
bun run --cwd products/outer folder:pin "$VOLUME_ID" pin "clips/source.mov" 536870912
bun run --cwd products/outer folder:pin "$VOLUME_ID" status "clips/source.mov"
bun run --cwd products/outer folder:pin "$VOLUME_ID" sync "clips/source.mov"
```

The optional last argument sets a byte budget for this command across the
Volume's pins in your current profile. The example sets 512 MiB. Omit it to
use the available disk space. An unfinished download reserves its full target
size against later budget checks.

Wait for `ready` before going offline. If the transfer stops, run `status`
with the original path. A `partial` result shows the target `revision`, total
`bytes`, verified `downloaded` bytes and `remaining` bytes. Older downloads
without revision information show only `buffered` bytes. A partial file is
not available for editing. Run `pin` again to check the current revision and
resume using only verified data, or `evict` to discard the incomplete download
and release the reservation.

Edit the returned `file` path. Check `status` using the original Volume path,
including after a local rename. A dirty pin survives restart. Run `sync`
again after a lost reply so the adapter checks the saved publication
before retrying. If the host also changed the file, review both
versions before using `keep-local` or `keep-both` in place of `sync`.
Keeping both preserves the host’s version and writes your edited file under
a conflict name. For a local deletion, keeping both retains the host’s file.
Use `evict` to remove a clean local copy. A dirty pin must be reconciled first.
