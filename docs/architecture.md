# Architecture — P1

## Boundary

```text
Agent
  -> browser-control MCP
  -> BrowserRuntime / PageRegistry / bounded diagnostics
  -> Playwright native API
  -> Google Chrome persistent context
```

browser-control owns runtime policy only. Playwright owns navigation, locators, mouse/keyboard input, dialogs, screenshots, network events, and page-context evaluation.

The Node MCP process is the only controller process. There is no internal daemon and no CLI/browser-agent fallback.

## Dedicated Chrome

The runtime lazily creates exactly one Playwright persistent context using Google Chrome (`channel: chrome`) and `~/browser-control/chrome-profile`. The context remains in memory and is reused across actions and MCP sessions. Reset, process shutdown, or conservative idle recycling may close it.

An owner lock under `~/browser-control/runtime` prevents two browser-control processes from owning the same profile. Chrome itself also rejects concurrent use of one user-data directory.

No CDP endpoint is part of P1. The runtime does not connect or reconnect per action.

## Idle lifecycle

`BROWSER_CONTROL_IDLE_TIMEOUT_MS` defaults to 60 minutes on macOS and 30 minutes elsewhere; zero, negative, invalid, or values above
`2147483647` disable recycling. Browser operations count as active from entry through
completion, including lazy launch and page creation, not only `browser_batch`.
Status/health probes neither launch Chrome nor extend the idle deadline. Page
open, navigation and close events extend the deadline.

On macOS, the single runtime timer trims excess tabs without closing or restarting
the context. It keeps the existing first nonblank page, falling back to the first
existing blank page. Zero or one pages require no action. The retained page is
never reloaded. The runtime serializes tab closes with browser operations and checks
for new activity between closures. This does not detect per-tab manual use or
preserve unsaved state in a closed tab.

On other platforms, only a context with no pages or exclusively empty `about:blank` pages
can close. Other URLs are preserved without site-specific heuristics. Blank pages
with DOM content are also preserved; a bounded check failure keeps Chrome open and
retries after the configured delay. Eligibility is checked again after asynchronous
inspection so a new request or navigation prevents stale decisions.

A request arriving during graceful close waits before accessing the context. The
controller remains alive, profile ownership is released before lazy relaunch, and
persistent profile data is never removed. No automatic hard reset or process kill
is used. Blank-page ids/aliases do not survive recycling. Persistent site data can
survive relaunch; unsaved page state is not promised to survive a context close.

## Stable pages

Each Playwright Page receives a process-stable id such as `p_0001`. Aliases such as `app`, `reference`, or `admin` map to ids. Tab order is never an identity. Closing a page removes aliases that point to it.

## MCP surface

P1 exposes exactly nine tools:

1. `browser_status`
2. `browser_reset`
3. `page_list`
4. `page_create`
5. `page_close`
6. `page_alias`
7. `browser_batch`
8. `clipboard_read`
9. `clipboard_write`

There are no single-action click/fill/evaluate tools and no start/stop/page-use tools.

## Batch DSL

`browser_batch` accepts 1–100 actions and executes them in the same long-running process/context. P1 actions are:

- `goto`
- `click`
- `dblclick`
- `fill`
- `press`
- `hover`
- `drag`
- `wait_for`
- `text`
- `attr`
- `count`
- `evaluate`
- `screenshot`
- `visual_inspect` (`components` / `layout`)
- `dialog`
- `wait_response`
- `network_log` (`clear` / `read`)
- `download` (trigger + save artifact)
- `websocket_log` (`start` / `read` / `stop`)
- `clipboard`

There is no unconditional sleep action. `dialog` and `wait_response` take a bounded trigger action so the waiter is installed before the triggering operation.

Targets are a thin mapping to Playwright native locators: selector strings plus `getByRole`, `getByText`, `getByLabel`, and `getByTestId`. browser-control does not maintain element refs or a snapshot engine.

Each batch has a total timeout and each step has an effective timeout capped by the remaining batch budget. `stop_on_error` defaults to true. Results contain per-step duration/value/error and `failed_step` when applicable.

`evaluate` executes only in the page JavaScript context. It never runs JavaScript in the Node controller process.

### Visual inspection

`visual_inspect` reads the current rendered DOM in the existing page. Use it for component geometry, computed styles, typography and layout analysis instead of writing a custom `evaluate` expression. It is a `browser_batch` action, not a separate MCP tool; it does not create a screenshot, navigate, or open another browser.

Example action: `{"op":"visual_inspect","mode":"components","selector":".card","max_matches":3}`.

| Parameter | Default | Meaning |
| --- | --- | --- |
| `selector` | required | CSS selector in the main document, 1–500 characters; no `frame` or locator object parameter |
| `mode` | `components` | `components` inspects matching elements; `layout` inspects the first matching element and its descendants |
| `max_matches` | `6` | Component results, 1–20 |
| `max_depth` | `3` | Layout traversal depth, 0–8 (root is depth 0) |
| `max_nodes` | `80` | Layout node limit, 1–300 |
| `include_text` | `false` | Include bounded text excerpts; opt in only when needed |
| `include_platform_fonts` | `false` | Component mode only: inspect actual rendered fonts using a temporary CDP session on the existing context |
| `timeout_ms` | batch/action default | Optional positive integer up to 60,000, capped by the remaining batch budget |

The schema also accepts an optional `name` (1–80 ASCII letters, digits, dots, underscores or hyphens), but the current implementation does not use it or save a named artifact.

- `components` returns `kind`, `url`, `selector`, total `matches`, `viewport` (width, height, DPR) and bounded `elements` containing tag, ID, classes, role, viewport-relative bounds in CSS pixels, computed styles, pseudo-element styles and child summaries. Optional platform font results include family, custom-font flag and glyph count; font-inspection failures may produce `warnings`. Zero matches returns an empty element list.
- `layout` returns `kind`, `url`, `selector`, `root`, `nodes` and `truncated`. The tree contains geometry, layout styles, optional text and scroll offsets; traversal is breadth-first, bounded by depth and node count, and skips hidden descendants. No matching root returns `root: null` and `nodes: 0`.

HTTP(S) result URLs omit query strings and fragments; non-HTTP URLs are redacted, and component computed styles omit resource URL values. Prefer a narrow selector, inspect only the needed region, and use `screenshot` separately when pixel-level evidence is required.

## Reset semantics

- `soft`: reconcile PageRegistry with current context pages and clear bounded transient diagnostics. No navigation or browser restart.
- `page`: reload one target page while preserving its page id and aliases.
- `context`: gracefully close and relaunch the persistent context with the same profile. Page ids are rebuilt.
- `hard`: bound the graceful close attempt, force-stop any remaining Chrome processes using the browser-control profile, remove stale runtime ownership plus Chrome `Singleton*` profile locks, and relaunch with the same profile.

Concurrent `browser_batch` calls may run on different pages, but a second batch targeting the same stable page id is rejected while the first is active. This prevents multi-client action interleaving without introducing a scheduler or queue.

The profile is never deleted by reset, so persistent login state remains a profile concern.

## Diagnostics

For each page, browser-control keeps only the latest 40 console events and up to 120 network requests, with message/URL fields truncated. Batch failures always include operation, target summary, current URL, page id/aliases, active element/selection, and latest dialog metadata. Console/network excerpts are returned only when requested. Error screenshots are opt-in and always written below `~/browser-control/artifacts`; only the newest 50 artifacts are retained.

To discover unknown request URLs, use `network_log` with `action: "clear"` (optionally `resource_type: "api"` to capture only XHR/Fetch), perform the interaction, then `network_log` with `action: "read"`. The per-page network log aggregates request/response/failure into at most 120 entries; read supports `resource_type`, `url_contains`, and `method` filters, and reports `dropped` entries. Requests already in flight when clearing the log may not be recorded. For a known URL, `wait_response` retrieves a response body and can optionally include request Content-Type and a bounded text payload using `request_body: "text"`; it never returns authentication headers.

`download` arms the Playwright download waiter before its `trigger`, then saves with a generated safe name to the bounded artifacts directory. Locator-based actions accept an optional CSS `frame` selector for a single iframe (including triggers). `websocket_log` is explicitly started per page, retains at most 60 events, and by default stores only frame direction and size; `include_payload: true` captures capped text frame content only. These are `browser_batch` actions, not new MCP tools. Browser profile, pages and contexts remain shared and persistent.

## Clipboard

System clipboard uses the native platform clipboard (`pbcopy` / `pbpaste` on macOS and PowerShell clipboard APIs on Windows). Browser clipboard uses `navigator.clipboard` in the selected page. Real platform shortcuts are sent by Playwright keyboard input (`Meta` on macOS, `Control` on Windows); reading/writing the system clipboard is a distinct operation.

