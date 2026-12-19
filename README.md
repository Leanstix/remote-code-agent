# Remote Code: Workstation Agent

Remote Code is a developer tool for monitoring and interacting with explicitly shared workstation applications and terminal sessions from an Android phone.

## Status

The TypeScript CLI uses Electron for window discovery and macOS/X11 capture, a native Windows capture helper, and Linux desktop portals for Wayland capture. Users choose an existing application window or supported terminal. The terminal adapter attaches through tmux. Windows, macOS, and Linux are project targets. The platform matrix records implementation and runtime verification.

The TypeScript agent pairs through an account-approved code and shares an explicitly selected application window or existing tmux pane. Application images and terminal screens update approximately once per second. Remote input is opt-in. The underlying application keeps running when sharing stops.

## Install from npm

Requires Node.js 24 or newer. Once version 0.1.0 is published to npm, install the CLI with:

```sh
npm install -g @remote-code/agent
remote-code --help
remote-code pair --server https://YOUR_REMOTE_CODE_SERVER
```

Use the HTTPS address of your Remote Code backend for pairing. Sign in to the corresponding website or Android app, open **Computers**, and enter the code shown in the terminal. Installing the CLI does not host a server or create an account. The VS Code extension launches this same `remote-code` command and requires it on its extension host's PATH.

Installation downloads a platform-specific Electron runtime for desktop capture. Windows, macOS, and Linux prerequisites and permissions are listed below. To update later, run `npm install -g @remote-code/agent@latest`.

## Install from source

Requires Node.js 24 or newer. With nvm installed, `nvm install` and `nvm use` select Node 24 from this repository's `.nvmrc`. Installation downloads and verifies the platform-specific Electron desktop runtime, then extracts it in JavaScript to support older CPUs. You do not need tmux to use Remote Code. Only sharing a terminal that is already open needs it: AI conversations, AI workspaces, and app windows work without it. If package scripts are disabled or a previous desktop installation failed, run `npm run install:desktop` before using window capture. Cached Electron archives are reused and verified on retry.

```sh
nvm install
nvm use
npm ci
npm run build
npm test
npm link
remote-code pair --server http://localhost:3001
```

On a memory-constrained workstation, run installs with `NODE_OPTIONS=--max-old-space-size=2560 nice -n 15 ionice -c3 npm ci`, and run test files individually. `npm run test:installer` checks installation recovery without downloading Electron or opening a desktop session.

Sign in on the website or in the Android app, open **Computers**, enter the code, and give the computer a name. You can also name it from here with `remote-code pair --server URL --name "Office desk"`, and rename it later in either app. Pairing expires after ten minutes. Remote servers require HTTPS. Device credentials are stored in `~/.remote-code/device.json` with restricted file permissions. `REMOTE_CODE_CONFIG` overrides this path for development.

## Show the computer as online

A computer shows as online in the apps while it shares something. To see whether it can be reached before you share anything, keep this running:

```sh
remote-code online
```

It shares nothing. Ctrl+C stops it.

## Share an application window

```sh
remote-code windows
remote-code share --window window:123:0
```

Replace the example ID with the exact ID printed by `windows`. Select the source in the web or Android client signed in to the same account. The selected window is captured through the platform adapter and relayed as bounded JPEG images. The current image fits within 1440 by 1000 pixels. Clients can zoom and pan.

Windows uses native mouse, keyboard, and window capture APIs. macOS uses native input APIs and requires Accessibility permission for the terminal running the CLI, plus Screen Recording permission for capture. Linux X11 requires `xdotool`, `xclip`, and `x11-utils`.

```sh
remote-code share --window window:123:0 --interactive
```

Tap a field before typing. Clients can choose whether to press Enter after typing. Right-click is available through a browser context click or Android long-press. Input brings the chosen window to the foreground. Focus or pointer interference can cause an operation to fail. Clicks, scrolling, and dragging referring to expired images or changed window geometry are rejected. The browser wheel and a swipe on the phone scroll inside the application. Dragging in the browser, or in **Drag** mode on the phone, performs a bounded drag gesture. Keyboard shortcuts support function keys, navigation/editing keys, letters, digits, and Control/Alt/Shift/Command/Windows combinations. The primary modifier resolves to Command on macOS and Control elsewhere. Windows and X11 insert Shift+Enter between lines, with optional final Enter. macOS pastes literal multiline text using its built-in pbcopy clipboard utility. Wayland pastes literal multiline text through the approved clipboard portal. Applications determine how to handle those keys.

| Platform | Window viewing | Window input |
| --- | --- | --- |
| Linux X11 | Native application capture verified | Clicks, multiline Unicode text, shortcuts, scroll, and drag verified |
| Windows | Native PrintWindow capture verified | Clicks, multiline Unicode text, shortcuts, scroll, and drag verified |
| macOS | Electron capture verified | Clicks, multiline Unicode text, shortcuts, scroll, and drag verified |
| Linux Wayland | GNOME 46 portal and PipeWire capture verified | GNOME 46 clicks, Unicode multiline paste and submission, shortcuts, scrolling, and drag verified |

Run the command from the workstation graphical session. macOS requires Screen Recording permission for the Electron helper. A missing display, closed window, empty capture, or capture-permission error stops sharing with an explanatory message. Restore an unavailable window and start sharing again. Ctrl+C stops sharing and closes the helper. Device revocation closes the relay connection.

The VS Code extension offers **Remote Code: Share App Window** as an optional launcher. The standalone CLI supports windows from other editors and applications.

## Verify native capture

```sh
npm run build
REMOTE_CODE_TEST_DISPLAY=:99 DISPLAY=:99 npm test
```

Use an isolated X11 display with a window manager, Electron, `xmessage`, and the X11 input tools installed. The integration check opens its own application, captures that existing window, clicks its answer button, and checks that access fails after closure. Ordinary test runs skip this desktop check unless `REMOTE_CODE_TEST_DISPLAY` is set.

## Keep the computer unlocked

A locked computer refuses input to shared windows, and computers usually lock themselves after a few minutes. Whether to prevent that is your choice, and it is off unless you turn it on:

- Press the lock button of the shared window in the web or phone app, at any time while the computer is still unlocked.
- Or start with `remote-code share --window WINDOW_ID --interactive --keep-unlocked`.

Anyone at the computer can use it in the meantime. This uses the same temporary request as video players: no setting is changed, and it ends when sharing stops, even if the agent crashes. It never unlocks a computer, and locking by hand still works. On Windows, a password-protected screen saver or a company policy can still lock it. Shared terminals work while the computer is locked and do not need this.

## Wayland setup

Run from the graphical workstation session with its session D-Bus and Wayland environment available. Choose an application through the local OS picker.

```sh
remote-code windows
remote-code share --window portal:window
remote-code share --window portal:window --interactive
```

In the picker, choose the window, turn on **Allow Remote Interaction**, and press **Share**. GNOME leaves that switch off, and without it only viewing is possible.

### Bringing the window to the front on GNOME

Wayland delivers clicks and typing to whichever window is in front and lets no application raise another one's window. A small GNOME add-on does that for the window you share:

```bash
remote-code setup
```

Log out and back in once to start it. It is installed for your user only and answers two questions from programs you run: which windows are open, and whether a given one is now in front. The picker does not reveal which window was chosen, so when several have the same size, `remote-code share` asks in the terminal. If the window cannot be brought forward, the input is refused and the client says so.

Without the add-on, and on other Wayland desktops, keep the shared window in front. Input is sent to whatever is on top.

Nothing is typed while the computer is locked. A window cannot be used behind the lock screen, but shared terminals can.

The helper requires the system Python with PyGObject, GStreamer introspection, PipeWire's GStreamer plugin, JPEG/video conversion plugins, PipeWire/WirePlumber, and a desktop portal backend implementing ScreenCast and RemoteDesktop. On Ubuntu these include `python3-gi`, `gir1.2-gstreamer-1.0`, `gstreamer1.0-pipewire`, and `gstreamer1.0-plugins-good`. `REMOTE_CODE_PYTHON` can select a different Python interpreter with those system bindings.

macOS and X11 text input pastes through `pbcopy` and `xclip` respectively, replacing workstation clipboard contents. Clipboard paste preserves literal Unicode without OS typing substitutions.

Short plain text is typed with key presses. Other text, and text followed by Enter, is placed in the workstation clipboard and pasted, which needs the Clipboard portal permission. Terminal windows that ignore Ctrl+V are typed into, or receive Ctrl+Shift+V. If nothing in the window takes the text, the client reports it.

Only one application window is requested. A backend returning a monitor is rejected. KDE 5.27's combined remote desktop flow returns a monitor even for a window request, so interactive sharing on that backend is rejected. View-only window sharing uses its ScreenCast picker. Input permission and capture stop when the portal session closes.

## Native integration tests

The `Native desktop` GitHub Actions workflow runs against real Windows, macOS, and isolated X11 desktop applications. It verifies capture content, clicks, multiline Unicode typing, shortcuts, scrolling, and dragging. Screenshots and captured frames are retained as artifacts. Locally, run `REMOTE_CODE_NATIVE_TESTS=1 node --test test/native-desktop.test.mjs` after building with an available desktop session.

The separate `Wayland desktop` workflow provisions isolated GNOME and KDE desktops with PipeWire and native portals. Its GNOME test verifies real window pixels and application interaction, including Unicode paste followed by Enter submission and input to a window covered by another one. Its KDE 5.27 check verifies that an unsupported monitor fallback is rejected before sharing or input. Its picker automation is limited to the test application. Python regression checks run with `python3 -m unittest discover -s test/wayland -p 'test_*.py'`.

## Share an AI conversation directly

Run **Remote Code: Share All AI Workspaces** once in VS Code, or run `remote-code share --all-ai-workspaces` from any terminal. The agent discovers local Codex and Claude Code conversations, groups them by their recorded project path, and discovers newly created project conversations while sharing. The web and Android apps show each project as its own workspace. Open the desired workspace to use **New Claude Code**, **New Codex**, or continue an existing conversation from either provider. Each opened conversation has its own share, transcript and input target. **Conversations** switches providers or opens another conversation, and closing one there releases it without deleting its saved history.

For narrower sharing, use **Remote Code: Share Current AI Workspace** or `remote-code share --ai-workspace --cwd /path/to/project`. The all-workspaces command exposes all discovered conversation titles and makes their histories and controls accessible to your paired account, including projects you are not currently viewing. Only use it on a computer and account you trust. Repeat `--workspace /path/to/project` to include a project with no conversations yet.

Conversations that are open on the computer come first in the list, marked with where they are open and whether the assistant is working. The rest follow with the newest first, under the names Claude Code and Codex give them.

A Claude Code conversation that is open in VS Code, or in a terminal, can be opened and watched from the apps while the work goes on there. A second Claude Code on the same conversation would work against the first, so one is never started while it is open. If you open a conversation in VS Code that the apps were using, the apps finish the response in progress first. This relies on the records running Claude Code processes keep in `~/.claude/sessions`. Versions that keep none are not recognised as open.

To also reply to conversations that are open in VS Code, on Linux or macOS, run this once:

```sh
remote-code claude-bridge
```

Set `claudeCode.claudeProcessWrapper` in VS Code to the path it prints and reload the VS Code window once. VS Code then starts Claude Code through a small local wrapper, and the apps send messages, stop the work and answer questions in that same Claude Code. What you send from a phone shows in VS Code, and a question answered in one place goes away in the other. The model, permissions and reasoning of such a conversation are changed in VS Code. The wrapper's local socket and record are private to your user account. If this agent is moved or removed, the wrapper starts Claude Code directly. The Claude Code extension leaves out a few extras while a wrapper is set, such as letting Claude read the output of VS Code's terminals. Remove the setting to restore the default. Conversations open in a terminal can only be watched.

Each shared project fixes the working directory. Remote clients cannot choose arbitrary directories or executable paths; matching is by recorded path, not the project name. Up to 12 conversations can be open per workspace; provider processes start only when needed. The relay allows up to 16 sharing connections per device, including other shared sources; all-workspaces sharing allocates up to eight project managers per connection and allows up to 24 attached conversations per connection. Each workspace displays its 244 most recent or active discovered conversations plus any already attached conversations. Claude transcripts without trustworthy project metadata are excluded from discovery rather than assigned to a guessed directory. Other VS Code windows without any discovered assistant conversations are not listed automatically; use the explicit workspace flag to include empty projects. The workstation must remain online. Individual conversation sharing is also available from a shell:

```sh
remote-code sessions --provider codex
remote-code share --provider codex --thread SESSION_ID
remote-code share --provider claude --thread new
```

Use `--cwd /path/to/project` to select another project. A shared AI conversation sends text history and accepts complete prompts through the web or Android message box. `/new` starts another conversation and `/stop` interrupts a running response. When the assistant asks for permission or asks a question, the apps show it on their first screen with buttons to answer. Older apps show the commands for approving or declining instead. The provider's existing local credentials stay on the workstation.

Buttons under the message box in the apps change three things about the assistant:

- **Permissions**: Claude Code offers Ask first, Allow edits, Auto, and Plan only. Codex offers Ask first, Allow in project, Auto, and Read only. With Auto, a safety check reviews actions instead of you, so it can still ask or refuse now and then.
- **Model**: the models your own Claude Code or Codex lists.
- **Reasoning**: how deeply that model thinks.

Claude Code applies a change right away, Codex from its next response. The choice is remembered for that project folder only, in `assistants.json` beside `device.json` in `~/.remote-code`, and is used by every conversation Remote Code starts or continues there. Other folders keep what Claude Code and Codex are set to. Plan only lasts for its conversation. Delete the folder's entry from the file to go back. Anyone signed in to your Remote Code account can change these on a source shared with control, just as they can approve requests. Modes that remove every check are never offered, and the agent refuses them.

For conversations open in VS Code, **Share All AI Workspaces** (or **Share Current AI Workspace**) configures `chatgpt.cliExecutable` to a local transport wrapper. Reload each VS Code window using the assistant once to activate it. The wrapper runs the installed Codex binary with the IDE's original options and lets Remote Code connect to that same process. This avoids the `already has an active writer` error without bypassing conversation ownership. Its local socket and registry are private to your user account. Remove that setting to restore Codex's default startup.

New or unloaded Codex conversations use the managed local app-server socket. While that is off, they go through the Codex running in VS Code. With neither, run `codex app-server daemon start`. `REMOTE_CODE_CODEX_URL` can select another local app-server transport. Claude Code uses its extension-bundled binary when installed, otherwise `claude` from PATH. `REMOTE_CODE_CLAUDE` can specify its executable.

### Dictation

In a shared AI conversation that you may reply to, the website and the Android app offer a microphone. What you say is sent to this computer, turned into text here by [Whisper](https://github.com/openai/whisper), and put in the message box for you to read and send. No speech service is involved, and neither the relay nor the agent keeps the recording.

The first time, the app offers to download the model: about 160 MB, once, into `~/.remote-code/whisper-base`. An interrupted download goes on where it stopped. Turning speech into text runs in a separate process with low priority, which needs about 600 MB of memory and ends after a minute without use. One recording can last five minutes. `REMOTE_CODE_WHISPER` selects another folder for the model.

The engine is the optional package `sherpa-onnx-node`. On computers it does not support, or when npm skipped it, the microphone is not shown and everything else works as usual.

### Weak networks

Sharing is made to survive bad connections on either side. The newest part of a conversation is sent first, then only what changes, compressed, and never more than the connection has taken in. A link may fall silent for about 45 seconds before it is given up, while a change of the computer's own network is noticed within two seconds. After a short drop the agent goes on where it was, and the apps keep the conversation open and say that the computer is reconnecting. This needs a relay of the same age; with older ones everything works as before.

## Share the AI panel

Run `remote-code share --window portal:window --interactive` on GNOME, or **Remote Code: Share App Window** in VS Code. Choose the VS Code window in the system picker and enable **Allow Remote Interaction**. A local preview opens. Drag a rectangle around the AI tabs, conversation, and input box, then press **Share selected panel**. Select the source labelled **AI panel** on the web or phone.

Only the selected pixels are sent to the relay. Clicking, scrolling, and dragging use coordinates within that panel. Keep its position and width fixed while sharing. If the window changes size, sharing stops so you can select the panel again. Cancel closes the preview without publishing a source.

## Share existing work

```sh
remote-code panes
remote-code share --pane %0
```

Choose the exact pane ID printed by `panes`. This shares the existing terminal screen. Enable input explicitly when needed.

```sh
remote-code share --pane %0 --interactive
```

Run `remote-code panes` from any terminal on the workstation to find the pane running your assistant. For a new CLI session, run `tmux new -s codex` or `tmux new -s claude`, then launch the corresponding CLI inside it. Existing tmux sessions can be shared while the assistant is already running.

When you run `share --pane` from the pane you selected, Remote Code starts its relay in a separate tmux window and returns you to your shell. The command prints the window ID. Run `tmux select-window -t @ID` to see its status or press Ctrl+C there to stop sharing. When you share a different pane, the relay runs in the terminal where you launched the share. Each share appears separately on the web and Android, and you can share up to 16 sources.

Sharing recovers without attention: the agent reconnects after network changes, relay restarts, and workstation sleep, and tolerates up to 30 seconds of unresponsive capture. It stops when the window or pane closes, the workstation is revoked, or you press Ctrl+C. The workstation must be awake to be reachable.

Open a web or Android client with the same account, select the source, and send a follow-up or navigation key. Text preserves multiple lines and tabs through a dedicated tmux paste buffer. Bracketed paste is used when the target enables it. Sending text presses Enter. Interrupt sends Ctrl+C to the selected terminal. The assistant decides when to process follow-ups.

Ctrl+C in the sharing agent stops sharing. Revoke the workstation from the website to remove access. On reconnect, the agent checks that the same terminal process still exists. Inputs with unknown delivery outcomes require checking the terminal before retrying.

The terminal adapter attaches to tmux. Higher-frame-rate video remains planned. The npm package is `@remote-code/agent`; the executable it installs is `remote-code`.

## Operational tests

Run `npm run build && npm test`. The suite covers credentials, live relay recovery, native input failure cleanup, and tmux. Native desktop CI additionally verifies Windows, macOS, and X11 application effects and stale-frame rejection.

See the [shared test catalogue and pending device/desktop acceptance cases](https://github.com/Leanstix/remote-code-server/blob/main/docs/operational-integrity.md). CI runs on pull requests. Preserve individual micro commits.

## Related repositories

- [remote-code-web](https://github.com/Leanstix/remote-code-web)
- [remote-code-android](https://github.com/Leanstix/remote-code-android)
- [remote-code-server](https://github.com/Leanstix/remote-code-server)
- [remote-code-vscode](https://github.com/Leanstix/remote-code-vscode)

## License

MIT. See [LICENSE](LICENSE).
