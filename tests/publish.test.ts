import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runInit } from "../src/commands/init.js";
import { runPublish } from "../src/commands/publish.js";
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
      "https://jumby-web.spryntworks-support.workers.dev/games/publishable-game"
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
      .mockResolvedValueOnce(jsonResponse({
        buildId: BUILD_UUID,
        uploadUrl: "https://r2.signed.example/static.zip",
      }, 201))
      .mockImplementationOnce(async (_url, init) => {
        const zip = await JSZip.loadAsync(init?.body as Buffer);
        expect(Object.keys(zip.files).sort()).toEqual(["index.html", "jumby-game-id.js", "main.js"]);
        expect(await zip.file("jumby-game-id.js")?.async("string")).toContain(JSON.stringify(GAME_UUID));
        return new Response(null, { status: 200 });
      })
      .mockResolvedValueOnce(jsonResponse({ id: BUILD_UUID, gameId: GAME_UUID, status: "validating" }));
    const published = await runPublish({
      cwd: dir, apiUrl: "https://api.test.jumby.gg", strict: true, archive: true, draft: true, commandRunner, fetchFn,
    });
    expect(published.gameId).toBe(GAME_UUID);
    expect(commandRunner).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });

  it("falls back to /uploads ZIP flow when /artifacts returns 503 and respects --draft", async () => {
    const dir = await makeValidProject();
    process.env.JUMBY_TOKEN = "pub-token-abc";

    // Pre-populate gameId so createGame is skipped
    const cfgPath = path.join(dir, "jumby.config.json");
    const cfg = JSON.parse(await readFile(cfgPath, "utf8")) as Record<string, unknown>;
    cfg.gameId = GAME_UUID;
    await writeFile(cfgPath, JSON.stringify(cfg, null, 2));

    const mockFetch: FetchLike = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url.endsWith(`/v1/games/${GAME_UUID}/artifacts`)) {
        return jsonResponse({ error: "Artifact uploads unavailable" }, 503);
      }
      if (url.endsWith(`/v1/games/${GAME_UUID}/uploads`)) {
        return jsonResponse(
          {
            buildId: BUILD_UUID,
            uploadUrl: `https://r2.signed.example/games/${GAME_UUID}/builds/${BUILD_UUID}.zip`,
            headers: { "If-None-Match": "*" },
          },
          201
        );
      }
      if (url.startsWith("https://r2.signed.example/games/")) {
        expect((init?.headers as Record<string, string>)?.["Content-Type"]).toBe(
          "application/zip"
        );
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
      draft: true,
      fetchFn: mockFetch,
    });

    expect(res.uploadMode).toBe("archive");
    expect(res.status).toBe("validating");
    expect(res.playUrl).toBeUndefined();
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
    expect(trace[0]).toBe(`PATCH https://api.test.jumby.gg/v1/games/${GAME_UUID}`);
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
    await expect(runPublish({ cwd: dir, skipBuild: true, fetchFn })).rejects.toThrow(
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
