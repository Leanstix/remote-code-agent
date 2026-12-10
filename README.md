# Remote Code: Workstation Agent

Remote Code is a developer tool for monitoring and interacting with explicitly shared workstation applications and terminal sessions from an Android phone.

## Planned scope

An npm-distributed TypeScript CLI is the starting proposal. Native components may be needed for window discovery, capture, permissions, and input. Users choose what to share, including existing application windows. Visual sharing is distinct from text terminal I/O, which requires a supported attachment or multiplexer, or an agent-managed terminal. Windows, macOS and Linux are targets, not verified support; input targeting and Wayland permissions need validation.

## Status

The TypeScript agent pairs through an account-approved code, lists existing tmux panes, and relays one explicitly selected pane. Remote input is opt-in. Screens update approximately once per second. Navigation keys support interactive terminal questions. The underlying session keeps running when sharing stops.

## Install from source

Requires Node.js 24 or newer and tmux. Linux is verified. macOS and WSL require runtime testing. Native Windows application capture remains planned.

```sh
npm ci
npm run build
npm test
npm link
remote-code pair --server http://localhost:3001
```

Sign in on the website, enter the displayed code, and approve the workstation. Pairing expires after ten minutes. Remote servers require HTTPS. Device credentials are stored in `~/.remote-code/device.json` with restricted file permissions. `REMOTE_CODE_CONFIG` overrides this path for development.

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

The current adapter attaches to tmux. General application-window selection, native Windows capture, video streaming, and per-assistant structured controls remain planned. There is no published npm release yet.

## Related repositories

- [remote-code-web](https://github.com/Leanstix/remote-code-web)
- [remote-code-android](https://github.com/Leanstix/remote-code-android)
- [remote-code-server](https://github.com/Leanstix/remote-code-server)
- [remote-code-vscode](https://github.com/Leanstix/remote-code-vscode)

## License

License selection is pending. No open-source license has been granted yet.
