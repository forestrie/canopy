import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startModeCWebhookTunnel } from "../src/mode-c-webhook-tunnel.js";

const URL_LINE =
  "INF |  https://abc-def-ghi.trycloudflare.com                         |";
const LIMIT_LINE =
  'ERR failed to request quick Tunnel: 429 Too Many Requests error="rate limited"';

let dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
  vi.restoreAllMocks();
});

/**
 * A stand-in cloudflared that counts its runs in `runs` beside it. Runs up
 * to `failRuns` print the rate-limit line and exit 1; later runs print the
 * quick-tunnel URL and stay up, as cloudflared does. `silent` prints nothing
 * and stays up.
 */
function fakeCloudflared(opts: { failRuns: number; silent?: boolean }): {
  path: string;
  runs: () => number;
} {
  const dir = mkdtempSync(join(tmpdir(), "fake-cloudflared-"));
  dirs.push(dir);
  const runs = join(dir, "runs");
  writeFileSync(runs, "0");
  const path = join(dir, "cloudflared");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      `n=$(( $(cat "${runs}") + 1 )); echo "$n" > "${runs}"`,
      opts.silent ? "exec sleep 30" : "",
      `if [ "$n" -le ${opts.failRuns} ]; then`,
      `  echo 'INF Requesting new quick Tunnel on trycloudflare.com...' >&2`,
      `  echo '${LIMIT_LINE}' >&2`,
      "  exit 1",
      "fi",
      `echo '${URL_LINE}' >&2`,
      "exec sleep 30",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return { path, runs: () => Number(readFileSync(runs, "utf8").trim()) };
}

describe("startModeCWebhookTunnel", () => {
  it.each([
    {
      name: "first run publishes a URL",
      failRuns: 0,
      retryDelaysMs: [0, 0],
      runs: 1,
    },
    {
      name: "retries after cloudflared exits without a URL",
      failRuns: 2,
      retryDelaysMs: [0, 0],
      runs: 3,
    },
  ])("$name", async ({ failRuns, retryDelaysMs, runs }) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fake = fakeCloudflared({ failRuns });

    const tunnel = await startModeCWebhookTunnel({
      localPort: 9,
      cloudflaredPath: fake.path,
      retryDelaysMs,
    });
    await tunnel.close();

    expect(tunnel.publicBaseUrl).toBe("https://abc-def-ghi.trycloudflare.com");
    expect(fake.runs()).toBe(runs);
  });

  it.each([
    { name: "no retries configured", retryDelaysMs: [], runs: 1 },
    { name: "every retry also exits", retryDelaysMs: [0, 0], runs: 3 },
  ])(
    "reports cloudflared's output when it exits without a URL: $name",
    async ({ retryDelaysMs, runs }) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const fake = fakeCloudflared({ failRuns: 99 });

      const started = startModeCWebhookTunnel({
        localPort: 9,
        cloudflaredPath: fake.path,
        retryDelaysMs,
      });

      await expect(started).rejects.toThrow(
        `cloudflared exited before publishing URL (code 1), attempt ${runs} of ${runs}`,
      );
      await expect(started).rejects.toThrow(LIMIT_LINE);
      expect(fake.runs()).toBe(runs);
    },
  );

  it("warns with cloudflared's output before each retry", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fake = fakeCloudflared({ failRuns: 1 });

    const tunnel = await startModeCWebhookTunnel({
      localPort: 9,
      cloudflaredPath: fake.path,
      retryDelaysMs: [0],
    });
    await tunnel.close();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain(LIMIT_LINE);
  });

  it("does not retry a timeout, which would spend the test's budget", async () => {
    const fake = fakeCloudflared({ failRuns: 0, silent: true });

    const started = startModeCWebhookTunnel({
      localPort: 9,
      cloudflaredPath: fake.path,
      timeoutMs: 300,
      retryDelaysMs: [0, 0],
    });

    await expect(started).rejects.toThrow(
      "cloudflared tunnel did not publish a URL within 300ms",
    );
    expect(fake.runs()).toBe(1);
  });

  it("does not retry when cloudflared cannot be started", async () => {
    const started = startModeCWebhookTunnel({
      localPort: 9,
      cloudflaredPath: "/nonexistent/cloudflared",
      retryDelaysMs: [0, 0],
    });

    await expect(started).rejects.toThrow(
      "failed to spawn /nonexistent/cloudflared",
    );
  });
});
