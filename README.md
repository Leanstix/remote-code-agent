# Remote Code: Workstation Agent

Remote Code is a developer tool for monitoring and interacting with explicitly shared workstation applications and terminal sessions from an Android phone.

## Planned scope

An npm-distributed TypeScript CLI is the starting proposal. Native components may be needed for window discovery, capture, permissions, and input. Users choose what to share, including existing application windows. Visual sharing is distinct from text terminal I/O, which requires a supported attachment or multiplexer, or an agent-managed terminal. Windows, macOS and Linux are targets, not verified support; input targeting and Wayland permissions need validation.

## Status

The TypeScript agent pairs through an account-approved code and shares an explicitly selected application window or existing tmux pane. Application images and terminal screens update approximately once per second. Remote input is opt-in. The underlying application keeps running when sharing stops.

## Install from source

Requires Node.js 24 or newer. Installation downloads the platform-specific Electron desktop runtime. Terminal sharing additionally requires tmux. If package scripts are disabled, run `npm exec install-electron` before using window capture.

```sh
npm ci
npm run build
npm test
npm link
remote-code pair --server http://localhost:3001
```

Sign in on the website, enter the displayed code, and approve the workstation. Pairing expires after ten minutes. Remote servers require HTTPS. Device credentials are stored in `~/.remote-code/device.json` with restricted file permissions. `REMOTE_CODE_CONFIG` overrides this path for development.

## Share an application window

```sh
remote-code windows
remote-code share --window window:123:0
```

Replace the example ID with the exact ID printed by `windows`. Select the source in the web or Android client signed in to the same account. The selected window is captured through Electron and relayed as bounded JPEG images. The current image fits within 1440 by 1000 pixels. Clients can zoom and pan.

On Linux X11, install `xdotool` and `x11-utils` to enable clicks, typing, and keys.

```sh
remote-code share --window window:123:0 --interactive
```

Tap a field before typing. Clients can choose whether to press Enter after typing. Right-click is available through a browser context click or Android long-press. Input brings the chosen window to the foreground. Focus or pointer interference can cause an operation to fail. Taps referring to expired images or a resized window are rejected.

| Platform | Window viewing | Window input |
| --- | --- | --- |
| Linux X11 | Verified against a running application | Verified clicks, text, and keys |
| Windows | Electron capture path implemented, runtime validation pending | Pending |
| macOS | Electron capture and permission checks implemented, runtime validation pending | Pending |
| Linux Wayland | Portal integration pending | Pending |

Run the command from the workstation graphical session. macOS requires Screen Recording permission for the Electron helper. A missing display, closed window, empty capture, or capture-permission error stops sharing with an explanatory message. Restore an unavailable window and start sharing again. Ctrl+C stops sharing and closes the helper. Device revocation closes the relay connection.

The VS Code extension offers **Remote Code — Share Application Window** as an optional launcher. The standalone CLI supports windows from other editors and applications.

## Verify native capture

```sh
npm run build
REMOTE_CODE_TEST_DISPLAY=:99 DISPLAY=:99 npm test
```

Use an isolated X11 display with a window manager, Electron, `xmessage`, and the X11 input tools installed. The integration check opens its own application, captures that existing window, clicks its answer button, and checks that access fails after closure. Ordinary test runs skip this desktop check unless `REMOTE_CODE_TEST_DISPLAY` is set.

## Share existing work

```sh
remote-code panes
remote-code share --pane %0
```

Choose the exact pane ID printed by `panes`. This shares the existing terminal screen. Enable input explicitly when needed.

```sh
remote-code share --pane %0 --interactive
```

Open a web or Android client with the same account, select the source, and send a follow-up or navigation key. Text is a single line. Sending text presses Enter. Interrupt sends Ctrl+C to the selected terminal. The assistant decides when to process follow-ups.

Ctrl+C in the sharing agent stops sharing. Revoke the workstation from the website to remove access. On reconnect, the agent checks that the same terminal process still exists. Inputs with unknown delivery outcomes require checking the terminal before retrying.

The terminal adapter attaches to tmux. Higher-frame-rate video, native Windows and macOS input, Wayland portal support, and per-assistant structured controls remain planned. There is no published npm release yet.

## Related repositories

- [remote-code-web](https://github.com/Leanstix/remote-code-web)
- [remote-code-android](https://github.com/Leanstix/remote-code-android)
- [remote-code-server](https://github.com/Leanstix/remote-code-server)
- [remote-code-vscode](https://github.com/Leanstix/remote-code-vscode)

## License

License selection is pending. No open-source license has been granted yet.
