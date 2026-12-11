# flauxde

A fake model server for testing coding agents, where every reply is one you scripted.

flauxde speaks the Anthropic Messages API, the OpenAI Responses API and Chat Completions, so Claude Code, Codex, OpenCode and the official SDKs run against it unchanged. The agent's own tool loop still runs: when the script calls the shell tool, the agent really runs the command and sends back what it printed, and flauxde answers that with the script's next step. Test what an agent harness, a plugin, an MCP server or a product built on an agent does, with no model, no key, no bill and the same answer every time.

**With an agent:** point your agent at this repo and ask it to test your harness or plugin with flauxde. It writes the script, runs the harness under `flauxde exec` and checks what the harness did, from the files it wrote and the requests flauxde recorded.

## Contents

- [Install](#install)
- [Quick Start](#quick-start)
- [What It Can Run](#what-it-can-run)
- [Scripts](#scripts)
- [Rules](#rules)
- [Command Line](#command-line)
- [From a Test](#from-a-test)
- [Control API](#control-api)
- [What It Serves](#what-it-serves)
- [How a Reply Is Made](#how-a-reply-is-made)
- [Develop](#develop)

## Install

```sh
npm install --save-dev @outermachines/flauxde
```

The server is a native binary built with Bun, one package per platform: macOS on Apple silicon and Intel, and Linux on arm64 and x64. npm installs the one for your machine, and the `flauxde` command starts it. The client library runs on Node 20.6 or later and on Bun. Set `FLAUXDE_BINARY` to run another build of the server.

## Quick Start

```sh
npx @outermachines/flauxde exec --script 'shell echo hello > hello.txt; say done' -- claude -p "write hello.txt" --allowedTools Bash
```

`exec` starts flauxde on a free port, points the command's Anthropic and OpenAI addresses at it, and exits with the command's code. Claude Code asks for a reply, gets a call to its `Bash` tool with `echo hello > hello.txt`, runs it, sends the result back, and gets `done`.

- **Allow the tools the script calls.** Claude Code run with `-p` refuses a tool it was not allowed, so without `--allowedTools Bash` the turn still ends with `done` and nothing is written.
- **Keep your own sign-ins out.** Give each harness an empty config folder (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`), or it reads your settings and history, and Codex signed in with ChatGPT goes to ChatGPT instead.
- **Each tool call ends a response.** The script above answers two requests: the shell call, then `done` once the agent sends the result.
- **Side requests take the script too.** A harness that asks a small model for a title or a summary gets the script's reply; a [rule](#rules) answers those first.

## What It Can Run

Tested on 2026-12-06. Each agent was given the script `shell echo flauxde-ran > marker.txt; say done`, ran the command, wrote the file and ended its turn with the scripted text.

| Harness | Version | How |
| --- | --- | --- |
| Claude Code | 2.1.321 | `flauxde exec -- claude -p "..." --allowedTools Bash`, with `CLAUDE_CONFIG_DIR` empty and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` |
| Codex CLI | 0.30.0 | `flauxde exec -- codex exec --skip-git-repo-check --full-auto "..."`, with `CODEX_HOME` empty |
| OpenCode | 1.19.4 | `flauxde exec -- opencode run "..."`, with the config below and `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_STATE_HOME` empty |
| Anthropic SDK | 0.91.1 | `new Anthropic({ baseURL: process.env.FLAUXDE_URL, apiKey: "flauxde" })`, streaming or not |
| OpenAI SDK | 7.19.0 | `new OpenAI({ baseURL: process.env.OPENAI_BASE_URL, apiKey: "flauxde" })`, Responses and Chat Completions |

OpenCode takes its Anthropic address from its config, an `opencode.json` in the folder it runs in:

```json
{
  "model": "anthropic/claude-sonnet-4-5",
  "permission": { "bash": "allow", "edit": "allow" },
  "provider": {
    "anthropic": {
      "options": {
        "baseURL": "{env:FLAUXDE_URL}/v1",
        "apiKey": "{env:ANTHROPIC_API_KEY}"
      }
    }
  }
}
```

## Scripts

A script is a list of actions, written as text with `;` between them, or as a JSON array:

```
shell ls; tool Read {"file_path": "README.md"}; say I read it
```

```json
[{ "shell": "ls" }, { "tool": "Read", "input": { "file_path": "README.md" } }, { "say": "I read it" }]
```

Text before a tool call goes in the same response as the call. When the script has nothing left for the turn, the reply is `Done.`, with the last tool result if there was one. A conversation with no script gets `No model script was given.`

| Text | JSON | What it does |
| --- | --- | --- |
| `say <text>` | `{"say": "<text>"}` | Answers with text |
| | `{"sayLines": {"count", "width", "first"?}}` | Answers with `count` numbered lines `width` characters wide, to fill a context |
| `shell <command>` | `{"shell": "<command>"}` | Calls the shell tool the agent offers (`Bash`, `shell`, `exec_command` and the like), filling in its command |
| `tool <name> [<json or text>]` | `{"tool": "<name>", "input"?}` | Calls the named tool; in the input, `{"fromToolResult": "<regex>"}` puts in the first match against an earlier tool result |
| `wait` | `{"wait": true}` | Ends this turn: what follows answers the person's next message |
| `delay <ms>` | `{"delayMs": <ms>}` | Waits before answering |
| `hold` | `{"hold": true}` | Holds the response until it is released or answered through the control API |
| `429` | `{"status": 429}` | Answers 429 once; the agent's retry gets the response |
| `limit <seconds>` | `{"usageLimitResetsInSeconds": <s>}` | Answers with a usage limit that resets in that many seconds |
| `fail <message>` | `{"fail": "<message>"}` | Answers 400 with a provider error |
| `toolong` | `{"contextTooLong": true}` | Answers 400: the context is too long |
| | `{"requestTooLarge": true}` | Answers 413: the request is too large |
| `streamfail` | `{"failInStream": true}` | Starts streaming, then fails partway |
| `usage <input> <output>` | `{"usage": {"input", "output", "cacheRead"?, "cacheWrite"?}}` | Reports these token counts |
| | `{"model": "<id>"}` | Names this model in the reply |

| A script reaches flauxde | Answers |
| --- | --- |
| `--script '<script>'` or `--fixture <file.json>` | Every conversation, from its first message |
| A line `model-script: <script>` in the person's message | That conversation, from that message on, ahead of the command line's script, so one server answers each test in a suite its own way |
| `script(...)` in the client, or `POST /_flauxde/script` | Every conversation from then on, in place of the command line's script |

## Rules

A rule answers every request that matches, ahead of any script, and holding every request does not hold it. `--rules <file.json>`, `rules(...)` in the client or `POST /_flauxde/rules` sets them, at most 32:

```json
[
  {
    "id": "titles",
    "match": { "messageIncludes": ["Generate a title"] },
    "actions": [{ "say": "A title" }]
  }
]
```

| Match | Matches a request |
| --- | --- |
| `{"messageIncludes": [...], "systemIncludes"?, "toolName"?}` | Whose messages hold every text (up to 8), with that system prompt text and that tool offered |
| `{"toolName": "<name>"}` | That offers the tool |
| `{"toolCount": <n>, "systemIncludes"?}` | That offers exactly `n` tools |

## Command Line

```
flauxde serve [options]                  Serve until stopped
flauxde exec [options] -- <command> ...  Serve while <command> runs
```

`exec` sets these for its command, and `serve` prints them:

| Variable | Value |
| --- | --- |
| `ANTHROPIC_BASE_URL` | `http://127.0.0.1:<port>` |
| `ANTHROPIC_API_KEY` | `flauxde` |
| `OPENAI_BASE_URL` | `http://127.0.0.1:<port>/v1` |
| `OPENAI_API_KEY` | `flauxde` |
| `FLAUXDE_URL` | `http://127.0.0.1:<port>` |

| Flag | Effect |
| --- | --- |
| `--port <n>` | Port to listen on: 4010 for `serve`, any free port for `exec` |
| `--host <address>` | Address to listen on, 127.0.0.1 unless set |
| `--script <script>` | The script, as text |
| `--fixture <file.json>` | The script, as a JSON array of actions |
| `--rules <file.json>` | Rules that answer matching requests |
| `--hold` | Hold every request until it is answered through the control API |
| `--model <id>` | A model to list at `/v1/models` (repeatable) |
| `--tag-header <tag>=<header>` | Record a request header as a tag on each request (repeatable) |
| `--requests <file.json>` | Write every request received to this file on exit |
| `--no-control` | Serve no control API |

## From a Test

```ts
import { startFlauxde } from "@outermachines/flauxde"

const flauxde = await startFlauxde({ script: "shell npm test; say tests pass" })
await runMyAgent({ env: { ...process.env, ...flauxde.env } })
const [first] = await flauxde.requests()
expect(first?.toolNames).toContain("Bash")
await flauxde.close()
```

`startFlauxde(options)` starts the server on a free port and resolves once it serves. Its options are `script` (text or actions), `rules`, `hold`, `models`, `tagHeaders`, `host`, `port`, `binary` and `startTimeoutMs`. `connectFlauxde(url)` controls a server something else started. A failed call rejects with a `FlauxdeError`.

| Member | What it does |
| --- | --- |
| `url` · `env` | The server's address, and the variables `exec` sets |
| `requests()` | Every request answered so far, oldest first, with its conversation, the tools offered, its tags and the reply sent |
| `pending()` | The requests held now |
| `waitForRequest({ match, timeoutMs })` | The first answered request that matches |
| `waitForPending({ match, timeoutMs })` | The first held request that matches |
| `script(script)` · `rules(rules)` | Replaces the script or the rules |
| `hold(enabled, { silent })` | Starts or stops holding every request; a held streaming request opens its stream and sends keepalives, unless `silent` |
| `respond(requestId, script?)` | Answers one held request, with this script or the current one |
| `streams()` | Open stepped SSE or socket streams and their remaining event counts |
| `streamOpen(requestId, script?, { emit })` | Releases a held streaming request into a paused stream after emitting `emit` events (default `1`) |
| `streamNext(requestId, count?)` | Emits `count` more events (default `1`) on an open stream and closes it once finished |
| `streamFinish(requestId)` | Emits all remaining events on an open stream and closes it cleanly |
| `streamCut(requestId, { error })` | Aborts an open stream mid-flight (or emits a provider error frame and ends when `error` is true) |
| `release()` | Lets every held request go on with the current script and finishes open stepped streams |
| `close()` | Stops the server |

## Control API

The client speaks this HTTP API, under `/_flauxde`:

| Request | What it does |
| --- | --- |
| `GET /health` | `{"ok": true}` |
| `GET /requests` | `{"requests": [...]}`: every request answered |
| `GET /arrivals` | `{"arrivals": [...], "forgotten": n}`: the newest 10,000 requests that arrived, answered or not, without their bodies, and how many older ones were dropped |
| `GET /pending` · `GET /unanswered` | The requests held now, and every request not yet answered, held or not |
| `GET /streams` | Open stepped streams (`requestId`, `api`, `totalEvents`, `sentEvents`, `remainingEvents`, `closed`) |
| `POST /script` | `{"actions": [...]}` replaces the script |
| `POST /rules` | `{"rules": [...]}` replaces the rules |
| `POST /hold` | `{"enabled": true, "silent"?: false}` |
| `POST /respond` | `{"requestId": "...", "actions"?: [...]}` answers one held request |
| `POST /stream/open` | `{"requestId": "...", "actions"?: [...], "emit"?: 1}` opens a held streaming request in stepped mode |
| `POST /stream/next` | `{"requestId": "...", "count"?: 1}` emits the next `count` frames on an open stream |
| `POST /stream/finish` | `{"requestId": "..."}` emits all remaining frames and closes the stream |
| `POST /stream/cut` | `{"requestId": "...", "error"?: false}` cuts an open stream mid-flight |
| `POST /release` | Releases every held request and finishes open stepped streams |
| `POST /cache` | Sets how flauxde accounts for prompt caching in the usage it reports |

## What It Serves

| API | Routes |
| --- | --- |
| Anthropic | `POST /v1/messages`, streaming or not, and `POST /v1/messages/count_tokens` |
| OpenAI | `POST /v1/responses`, `POST /v1/chat/completions`, `GET /v1/models`, `POST /v1/audio/transcriptions`, `GET /v1/realtime`, `POST /v1/images/generations` and `/v1/images/edits` |
| ChatGPT, as Codex uses it signed in with ChatGPT | `/backend-api/codex/responses` over HTTP and WebSocket, `/backend-api/codex/models`, and the device-code sign-in and token refresh |
| OpenCode Zen | `/zen/v1/messages`, `/zen/v1/responses` and `/zen/v1/chat/completions` |

## How a Reply Is Made

flauxde keeps no state per conversation: it reads where the script is from the conversation the agent sends.

1. The request is recorded as it arrives, with its tags.
2. The first rule that matches answers it. Otherwise the script is the newest `model-script:` line in the person's messages, else the server's script.
3. Each `wait` splits the script into turns: the person's messages since the script started pick the turn, and the replies already made since the person's last message pick the step. A step ends at each tool call.
4. A `shell` step finds the shell tool among the tools offered and fills its schema with the command; a `tool` step fills the named tool's input, taking any `fromToolResult` from the tool results since the person's last message.
5. A held step, or every request while holding is on, waits to be released or answered. Then the delay, the error or limit, and the reply, streamed in the API's own events, with the usage the script states or an estimate from the prompt.

## Develop

```sh
git clone https://github.com/OuterMachines/flauxde
cd flauxde && bun install
bun run typecheck                      # effect-tsgo over src
bun src/cli.ts serve --script 'say hi' # the server from source
```

| File (`src/`) | Holds |
| --- | --- |
| `server.ts` | The server: routes, recording, holding, and the reply each API streams |
| `script.ts` | The script language, rules and how a reply is planned from a conversation |
| `anthropic-messages.ts` · `openai-responses.ts` · `openai-chat-completions.ts` | Each API's requests and replies |
| `chatgpt-sign-in.ts` · `chatgpt-apps.ts` · `chatgpt-images.ts` | Codex's ChatGPT sign-in, apps and images |
| `realtime-call.ts` · `transcription.ts` | Realtime calls and audio transcription |
| `cache-reuse.ts` | Prompt caching, for the usage it reports |
| `cursor-agent.ts` | A stand-in for Cursor's agent model service, for driving Cursor's agent |
| `control-api.ts` | The control API |
| `cli.ts` · `launcher.ts` | The `flauxde` command, and the Node launcher npm installs |
| `client.ts` · `platform-binary.ts` | The client library, and how it finds the binary |

Apache-2.0
