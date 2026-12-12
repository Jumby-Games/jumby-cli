import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runLogin } from "../src/commands/login.js";
import { runLogout } from "../src/commands/logout.js";
import { runWhoami } from "../src/commands/whoami.js";
import type { FetchLike } from "../src/lib/api-client.js";
import { loadStoredCredentials } from "../src/lib/auth.js";

let configDir: string;
const origEnv = { ...process.env };

beforeEach(async () => {
  configDir = await mkdtemp(path.join(os.tmpdir(), "jumby-cli-auth-"));
  process.env.JUMBY_CONFIG_DIR = configDir;
  delete process.env.JUMBY_TOKEN;
  delete process.env.JUMBY_API_KEY;
  delete process.env.JUMBY_API_URL;
});

afterEach(async () => {
  process.env = { ...origEnv };
  await rm(configDir, { recursive: true, force: true });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("auth commands (login, whoami, logout)", () => {
  it("logs in with --token, verifies via /v1/auth/me, checks whoami, and logs out", async () => {
    const calls: string[] = [];
    const mockFetch: FetchLike = async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/v1/auth/me")) {
        expect(
          (init?.headers as Record<string, string>)?.Authorization
        ).toBe("Bearer test-token-123");
        return jsonResponse({
          id: "usr_1",
          email: "creator@jumby.gg",
          handle: "creator",
        });
      }
      if (url.endsWith("/v1/auth/cli/logout")) {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ error: "Not found" }, 404);
    };

    const loginRes = await runLogin({
      token: "test-token-123",
      apiUrl: "https://api.test.jumby.gg",
      fetchFn: mockFetch,
    });
    expect(loginRes.authenticated).toBe(true);
    expect(loginRes.user?.email).toBe("creator@jumby.gg");

    const stored = await loadStoredCredentials();
    expect(stored?.token).toBe("test-token-123");
    expect(stored?.apiUrl).toBe("https://api.test.jumby.gg");

    const whoamiRes = await runWhoami({ fetchFn: mockFetch });
    expect(whoamiRes.source).toBe("file");
    expect(whoamiRes.user?.id).toBe("usr_1");

    const logoutRes = await runLogout({ fetchFn: mockFetch });
    expect(logoutRes.hadStoredCredentials).toBe(true);
    expect(await loadStoredCredentials()).toBeNull();
    expect(calls).toContain("POST https://api.test.jumby.gg/v1/auth/cli/logout");
  });

  it("supports interactive device-code login flow", async () => {
    let pollCount = 0;
    const mockFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith("/v1/auth/cli/device")) {
        return jsonResponse({
          deviceCode: "dev_abc",
          userCode: "JMBY-1234",
          verificationUrl: "https://studio.jumby.gg/cli-auth",
          expiresIn: 60,
          interval: 1,
        });
      }
      if (url.endsWith("/v1/auth/cli/token")) {
        pollCount += 1;
        if (pollCount === 1) {
          return jsonResponse({ status: "pending" });
        }
        return jsonResponse({
          status: "approved",
          token: "device-token-xyz",
          user: { id: "usr_dev", email: "dev@jumby.gg" },
        });
      }
      return jsonResponse({ error: "Not found" }, 404);
    };

    const res = await runLogin({
      apiUrl: "https://api.test.jumby.gg",
      fetchFn: mockFetch,
      sleepFn: async () => undefined,
    });
    expect(res.authenticated).toBe(true);
    expect(res.user?.id).toBe("usr_dev");
    expect(pollCount).toBe(2);
  });

  it("uses JUMBY_TOKEN from environment in whoami and rejects when unauthenticated", async () => {
    await expect(runWhoami({ offline: true })).rejects.toThrow("Not logged in");

    process.env.JUMBY_TOKEN = "env-secret-token";
    const whoamiRes = await runWhoami({ offline: true });
    expect(whoamiRes.source).toBe("env");
    expect(whoamiRes.authenticated).toBe(true);
  });
});
