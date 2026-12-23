# Trace Log

The trace log is an optional local timeline of one turn: spans for context building, the transport, the model's first output, tool calls, rendering, TTS and RDP steps. Each span carries the turn's `trace_id`, so a slow turn can be read end to end.

It is a separate file from `turns_*.jsonl`. The turn record format does not change, and a disabled trace creates no file at all.

::: warning
The log holds ids, durations, statuses and whitelisted scalar attributes only. It never holds message text, image bytes, tool arguments, file paths or secrets.
:::

## Configuration

`configs/observability.json` holds the knobs. `enabled` is `false` at the first release; turning it on needs no other change.

| Key | Default | Meaning |
|---|---|---|
| `trace.enabled` | `false` | Master switch. Off means no trace file and no trace work. |
| `trace.sample_rate` | `1.0` | Share of `ok` spans kept, from 0 to 1. Other statuses are always kept. |
| `trace.keep_days` | `7` | Days of `trace_YYYY-MM-DD.jsonl` files kept by the log's retention sweep (integer ≥ 1). |
| `trace.max_record_bytes` | `2048` | Hard cap of one line (integer ≥ 128). Above it the `attrs` are dropped and `truncated: true` is set. |
| `trace.flush_ms` | `500` | The TypeScript buffer flushes after this long, even below `flush_records` (integer ≥ 0). |
| `trace.flush_records` | `50` | The TypeScript buffer flushes at once when it holds this many lines (integer ≥ 1). |

## Location and rotation

`<app_data_dir>/logs/trace_YYYY-MM-DD.jsonl`, in the same directory as the turn records. One file per calendar day; older files past `keep_days` are removed on rotation.

Each span is one JSON object on one line, written in one call. A missing writer directory or a failed append is ignored: the turn goes on and the app log gets one `debug` line (`trace_append_failed`).

## Record fields

| Field | Type | Meaning |
|---|---|---|
| `ts` | number | Epoch ms UTC when the record was closed. |
| `trace_id` | string | 16 hex chars, one per turn, on every span of that turn. |
| `turn_id` | string | The turn id, the same value the frame and the turn record carry. |
| `op_id` | string | 16 hex chars, unique inside the `trace_id`. |
| `parent_op_id` | string \| null | The parent span's `op_id`, or `null`. |
| `name` | enum | Span name, from the list below. |
| `route` | enum | `llm` · `transport` · `ttl` · `mcp` · `rdp` · `render` · `local` |
| `t_start`, `t_end` | number | Epoch ms of the span's start and end. |
| `dur_ms` | number | `t_end - t_start`, one decimal place. |
| `status` | enum | `ok` · `error` · `cancelled` · `timeout` · `skipped` |
| `err_code` | string \| null | A fixed word such as `capture_failed` or `network_stall`, never exception text. |
| `attrs` | object | Whitelisted scalar attributes, listed below. |
| `truncated` | `true` | Present only when the `attrs` were dropped to fit `max_record_bytes`. |

Span names: `turn.arrive`, `context.build`, `capture.screen`, `transport.send_turn`, `transport.first_frame`, `llm.first_token`, `llm.done`, `tool_call`, `mcp.start`, `mcp.call`, `mcp.cancel`, `mcp.exit`, `ttl.wait`, `render.start`, `render.end`, `tts.first_audio`, `rdp.step`, `ws.reconnect`.

## Attribute whitelist

Any key outside this list is dropped by the serializer. Values are finite numbers, booleans or strings capped at 64 characters.

| Key | Value |
|---|---|
| `backend` | `ws` or `http` |
| `tools_n` | Number of tools offered. |
| `screenshot` | `attached`, or `omitted:<reason>` |
| `wait_ms` | Wait duration in ms. |
| `result_bytes` | Serialized response size in bytes, never the contents. |
| `chars` | Length of the output text, never the text. |
| `plugin` | Plugin name. |
| `tool` | Tool name. |
| `cmd` | Command name. |
| `rc` | Numeric result code. |
| `step` | RDP step name. |
| `delay_ms` | Reconnect backoff delay in ms. |

## Example lines

```json
{"ts":1766361000450,"trace_id":"9c1f0a7b32e4d518","turn_id":"7","op_id":"a4b0c9d18e2f3a61","parent_op_id":null,"name":"context.build","route":"local","t_start":1766361000100,"t_end":1766361000450,"dur_ms":350,"status":"ok","err_code":null,"attrs":{"backend":"ws"}}
```

A span whose closed endpoint is missing, or whose outcome is a failure, carries that word in `err_code`:

```json
{"ts":1766361004310,"trace_id":"9c1f0a7b32e4d518","turn_id":"7","op_id":"7d2c1e9a04b3f568","parent_op_id":null,"name":"llm.done","route":"llm","t_start":1766361000460,"t_end":1766361004310,"dur_ms":3850,"status":"timeout","err_code":"network_stall","attrs":{}}
```

## Emitters

| Where | Spans |
|---|---|
| `dispatcher.ts` | `turn.arrive`, and the ambient turn id later spans inherit. |
| `backend-caller.ts` | `context.build`, `transport.send_turn` (HTTP), `llm.done` with the terminal status. |
| `context-builder.ts` | `capture.screen` with `attrs.screenshot` |
| `websocket-call.ts` | `transport.send_turn` (WS), `transport.first_frame`, `llm.first_token` |
| `stream-attempt.ts` | `llm.first_token` on the HTTP stream (first delta/cue, or the `completed` event for a single-shot reply) |
| `websocket-client.ts` | `ws.reconnect` with `attrs.delay_ms` |
| `client-tool-run.ts`, `websocket/tool-calls.ts` | `tool_call` with `attrs.tool` |
| `render-turn.ts` | `render.start`, `render.end` |
| `tts-pipeline.ts` | `tts.first_audio` |
| `src-tauri/src/screenshot.rs` | `capture.screen` with `dur_ms` and `attrs.screenshot`, only while `trace.enabled` is true |
| `src-tauri/src/mcp_host/calls.rs` | `mcp.call` with `attrs.plugin`, `attrs.tool`, `attrs.wait_ms`, `attrs.result_bytes`, `status`, `err_code` (`server_exited` when the server ended); `mcp.cancel` with `attrs.plugin`, `attrs.tool` and the cancel latency |
| `src-tauri/src/mcp_host/lifecycle.rs` | `mcp.start` with `attrs.plugin` and `attrs.tools_n`; a failed start carries the phase word as `err_code`; `mcp.exit` with `attrs.plugin` and the exit-detection latency |

Timestamps come from the client clock in ms. A span with no explicit `trace_id` takes the ambient turn id, or `-` when no turn is open.

The Rust emitters write through `append_trace_record(s)` using the same field contract. `plugin_host_call` and `capture_screen` take an optional `traceId`; without it the span carries `trace_id: "-"`. `configureTrace` pushes `trace.enabled` to the shell through `set_trace_enabled`, so Rust spans create no file while the trace is off.

## RDP trace id

`rdpqa` accepts a global `--trace-id <id>` or `--trace-id=<id>`, or the `RDPQA_TRACE_ID` environment variable. Every `trace2()` record and every JSON reply of the command carries `trace_id`; without the flag it is `-`.

`wmcp_client.py` sends the same id as the `X-Trace-Id` header. The `rdpqa stats` output is unchanged.

## Reading the log

`scripts/trace_report.py <YYYY-MM-DD> [--trace-dir DIR] [--json]` prints p50, p95 and max per `name`, spans and spans per turn, open spans older than 300 s, and error counts per `err_code`.

`scripts/trace_join.py [--trace-dir DIR] [--rdpqa-trace FILE] [--date YYYY-MM-DD] [--json]` joins the trace and `rdpqa_trace.jsonl` by `trace_id` and prints p50 and p95 per `name` and `cmd`, plus each turn's chain in `t_start` order.

Both scripts use the standard library only, skip broken lines, and find the log directory from `--trace-dir`, `YUI_TRACE_DIR`, or the app's log directory.
