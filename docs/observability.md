# Backend observability

To send OpenTelemetry metrics and traces to a collector that accepts OTLP/HTTP JSON, set the endpoint on each service. Export is off by default. For example, with a local collector running, start the server with

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 pnpm start
```

The server reports as `habit-server`. The `storage` and standalone `serve` commands report as `habit-peer`. See the [NixOS configuration](../nix/README.md#opentelemetry). The server starts a fresh trace at the public boundary. Habit uses fixed route and operation labels and omits request bodies, credentials, raw URLs, peer IDs and exception messages.

The base endpoint receives `/v1/metrics` and `/v1/traces`. To export only one signal, set just `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` to its full URL. With a base endpoint, set `OTEL_TRACES_EXPORTER=none` for metrics only. Metrics export every 30 seconds by default. Set `OTEL_METRIC_EXPORT_INTERVAL` in milliseconds to change it. `OTEL_SDK_DISABLED=true` disables both signals.

## Reading load and spotting anomalies

Start with five-minute windows and compare against normal traffic for the same service and route.

| Question | What to check |
| --- | --- |
| Is traffic backing up? | Plot the rate of the count in `http.server.request.duration` alongside its p95 in seconds and `http.server.active_requests`. Break out `http.route` and `http.response.status_code`. Aborted requests have `error.type=aborted`. |
| Is the process saturated? | The rate of `process.cpu.time` in seconds per second gives cores used. Compare with resident bytes in `process.memory.usage` and `nodejs.eventloop.delay.p99` in seconds per export interval. |
| Are clients being turned away? | Watch `habit.signal.upgrades` by status. 429 indicates rate limiting and 503 indicates capacity pressure. Check `habit.operation.active` for signaling rooms. |
| Is peer work failing? | Use the count and p95 from `habit.operation.duration` by `operation` and `outcome`. Sync measures mailbox exchanges. Storage peers check the inbox every 1.5 seconds while online. A sustained jump in `habit.peer.connect.retries` can indicate signaling trouble. |

Configure alerts in your monitoring backend. As a starting point, investigate a doubling of p95 latency over baseline for ten minutes while active requests climb. On low-traffic instances, check the request count before interpreting percentiles. Signaling duration includes time waiting for another peer.

## WebSocket traffic

On `habit-server`, compare the rates of `habit.websocket.messages` and `habit.websocket.bytes` by `direction` (`inbound` or `outbound`) with p95 of `habit.websocket.message.size` in bytes. If traffic spikes while `habit.websocket.connections` stays flat, check whether each connection is sending more messages or larger ones.

Counts include complete inbound messages even when Habit rejects them, and outbound messages once the local write succeeds. Bytes include pairing handshakes, encrypted pairing frames and recovery transfers. They exclude framing, ping/pong and TLS. A successful room exchange only records relay activity. Device approval is private to the clients. A successful write doesn't confirm receipt by the peer.

Break down `habit.websocket.errors` by `error.type`. Habit records invalid messages as `protocol` (inbound), failed writes as `delivery` (outbound) and WebSocket library errors as `socket` (direction unknown). One connection failure can cause multiple errors.

## Pairing and recovery

The WebSocket and signaling operation metrics use the fixed `channel` values `pairing` and `recovery`. Storage peers routinely reopen recovery rooms after idle timeouts. Filter to `channel="pairing"` to investigate pairing.

- `habit.pairing.rooms` counts one `started` event per new room and one `matched` event when the second peer joins. A match can fall in a later reporting window than its start.
- `habit.pairing.wait` measures seconds from the first connection to a match. Unmatched attempts have no wait sample. Compare the p95 with the timeouts in `habit.operation.duration` for `operation="signaling"`.
- The `exchanged` outcome means the server forwarded at least one frame before the room closed. It cannot establish that the user approved access. Successful GET requests to `/llms.txt` and `/habit.mjs` show guide and CLI usage, including repeat downloads. Neither counts active agents.

## Mailbox delivery

The server observes the SQLite queue at export time. All measurements are service-wide. No account, room, device, code or journal content is included.

| Metric | How to read it |
| --- | --- |
| `habit.mailbox.queued` | Encrypted packets awaiting a signed receipt, including backlog present at process startup. One packet can contain several operations. |
| `habit.mailbox.queued.size` | Total encoded payload bytes in the queue, excluding SQLite overhead. |
| `habit.mailbox.oldest.age` | Age in seconds of the oldest pending packet, zero when empty. |
| `habit.mailbox.packets` | Committed packet counts by event. `queued` records insertion and `acknowledged` records a matching signed receipt. `expired` includes dependent packets dropped with an expired stream. `removed` covers revoked or expired memberships. `reset` counts packets discarded by a signed stream reset, including dependent packets. The sender can requeue missing changes. |
| `habit.mailbox.delivery.duration` | Seconds from enqueue to signed receipt, including time the recipient spent offline. Pending and discarded packets do not contribute. |

Check the oldest age alongside backlog and receipts. A phone can sleep for hours. Steady growth with no acknowledgements or repeated expiry is more concerning. Look at HTTP 507 for capacity or storage trouble and 403 for denied access. Track mailbox 428 directory requests and 409 conflicts separately. The client can retry these, though persistent conflicts deserve investigation. A quiet percentile panel can mean there were no new samples. Check telemetry availability before interpreting missing data.
