import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runInit } from "../src/commands/init.js";
import { runPlaytest, runPublish } from "../src/commands/publish.js";
import type { FetchLike } from "../src/lib/api-client.js";

const tempDirs: string[] = [];
const origEnv = { ...process.env };

const GAME_UUID = "11111111-1111-4111-8111-111111111111";
const BUILD_UUID = "22222222-2222-4222-8222-222222222222";

async function makeValidProject(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "jumby-cli-pub-"));
  tempDirs.push(dir);
  await runInit({
    cwd: dir,
    name: "Publishable Game",
    template: "minimal",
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
    await readFile(path.join(dir, "src/main.ts"), "utf8")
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
  vi.restoreAllMocks();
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

async function assignGameId(dir: string): Promise<void> {
  const cfgPath = path.join(dir, "jumby.config.json");
  const cfg = JSON.parse(await readFile(cfgPath, "utf8"));
  await writeFile(cfgPath, JSON.stringify({ ...cfg, gameId: GAME_UUID }));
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

  it("publishes via jumby-core artifact endpoints (createGame -> /artifacts -> R2 PUTs -> /builds -> PATCH validating -> published)", async () => {
    const dir = await makeValidProject();
    process.env.JUMBY_TOKEN = "pub-token-abc";

    const trace: string[] = [];

    const mockFetch: FetchLike = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      trace.push(`${method} ${url}`);

      if (url === "https://api.test.jumby.gg/v1/games" && method === "POST") {
        expect((init?.headers as Record<string, string>)?.Authorization).toBe(
          "Bearer pub-token-abc"
        );
        return jsonResponse(
          { id: GAME_UUID, name: "Publishable Game", slug: "publishable-game" },
          201
        );
      }

      if (
        url === `https://api.test.jumby.gg/v1/games/${GAME_UUID}/artifacts` &&
        method === "POST"
      ) {
        const body = JSON.parse(String(init?.body)) as { files: string[] };
        expect(body.files).toEqual(["assets/main.js", "index.html"]);
        return jsonResponse(
          {
            buildId: BUILD_UUID,
            uploads: [
              {
                path: "assets/main.js",
                url: `https://r2.signed.example/artifacts/${GAME_UUID}/${BUILD_UUID}/assets/main.js?sig=1`,
              },
              {
                path: "index.html",
                url: `https://r2.signed.example/artifacts/${GAME_UUID}/${BUILD_UUID}/index.html?sig=2`,
              },
            ],
            headers: { "If-None-Match": "*" },
          },
          201
        );
      }

      if (url.startsWith("https://r2.signed.example/artifacts/")) {
        const headers = init?.headers as Record<string, string>;
        expect(headers?.Authorization).toBeUndefined();
        expect(headers?.["If-None-Match"]).toBe("*");
        if (url.includes("index.html")) {
          expect(headers?.["Content-Type"]).toBe("text/html; charset=utf-8");
        } else {
          expect(headers?.["Content-Type"]).toBe(
            "text/javascript; charset=utf-8"
          );
        }
        return new Response(null, { status: 200 });
      }

      if (
        url === `https://api.test.jumby.gg/v1/games/${GAME_UUID}/builds` &&
        method === "POST"
      ) {
        expect(JSON.parse(String(init?.body))).toEqual({ buildId: BUILD_UUID });
        return jsonResponse(
          { id: BUILD_UUID, gameId: GAME_UUID, status: "uploaded" },
          201
        );
      }

      if (
        url === `https://api.test.jumby.gg/v1/builds/${BUILD_UUID}` &&
        method === "PATCH"
      ) {
        const body = JSON.parse(String(init?.body)) as { status: string };
        return jsonResponse({
          id: BUILD_UUID,
          gameId: GAME_UUID,
          status: body.status,
        });
      }

      return jsonResponse({ error: "Unexpected URL" }, 404);
    };

    const res = await runPublish({
      cwd: dir,
      apiUrl: "https://api.test.jumby.gg",
      fetchFn: mockFetch,
      yes: true,
      commandRunner: async (_command, cwd) => {
        const config = JSON.parse(await readFile(path.join(cwd, "jumby.config.json"), "utf8"));
        expect(config.gameId).toBe(GAME_UUID);
        trace.push("build");
        return { ok: true, exitCode: 0 };
      },
    });

    expect(res.dryRun).toBe(false);
    expect(res.uploadMode).toBe("artifacts");
    expect(res.gameId).toBe(GAME_UUID);
    expect(res.buildId).toBe(BUILD_UUID);
    expect(res.status).toBe("published");
    expect(res.playUrl).toBe(
      "https://jumby.games/games/publishable-game"
    );

    // gameId persisted to jumby.config.json
    const savedConfig = JSON.parse(
      await readFile(path.join(dir, "jumby.config.json"), "utf8")
    ) as { gameId?: string };
    expect(savedConfig.gameId).toBe(GAME_UUID);

    expect(trace).toEqual([
      "POST https://api.test.jumby.gg/v1/games",
      "build",
      `POST https://api.test.jumby.gg/v1/games/${GAME_UUID}/artifacts`,
      `PUT https://r2.signed.example/artifacts/${GAME_UUID}/${BUILD_UUID}/assets/main.js?sig=1`,
      `PUT https://r2.signed.example/artifacts/${GAME_UUID}/${BUILD_UUID}/index.html?sig=2`,
      `POST https://api.test.jumby.gg/v1/games/${GAME_UUID}/builds`,
      `PATCH https://api.test.jumby.gg/v1/builds/${BUILD_UUID}`,
      `PATCH https://api.test.jumby.gg/v1/builds/${BUILD_UUID}`,
    ]);
  });

  it("packages the assigned ID for a static game without running a build command", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "jumby-cli-static-pub-"));
    tempDirs.push(dir);
    await runInit({ cwd: dir, name: "Static Game", yes: true });
    const commandRunner = vi.fn();
    const fetchFn = vi.fn<FetchLike>();
    await runPublish({ cwd: dir, dryRun: true, strict: true, commandRunner, fetchFn });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(await readFile(path.join(dir, "game/jumby-game-id.js"), "utf8")).toContain('"static-game"');

    process.env.JUMBY_TOKEN = "pub-token-abc";
    fetchFn
      .mockResolvedValueOnce(jsonResponse({ id: GAME_UUID }, 201))
      .mockImplementationOnce(async (_url, init) => {
        const { files } = JSON.parse(String(init?.body)) as { files: string[] };
        expect(files).toEqual(["index.html", "jumby-game-id.js", "main.js"]);
        return jsonResponse({
          buildId: BUILD_UUID,
          uploads: files.map((file) => ({ path: file, url: `https://r2.signed.example/${file}` })),
        }, 201);
      })
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockImplementationOnce(async (_url, init) => {
        expect(String(init?.body)).toContain(JSON.stringify(GAME_UUID));
        return new Response(null, { status: 200 });
      })
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(jsonResponse({ id: BUILD_UUID, gameId: GAME_UUID, status: "validating" }));
    const published = await runPublish({
      cwd: dir, apiUrl: "https://api.test.jumby.gg", strict: true, draft: true, commandRunner, fetchFn,
    });
    expect(published.gameId).toBe(GAME_UUID);
    expect(published.status).toBe("validating");
    expect(published.playUrl).toBeUndefined();
    expect(commandRunner).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(6);
  });

  it.each(["signing", "upload"])("stops on a 503 during artifact %s without falling back to ZIP", async (stage) => {
    const dir = await makeValidProject();
    process.env.JUMBY_TOKEN = "pub-token-abc";
    await assignGameId(dir);
    const fetchFn = vi.fn<FetchLike>();
    if (stage === "upload") {
      fetchFn.mockResolvedValueOnce(jsonResponse({
        buildId: BUILD_UUID,
        uploads: [{ path: "index.html", url: "https://r2.signed.example/index.html" }],
      }, 201));
    }
    fetchFn.mockResolvedValueOnce(jsonResponse({ error: "Artifact uploads unavailable" }, 503));
    await expect(runPublish({ cwd: dir, skipBuild: true, draft: true, fetchFn }))
      .rejects.toThrow("Artifact uploads are temporarily unavailable (HTTP 503). Try again later.");
    expect(fetchFn.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      `/v1/games/${GAME_UUID}/artifacts`,
      ...(stage === "upload" ? ["/index.html"] : []),
    ]);
  });

  it("rejects --archive without making requests", async () => {
    const fetchFn = vi.fn<FetchLike>();
    await expect(runPublish({ archive: true, fetchFn })).rejects.toMatchObject({
      message: expect.stringContaining("--archive option is no longer supported"),
      hint: expect.stringContaining("Remove --archive"),
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("does not request uploads for over 250 files", async () => {
    const dir = await makeValidProject();
    process.env.JUMBY_TOKEN = "pub-token-abc";
    await assignGameId(dir);
    await Promise.all(Array.from({ length: 249 }, (_, i) => writeFile(
      path.join(dir, "dist/assets", `asset-${i}.txt`), "asset"
    )));
    const fetchFn = vi.fn<FetchLike>();
    await expect(runPublish({ cwd: dir, skipBuild: true, yes: true, fetchFn }))
      .rejects.toThrow("Publish aborted: validation failed");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([false, true])("requires --yes without a TTY on first release (gameId exists: %s)", async (hasGameId) => {
    const dir = await makeValidProject();
    process.env.JUMBY_TOKEN = "pub-token-abc";
    vi.spyOn(process, "stdin", "get").mockReturnValue(new PassThrough() as unknown as typeof process.stdin);
    if (hasGameId) await assignGameId(dir);
    const fetchFn = vi.fn<FetchLike>().mockResolvedValueOnce(jsonResponse({ id: GAME_UUID, publishedAt: null }));
    await expect(runPublish({ cwd: dir, skipBuild: true, fetchFn }))
      .rejects.toThrow("pass --yes in a non-interactive terminal");
    expect(fetchFn.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method]))
      .toEqual(hasGameId ? [[`/v1/games/${GAME_UUID}`, "GET"]] : []);
  });

  it.each(["", "n", "yes"])("honors the first publish prompt for answer %j", async (answer) => {
    const dir = await makeValidProject();
    process.env.JUMBY_TOKEN = "pub-token-abc";
    const stdin = Object.assign(new PassThrough(), { isTTY: true });
    vi.spyOn(process, "stdin", "get").mockReturnValue(stdin as unknown as typeof process.stdin);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const fetchFn = vi.fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse({ id: GAME_UUID }, 201))
      .mockResolvedValueOnce(jsonResponse({ error: "Artifact uploads unavailable" }, 503));
    const result = runPublish({ cwd: dir, skipBuild: true, fetchFn, json: true });
    stdin.end(`${answer}\n`);
    await expect(result).rejects.toThrow(answer === "yes" ? "Try again later" : "Publish cancelled");
    expect(stderr).toHaveBeenCalledWith('Publish "publishable-game" publicly? [y/N] ');
    expect(fetchFn).toHaveBeenCalledTimes(answer === "yes" ? 2 : 0);
  });

  it("syncs description, category, tags, and splash via PATCH /v1/games/:id when configured", async () => {
    const dir = await makeValidProject();
    process.env.JUMBY_TOKEN = "pub-token-abc";

    const cfgPath = path.join(dir, "jumby.config.json");
    const cfg = JSON.parse(await readFile(cfgPath, "utf8")) as Record<string, unknown>;
    cfg.gameId = GAME_UUID;
    cfg.description = "Neon arcade shooter";
    cfg.category = "arcade";
    cfg.tags = ["shooter", "neon"];
    cfg.splash = {
      mode: "platform",
      backgroundColor: "#112233",
      accentColor: "#44CC88",
      showCover: true,
    };
    await writeFile(cfgPath, JSON.stringify(cfg, null, 2));

    let patchedBody: unknown;
    const trace: string[] = [];

    const mockFetch: FetchLike = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      trace.push(`${method} ${url}`);

      if (
        url === `https://api.test.jumby.gg/v1/games/${GAME_UUID}` &&
        method === "PATCH"
      ) {
        patchedBody = JSON.parse(String(init?.body));
        return jsonResponse({
          id: GAME_UUID,
          name: "Publishable Game",
          slug: "publishable-game",
        });
      }
      if (url.endsWith(`/v1/games/${GAME_UUID}`) && method === "GET") {
        return jsonResponse({
          id: GAME_UUID,
          unpublished: true,
          publishedAt: "2026-12-01T00:00:00.000Z",
        });
      }
      if (url.endsWith(`/v1/games/${GAME_UUID}/artifacts`)) {
        return jsonResponse(
          {
            buildId: BUILD_UUID,
            uploads: [
              {
                path: "assets/main.js",
                url: `https://r2.signed.example/artifacts/${GAME_UUID}/${BUILD_UUID}/assets/main.js`,
              },
              {
                path: "index.html",
                url: `https://r2.signed.example/artifacts/${GAME_UUID}/${BUILD_UUID}/index.html`,
              },
            ],
            headers: { "If-None-Match": "*" },
          },
          201
        );
      }
      if (url.startsWith("https://r2.signed.example/artifacts/")) {
        return new Response(null, { status: 200 });
      }
      if (url.endsWith(`/v1/games/${GAME_UUID}/builds`)) {
        return jsonResponse(
          { id: BUILD_UUID, gameId: GAME_UUID, status: "uploaded" },
          201
        );
      }
      if (url.endsWith(`/v1/builds/${BUILD_UUID}`) && method === "PATCH") {
        const body = JSON.parse(String(init?.body)) as { status: string };
        return jsonResponse({
          id: BUILD_UUID,
          gameId: GAME_UUID,
          status: body.status,
        });
      }
      return jsonResponse({ error: "Unexpected URL" }, 404);
    };

    const res = await runPublish({
      cwd: dir,
      apiUrl: "https://api.test.jumby.gg",
      skipBuild: true,
      fetchFn: mockFetch,
    });

    expect(res.status).toBe("published");
    expect(patchedBody).toEqual({
      description: "Neon arcade shooter",
      category: "arcade",
      tags: ["shooter", "neon"],
      splash: {
        mode: "platform",
        backgroundColor: "#112233",
        accentColor: "#44cc88",
        showCover: true,
      },
    });
    expect(trace.slice(0, 2)).toEqual([
      `GET https://api.test.jumby.gg/v1/games/${GAME_UUID}`,
      `PATCH https://api.test.jumby.gg/v1/games/${GAME_UUID}`,
    ]);
  });

  it("aborts publish if local validation fails", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "jumby-cli-pub-fail-"));
    tempDirs.push(dir);
    await runInit({
      cwd: dir,
      name: "Unbuilt Game",
      template: "minimal",
      yes: true,
      skipInstall: true,
    });
    process.env.JUMBY_TOKEN = "pub-token-abc";

    const fetchFn = vi.fn<FetchLike>().mockResolvedValueOnce(jsonResponse({ id: GAME_UUID }, 201));
    await expect(runPublish({ cwd: dir, skipBuild: true, yes: true, fetchFn })).rejects.toThrow(
      "Publish aborted: validation failed"
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("requires authentication when not in --dry-run mode", async () => {
    const dir = await makeValidProject();
    await expect(runPublish({ cwd: dir, skipBuild: true })).rejects.toThrow(
      "Authentication required to publish"
    );
  });
});

describe("jumby playtest", () => {
  it.each([false, true])("uploads artifacts and prints a private link (--json: %s)", async (json) => {
    const dir = await makeValidProject();
    process.env.JUMBY_TOKEN = "pub-token-abc";
    delete process.env.JUMBY_WEB_ORIGIN;
    if (json) process.env.JUMBY_WEB_ORIGIN = "https://staging.jumby.example";
    const token = "exampleplaytesttoken123456789012";
    const expiresAt = "2026-12-29T00:00:00.000Z";
    const fetchFn = vi.fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse({ id: GAME_UUID }, 201))
      .mockResolvedValueOnce(jsonResponse({
        buildId: BUILD_UUID,
        uploads: [
          { path: "assets/main.js", url: "https://r2.signed.example/assets/main.js" },
          { path: "index.html", url: "https://r2.signed.example/index.html" },
        ],
      }, 201))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(jsonResponse({
        build: { id: BUILD_UUID, gameId: GAME_UUID, status: "preview" },
        playtest: { id: "preview-id", token, expiresAt },
      }, 201));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const result = await runPlaytest({ cwd: dir, json, skipBuild: true, fetchFn });
    expect(result).toEqual({
      gameId: GAME_UUID,
      buildId: BUILD_UUID,
      status: "preview",
      playtestId: "preview-id",
      playtestUrl: `${json ? "https://staging.jumby.example" : "https://jumby.games"}/playtest/${token}`,
      expiresAt,
    });
    if (json) {
      expect(stdout).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toEqual(result);
      expect(log).not.toHaveBeenCalled();
    } else {
      expect(log).toHaveBeenCalledWith(expect.stringContaining(result.playtestUrl));
    }
    expect(fetchFn.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method])).toEqual([
      ["/v1/games", "POST"],
      [`/v1/games/${GAME_UUID}/artifacts`, "POST"],
      ["/assets/main.js", "PUT"],
      ["/index.html", "PUT"],
      [`/v1/games/${GAME_UUID}/playtests`, "POST"],
    ]);
    expect(JSON.parse(String(fetchFn.mock.calls[4]?.[1]?.body))).toEqual({ buildId: BUILD_UUID });
  });
});
