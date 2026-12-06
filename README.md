# browser-control

Thin persistent browser runtime policy for local Agent automation.

ChatGPT-facing MCP name: `macmini-browser` on macOS and `windows-browser` on
Windows. The repository, runtime service, and profile remain `browser-control`
internally.

```text
Agent
  -> platform browser MCP (browser-control runtime, Streamable HTTP)
  -> thin Runtime Policy Layer
  -> Playwright native API
  -> dedicated Google Chrome persistent context
```

Runtime defaults:

- MCP: `http://127.0.0.1:8766/mcp`
- Chrome profile: `~/browser-control/chrome-profile`
- Runtime state: `~/browser-control/runtime`
- Artifacts: `~/browser-control/artifacts`

There is no browser-agent fallback, Playwright CLI path, CDP reconnect loop, internal daemon, or arbitrary Node execution.

## MCP tools

`browser_status`, `browser_reset`, `page_list`, `page_create`, `page_close`, `page_alias`, `browser_batch`, `clipboard_read`, `clipboard_write`.

Browser startup is lazy. `browser_batch` is the normal interaction path.

## Idle browser maintenance

Windows and macOS use the same per-page idle timeout: 30 minutes by default.
Page creation, main-frame navigation and targeted browser operations refresh only
that page's timestamp; background iframe navigation and status/list probes do not.
A busy page is never pruned; unrelated idle pages remain eligible during batches.
The runtime closes eligible pages oldest first, retaining at least one existing
page. It never restarts Chrome or deletes the persistent profile for idle cleanup.

Common authentication routes are automatically excluded until navigation leaves
the route. For other interactive login/verification steps, use `page_alias`
with `idle_protected: true` and release it with `idle_protected: false` after
the user finishes (using the same alias). Explicit protection lasts until released
or the page is closed. This is not a detector of arbitrary manual activity or
unsaved forms; closed tabs can lose unsaved state. Use explicit protection for
pages that must remain open.

`browser_status` reports `idle_timeout_ms` and each page's `last_activity_at`
(UTC), `idle_ms`, `idle_protected` and `busy`.

Set `BROWSER_CONTROL_IDLE_TIMEOUT_MS` in the service environment to override
the default (`1800000`); set it to `0` to disable idle maintenance. Negative,
invalid, or values exceeding the Node timer limit (`2147483647` milliseconds)
also disable it. Restart the controller at a safe task boundary to apply changes.

Isolated real-Chrome acceptance (temporary profile, no production pages):

```bash
npm run test:idle-browser
npm run test:idle-pruning
```

## Development

```bash
npm install
npm run typecheck
npm test
npm run benchmark
```

See `docs/architecture.md` for reset semantics, batch actions, lifecycle ownership, and diagnostics bounds.

## macOS service

The production MCP server is kept alive by `launchd/com.openai.browser-control.plist`. The service starts the MCP process only; Dedicated Chrome is started lazily by the first browser operation.

## Windows service

Build first and then register the per-user logon task:

```powershell
npm install
npm run build
powershell -NoProfile -ExecutionPolicy Bypass -File .\windows\install-service.ps1
```

The task runs `windows/run-browser-control.ps1`, listens on local
`127.0.0.1:8767` by default (leaving the existing Windows MCP on `8766`), uses
`%USERPROFILE%\browser-control` for runtime state, and starts Dedicated Chrome
lazily in the interactive user session.

