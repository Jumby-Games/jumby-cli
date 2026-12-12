import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runInit } from "../src/commands/init.js";
import { runPublish } from "../src/commands/publish.js";
import type { FetchLike } from "../src/lib/api-client.js";

const tempDirs: string[] = [];
const origEnv = { ...process.env };

async function makeValidProject(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "jumby-cli-pub-"));
  tempDirs.push(dir);
  await runInit({
    cwd: dir,
    name: "Publishable Game",
    yes: true,
    skipInstall: true,
  });
  await mkdir(path.join(dir, "dist/assets"), { recursive: true });
  await writeFile(
    path.join(dir, "dist/index.html"),
    '<!doctype html><html><body><div id="app"></div><script type="module" src="./assets/main.js"></script></body></html>'
  );
  await writeFile(
    path.join(dir, "dist/assets/main.js"),
    "console.log('ready');"
  );
  return dir;
}

beforeEach(async () => {
  const cfgDir = await mkdtemp(path.join(os.tmpdir(), "jumby-cli-cfg-"));
  tempDirs.push(cfgDir);
  process.env.JUMBY_CONFIG_DIR = cfgDir;
  delete process.env.JUMBY_TOKEN;
  delete process.env.JUMBY_API_KEY;
});

afterEach(async () => {
  process.env = { ...origEnv };
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("jumby publish", () => {
  it("runs local validation and packages deterministic ZIP in --dry-run without auth or network", async () => {
    const dir = await makeValidProject();
    const res1 = await runPublish({
      cwd: dir,
      skipBuild: true,
      dryRun: true,
    });
    const res2 = await runPublish({
      cwd: dir,
      skipBuild: true,
      dryRun: true,
    });

    expect(res1.dryRun).toBe(true);
    expect(res1.fileCount).toBe(2);
    expect(res1.compressedBytes).toBeGreaterThan(0);
    expect(res1.checksumSha256).toBe(res2.checksumSha256);
  });

  it("uploads directly via signed R2 URL, finalizes build, and polls to published state", async () => {
    const dir = await makeValidProject();
    process.env.JUMBY_TOKEN = "pub-token-abc";

    const trace: string[] = [];
    let pollCalls = 0;

    const mockFetch: FetchLike = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      trace.push(`${method} ${url}`);

      if (url === "https://api.test.jumby.gg/v1/games/publishable-game/builds") {
        expect(
          (init?.headers as Record<string, string>)?.Authorization
        ).toBe("Bearer pub-token-abc");
        return jsonResponse({
          buildId: "bld_123",
          gameId: "gam_456",
          version: "1.0.0",
          status: "uploading",
          uploadUrl: "https://r2.signed.example/jumby-game-uploads/bld_123.zip?sig=xyz",
          uploadMethod: "PUT",
          uploadHeaders: { "x-amz-meta-build": "bld_123" },
        });
      }

      if (url.startsWith("https://r2.signed.example/")) {
        const headers = init?.headers as Record<string, string>;
        // Must NOT send Jumby Bearer token to presigned R2 URL
        expect(headers?.Authorization).toBeUndefined();
        expect(headers?.["Content-Type"]).toBe("application/zip");
        expect(headers?.["x-amz-meta-build"]).toBe("bld_123");
        return new Response(null, { status: 200 });
      }

      if (
        url ===
        "https://api.test.jumby.gg/v1/games/publishable-game/builds/bld_123/complete"
      ) {
        return jsonResponse({
          buildId: "bld_123",
          gameId: "gam_456",
          version: "1.0.0",
          status: "validating",
        });
      }

      if (
        url ===
        "https://api.test.jumby.gg/v1/games/publishable-game/builds/bld_123"
      ) {
        pollCalls += 1;
        return jsonResponse({
          buildId: "bld_123",
          gameId: "gam_456",
          version: "1.0.0",
          status: "published",
          releaseId: "rel_789",
          playUrl: "https://jumby.gg/games/publishable-game",
        });
      }

      return jsonResponse({ error: "Unexpected URL" }, 404);
    };

    const res = await runPublish({
      cwd: dir,
      apiUrl: "https://api.test.jumby.gg",
      skipBuild: true,
      fetchFn: mockFetch,
      sleepFn: async () => undefined,
      pollIntervalMs: 1,
    });

    expect(res.dryRun).toBe(false);
    expect(res.buildId).toBe("bld_123");
    expect(res.status).toBe("published");
    expect(res.releaseId).toBe("rel_789");
    expect(res.playUrl).toBe("https://jumby.gg/games/publishable-game");
    expect(pollCalls).toBe(1);
    expect(trace).toEqual([
      "POST https://api.test.jumby.gg/v1/games/publishable-game/builds",
      "PUT https://r2.signed.example/jumby-game-uploads/bld_123.zip?sig=xyz",
      "POST https://api.test.jumby.gg/v1/games/publishable-game/builds/bld_123/complete",
      "GET https://api.test.jumby.gg/v1/games/publishable-game/builds/bld_123",
    ]);
  });

  it("aborts publish if local validation fails", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "jumby-cli-pub-fail-"));
    tempDirs.push(dir);
    await runInit({
      cwd: dir,
      name: "Unbuilt Game",
      yes: true,
      skipInstall: true,
    });
    process.env.JUMBY_TOKEN = "pub-token-abc";

    await expect(
      runPublish({ cwd: dir, skipBuild: true })
    ).rejects.toThrow("Publish aborted: validation failed");
  });

  it("requires authentication when not in --dry-run mode", async () => {
    const dir = await makeValidProject();
    await expect(
      runPublish({ cwd: dir, skipBuild: true })
    ).rejects.toThrow("Authentication required to publish");
  });
});
