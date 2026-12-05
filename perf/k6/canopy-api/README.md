# k6 Performance Tests for canopy-api

Sustained load testing using [k6](https://k6.io) with constant-arrival-rate
execution. These tests complement the burst-oriented smoke tests in
`taskfiles/scrapi.yml`.

**Auth model:** Tests use **grant-based auth** (Plan 0010): the grant-pool
script mints grants via `POST /api/grants/bootstrap` (per log), registers each
with `POST /register/grants` (Forestrie-Grant), then resolves receipts to
completed grants. k6 sends `Authorization: Forestrie-Grant <base64>` on
`POST /register/entries` and signs COSE with the grant signer (kid).

## Rate limits and headers

- **Rate limits:** Grant-signer rate limiting is implemented in the API but
  **not** applied in the request path yet; perf tests are not throttled by it.
- **Headers:** k6 sets `Authorization: Forestrie-Grant <grantBase64>` on every
  POST /entries request (no Bearer or X-Grant-Location).

## Prerequisites

Install k6:

```bash
# macOS
brew install k6

# Linux (Debian/Ubuntu)
sudo gpg -k
sudo gpg --no-default-keyring --keyring /usr/share/keyrings/k6-archive-keyring.gpg \
  --keyserver hkp://keyserver.ubuntu.com:80 --recv-keys C5AD17C747E3415A3642D57D77C6C491D6AC1D69
echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" \
  | sudo tee /etc/apt/sources.list.d/k6.list
sudo apt-get update && sudo apt-get install k6

# Or via npm (slower but works everywhere)
npm install -g k6
```

Verify installation:

```bash
task perf:check
```

## Quick Start

1. Generate the grant pool (one-time per set of log IDs):

```bash
export CANOPY_BASE_URL="https://canopy-api.example.workers.dev"
export SCRAPI_API_KEY="your-api-token"
export CANOPY_PERF_LOG_IDS="uuid-1,uuid-2"
pnpm --filter @canopy/perf run generate-grant-pool
```

2. Run a quick smoke test (5 req/s for 30s):

```bash
export CANOPY_BASE_URL="https://canopy-api.example.workers.dev"
export SCRAPI_API_KEY="your-api-token"
export CANOPY_PERF_LOG_IDS="uuid-1"  # or reuse same as above
task perf:write:smoke
```

Run sustained load at a specific rate:

```bash
# 10 req/s for 3 minutes
task perf:write:10

# 100 req/s for 3 minutes
task perf:write:100

# Custom rate via environment
CANOPY_PERF_RATE=50 task perf:write:rate
```

## Environment Variables

**Core (shared with e2e / grant tooling):** `CANOPY_BASE_URL`, `SCRAPI_API_KEY`.

**k6 tuning** uses a `CANOPY_PERF_` prefix (not `K6_`) so k6’s built-in env handling does not override scenario config.

| Variable                | Required | Default | Description                                                     |
| ----------------------- | -------- | ------- | --------------------------------------------------------------- |
| CANOPY_BASE_URL         | Yes      | -       | Base URL of canopy-api                                          |
| SCRAPI_API_KEY          | Yes      | -       | Bearer token (bootstrap, poll, receipt GET, x402 handshake)     |
| CANOPY_PERF_LOG_IDS     | Yes      | -       | Comma-separated log IDs (for k6 + grant-pool script)            |
| CANOPY_PERF_LOG_ID      | No       | -       | Single log ID (taskfile convenience; use LOG_IDS for multi-log) |
| CANOPY_PERF_RATE        | No       | 10      | Requests per second                                             |
| CANOPY_PERF_DURATION    | No       | 3m      | Sustained phase duration                                        |
| CANOPY_PERF_WARMUP      | No       | 30s     | Warmup ramp duration                                            |
| CANOPY_PERF_MSG_BYTES   | No       | 64      | Payload size in bytes                                           |
| CANOPY_PERF_SAMPLE_RATE | No       | 0.01    | Fraction of requests to sample for e2e                          |

### Shard-balanced log IDs (CI and local)

GitHub **Performance Tests** do **not** store log UUIDs in variables. Each run generates **djb2**-balanced UUIDs (shard count **4**, matching ingress) via:

```bash
node perf/scripts/generate-shard-balanced-ids.js --logs-per-shard 1 --format csv
# or (use -s so pnpm does not print to stdout):
pnpm --filter @canopy/perf -s run generate-shard-balanced-ids -- --logs-per-shard 2 --format csv
```

Pipe that line into **`CANOPY_PERF_LOG_IDS`** before **`generate-grant-pool`**. Run the script with **no arguments** for a human-readable dump (all presets) plus optional **`CANOPY_PERF_*LPS_*`-style** lines for debugging only.

## Task Targets

From the repository root:

```bash
# Check k6 installation
task perf:check

# Quick smoke test (5 req/s, 30s)
task perf:write:smoke

# Specific rates (3m duration each)
task perf:write:10    # 10 req/s
task perf:write:100   # 100 req/s
task perf:write:150   # 150 req/s
task perf:write:300   # 300 req/s

# Custom rate
CANOPY_PERF_RATE=75 task perf:write:rate

# Local development (wrangler dev on port 8789)
task perf:write:local:smoke
```

## Running Directly with k6

For more control, run k6 directly:

```bash
# From repository root
CANOPY_BASE_URL="https://canopy-api.example.workers.dev" \
SCRAPI_API_KEY="your-token" \
CANOPY_PERF_LOG_ID="your-log-id" \
CANOPY_PERF_RATE=100 \
CANOPY_PERF_DURATION=5m \
pnpm perf:k6:bundle-canopy-api
k6 run perf/k6/canopy-api/dist/write-constant-arrival.bundle.js
```

k6 options can be overridden via CLI:

```bash
k6 run --duration 10m --vus 50 perf/k6/canopy-api/dist/write-constant-arrival.bundle.js
```

k6 cannot resolve `@forestrie/encoding` itself, so run the bundle, not the
scenario source.

## Test Structure

```
perf/k6/canopy-api/
├── lib/
│   ├── cose.js          # COSE Sign1 statements via @forestrie/encoding
│   ├── cose.test.ts     # The bundled encoder, run without TextEncoder
│   ├── http.js          # HTTP helpers, metrics
│   └── text-encoder.js  # UTF-8 and a TextEncoder for k6
├── scenarios/
│   └── write-constant-arrival.js  # Main scenario
└── README.md
```

### Scenarios

**write-constant-arrival.js**: Sustained write load test

- Warmup phase: Ramps from 0 to target rate
- Sustained phase: Constant arrival rate
- Measures POST latency (custom metric) and HTTP metrics
- 1% sampling for end-to-end latency (when enabled)

### Thresholds

Default pass/fail thresholds:

- POST p99 latency < 5000ms
- Error rate < 1%
- HTTP duration p95 < 3000ms, p99 < 5000ms
- HTTP failure rate < 1%

## Output

Tests produce:

1. **Console summary**: Key metrics and threshold pass/fail
2. **summary.json**: JSON file with detailed metrics (written to CWD)

Example console output:

```
=== k6 write-constant-arrival Summary ===

Target: https://canopy-api.example.workers.dev/register/entries
Rate: 100 req/s, Duration: 30s warmup + 3m

Total requests: 18150
Achieved rate: 99.72 req/s

POST latency:
  avg: 142ms
  p95: 285ms
  p99: 412ms
  max: 1523ms

Errors: 0

Thresholds:
  ✓ post_latency: p(99)<5000
  ✓ http_req_duration: p(95)<3000
  ✓ http_req_duration: p(99)<5000
  ✓ http_req_failed: rate<0.01

Overall: PASSED
```

## CBOR/COSE Implementation Notes

k6 runs on its own JavaScript runtime, without Node.js APIs or
`TextEncoder`. The statements come from `@forestrie/encoding`'s
`encodeCoseSign1Statement`, the encoder canopy-api's tests use, which
esbuild bundles into the scenario (`pnpm perf:k6:bundle-canopy-api`, target
es2020 for BigInt). `lib/text-encoder.js` installs a `TextEncoder` first.
The statement carries the grant signer as kid in the protected header; the
signature is a zeroed 64-byte placeholder, which admission's signature
check refuses (400, "Statement COSE signature verification failed"). The
scenario needs signed statements before it registers any. `lib/cose.test.ts` runs the bundled encoder in a context without
`TextEncoder` and checks its bytes against the package.
