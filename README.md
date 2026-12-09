<p align="center"><code>curl -fsSL https://outer.computer/install.sh | sh</code><br />or <a href="https://github.com/OuterMachines/outer/releases"><strong>download the desktop app</strong></a></p>

<p align="center"><strong>Outer</strong> puts persistent agents to work on computers you own.</p>

<p align="center">
  

https://github.com/user-attachments/assets/30ec2679-96e7-4530-b96b-3a79b7d424d8


</p>

Give everything its own agent: one for your site, one for your inbox, one for
the trip. Each keeps its own memory, tools and computers, works while you're
away and asks before it acts. It runs Claude, Codex, Cursor, OpenCode and Pi on
the subscriptions you already pay for.

If you want Outer on your Mac or Linux desktop, [download the app](https://github.com/OuterMachines/outer/releases).
<br />If you want it on a server, install the `outer` command below.
<br />If you want to lend a machine to a Space without a full install, see [Join a machine](https://outer.computer/join-a-machine/).

> [!NOTE]
> Outer is in alpha. Expect rough edges, and expect things to change between
> releases.

---

## Quickstart

### Installing and running Outer

Run the following on macOS or Linux to install the `outer` command:

```shell
curl -fsSL https://outer.computer/install.sh | sh
```

The installer puts Outer under `~/.outer` and checks the download against
Outer's signing key. Then simply run `outer`. Outer starts in the background,
opens in your browser and prints a setup code for your first account.

On a server with no browser, `outer start` starts it without opening one, and
`outer install` sets it up as a launchd or systemd service. `outer status`,
`outer logs` and `outer stop` do what they say.

<details>
<summary>You can also download the desktop app from the <a href="https://github.com/OuterMachines/outer/releases">latest release</a>.</summary>

Each release has the following builds:

- macOS: a `.dmg` for Apple silicon and one for Intel
- Linux: an AppImage and a `.deb` for x86_64 and for arm64

Windows is not supported yet.

</details>

### Using Outer with your subscriptions

Setup asks you to create your account, choose your agents and sign in to the
accounts you use them with. Each Space then runs on the account you choose for
it.

### Adding another computer

Install Outer on it and choose **Add this computer to my Outer** during setup.
Paired computers act as one, and the work carries on with your laptop closed.

## Docs

- [**Outer Documentation**](https://outer.computer/start/overview/)
- [**Quickstart**](https://outer.computer/start/quickstart/)
- [**Building from source**](./CONTRIBUTING.md)
- [**Writing plugins**](./packages/authoring/README.md)

This repository is licensed under the [Apache-2.0 License](LICENSE).
