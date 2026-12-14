# Gateway trace export

Outer exports traces only when an OTLP endpoint is set.
Trace attributes can contain private application data. Choose a trusted collector.

## Desktop settings

Open **Settings → Developer** in the sidebar. Turn on **Developer mode** and
**Export traces**. Enter the full collector URL, including the traces path
(for example, `http://127.0.0.1:4318/v1/traces`). Use HTTPS for remote
collectors. Select HTTP / Protobuf (the desktop default) or HTTP / JSON.

**Trace scope** defaults to **Agent traces only**, including for saved settings
from earlier releases. Each harness turn starts an independent `invoke_agent`
trace with Task and Attempt IDs. Completed model calls and tool executions
appear directly under the turn with their recorded timings. Model receipts
provide model names and token usage when available. Outer omits prompts,
responses, tool arguments and tool results from these spans.

Choose **All Gateway traces** for HTTP, SQLite, placement and other diagnostics.
This increases export volume and can include sensitive application data.

In the installed desktop app, enter an optional bearer token without the
`Bearer` prefix. Outer encrypts it on this computer and clears it when you
change the URL unless you supply a replacement. Choose **Save and restart
Gateway** when running Tasks can be interrupted. To stop exporting, turn off
**Export traces** or **Developer mode** and apply the change.

In a workspace desktop build, choose **Save** and restart `bun run dev:desktop`.
For authentication in a workspace build, set the endpoint and headers in the
launch environment. The browser UI directs you to the desktop app.

## Launch environment

An endpoint or disable switch in the launch environment takes precedence over
desktop preferences. Restart the Gateway after changing these variables.

```sh
export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://127.0.0.1:4318/v1/traces
export OTEL_EXPORTER_OTLP_TRACES_PROTOCOL=http/protobuf
bun run dev:web
```

- `OUTER_TRACE_SCOPE=all` includes infrastructure spans. The default is
  `agents`. This setting alone does not enable export.
- `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` is the full HTTP or HTTPS URL.
  It takes precedence over `OTEL_EXPORTER_OTLP_ENDPOINT`, a base URL to
  which Outer appends `/v1/traces` unless that suffix is already present.
- `OTEL_EXPORTER_OTLP_TRACES_PROTOCOL` overrides `OTEL_EXPORTER_OTLP_PROTOCOL`.
  Outer supports `http/protobuf` and `http/json`. The environment default is JSON.
  An invalid URL or unsupported protocol disables export.
- For authentication, set `OTEL_EXPORTER_OTLP_TRACES_HEADERS` in the Gateway
  launch environment. Use comma-separated key=value pairs with percent-encoded
  values, such as `Authorization=Bearer%20example`. Trace headers override
  matching keys from `OTEL_EXPORTER_OTLP_HEADERS`. Use HTTPS for remote
  collectors and keep real values out of source control.
- `OTEL_SDK_DISABLED=true` or `OTEL_TRACES_EXPORTER=none` disables export.

For lower export volume, set `OTEL_TRACES_SAMPLER=parentbased_traceidratio`
and `OTEL_TRACES_SAMPLER_ARG=0.1`. This samples about 10% of root traces and
follows the sampling decision of a parent span. Sampling reduces coverage
and does not eliminate local instrumentation costs.

The SDK buffers up to 2,048 spans and exports batches of up to 512 by default.
Serialization runs on a later event-loop turn. Tasks never await delivery.
A full queue drops new spans. The Gateway gives the tracing layer one second
to flush on shutdown, so delivery is best effort.

Use `OTEL_BSP_MAX_QUEUE_SIZE`, `OTEL_BSP_MAX_EXPORT_BATCH_SIZE`,
`OTEL_BSP_SCHEDULE_DELAY` and `OTEL_BSP_EXPORT_TIMEOUT` to tune batching.
Set the HTTP timeout with `OTEL_EXPORTER_OTLP_TRACES_TIMEOUT` or its fallback
`OTEL_EXPORTER_OTLP_TIMEOUT`. Times are in milliseconds.
