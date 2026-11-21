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

On macOS, after 60 minutes without a browser-control operation or browser page
open/navigation/close event, the runtime closes excess tabs and keeps the first
existing nonblank page, or the first existing blank page if all are blank. It
does not reload the retained page, start or stop Chrome, or create a page when the
context has none. The retained page keeps its ID and aliases. Closed pages may
lose unsaved state; this is a browser-wide timer, not a measure of per-tab
mouse/keyboard activity.

Other platforms retain the 30-minute policy: only a context with no pages or
with exclusively empty `about:blank` pages can close, preserving the profile.
The next browser operation starts Chrome again on those platforms.

Set `BROWSER_CONTROL_IDLE_TIMEOUT_MS` in the service environment to change the delay
(default `3600000` on macOS and `1800000` elsewhere); set it to `0` to disable idle maintenance. Negative, invalid, or values exceeding the Node timer limit
(`2147483647` milliseconds) also disable it. Restart the controller to apply configuration/code changes only
at a safe task boundary, since a service restart closes existing pages.

For isolated real-Chrome acceptance (temporary profile, no production pages):

```bash
npm run test:idle-browser
BROWSER_CONTROL_TEST_HEADLESS=0 npm run test:idle-pruning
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

