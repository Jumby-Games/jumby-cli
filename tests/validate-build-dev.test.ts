import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runBuild } from "../src/commands/build.js";
import {
  createLocalShellServer,
  renderLocalShellHtml,
} from "../src/commands/dev.js";
import { runInit } from "../src/commands/init.js";
import { runValidate } from "../src/commands/validate.js";
import { createStaticGameServer } from "../src/lib/static-server.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "jumby-cli-val-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

interface MockElement {
  id?: string;
  textContent: string;
  innerHTML: string;
  disabled: boolean;
  hidden: boolean;
  checked: boolean;
  value: string;
  className: string;
  onclick?: () => void;
  classList: {
    add: (c: string) => void;
    remove: (c: string) => void;
    contains: (c: string) => boolean;
  };
  attrs: Record<string, string>;
  listeners: Record<string, Array<() => void>>;
  setAttribute: (k: string, v: string) => void;
  addEventListener: (ev: string, fn: () => void) => void;
  focus: () => void;
  click: () => void;
  prepend: (...children: unknown[]) => void;
  append: (...children: unknown[]) => void;
  replaceChildren: () => void;
  children: unknown[];
}

function makeMockElement(id?: string): MockElement {
  const classes = new Set<string>();
  const el: MockElement = {
    id,
    textContent: "",
    innerHTML: "",
    disabled: false,
    hidden: ["inspector", "second-tab-btn", "notes-panel", "level-panel", "level-btn"].includes(id ?? ""),
    checked: id === "ad-reward-toggle",
    value: "",
    className: "",
    attrs: {},
    listeners: {},
    children: [],
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => {
      el.attrs[k] = v;
    },
    addEventListener: (ev, fn) => {
      el.listeners[ev] = el.listeners[ev] ?? [];
      el.listeners[ev]!.push(fn);
    },
    focus: vi.fn(),
    click: () => {
      el.onclick?.();
      for (const fn of el.listeners.click ?? []) fn();
    },
    prepend: (...items) => {
      el.children.unshift(...items);
    },
    append: (...items) => {
      el.children.push(...items);
    },
    replaceChildren: () => { el.children.length = 0; },
  };
  return el;
}

describe("jumby validate, build, and v1 local shell emulator", () => {
  it("validates and serves a static game without a build command", async () => {
    const dir = await makeTempDir();
    const { config } = await runInit({ cwd: dir, name: "Static Game", yes: true });
    const commandRunner = vi.fn();
    const build = await runBuild({ cwd: dir, quiet: true, commandRunner });
    expect(commandRunner).not.toHaveBeenCalled();
    expect(build.fileCount).toBe(3);
    const validation = await runValidate({ cwd: dir, strict: true, quiet: true });
    expect(validation.issues).toEqual([]);
    expect(validation.valid).toBe(true);

    await symlink(path.join(dir, "jumby.config.json"), path.join(build.outputDir, "outside.json"));
    const server = await createStaticGameServer({
      outputDir: build.outputDir, entryPath: path.join(dir, config.entry),
      host: "127.0.0.1", port: 0,
    });
    try {
      const page = await fetch(server.url);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("<title>Static Game</title>");
      const js = await fetch(`${server.url}/main.js`);
      expect(js.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect(await js.text()).toContain("window.JumbySDK");
      expect((await fetch(`${server.url}/outside.json`)).status).toBe(404);
    } finally {
      await server.close();
    }
  });

  it("passes validation cleanly on a properly built v1 project", async () => {
    const dir = await makeTempDir();
    await runInit({
      cwd: dir,
      name: "Valid Runner",
      template: "minimal",
      yes: true,
      skipInstall: true,
    });

    await mkdir(path.join(dir, "dist/assets"), { recursive: true });
    await writeFile(
      path.join(dir, "dist/index.html"),
      '<!doctype html><html><body><div id="app"></div><script type="module" src="./assets/index.js"></script></body></html>'
    );
    await writeFile(
      path.join(dir, "dist/assets/index.js"),
      await readFile(path.join(dir, "src/main.ts"), "utf8")
    );

    const report = await runValidate({ cwd: dir, quiet: true });
    expect(report.valid).toBe(true);
    expect(report.errorCount).toBe(0);
    expect(report.warningCount).toBe(0);
    expect(report.stats?.fileCount).toBe(2);
  });

  it("checks built SDK calls, ignoring source, JS strings/comments, and non-script HTML", async () => {
    const dir = await makeTempDir();
    await runInit({ cwd: dir, name: "SDK Checks", template: "minimal", yes: true, skipInstall: true });
    await mkdir(path.join(dir, "dist"));
    const entry = path.join(dir, "dist/index.html");
    await writeFile(entry, `<!doctype html>
      <p>jumby.initialize({ gameId, shellOrigin }); jumby.ready();</p>
      <!-- <script>jumby.initialize(); jumby.ready();</script> -->
      <script>
        // jumby.initialize(); jumby.ready();
        const text = "jumby.initialize(); jumby.ready();";
        j.initialize({ gameId, shellOrigin }); j.ready();
      </script>`);
    const report = await runValidate({ cwd: dir, quiet: true });
    expect(report.issues.map(({ code, severity }) => [code, severity])).toEqual([
      ["SDK_INITIALIZE_MISSING", "error"],
      ["SDK_LIFECYCLE_MISSING", "error"],
    ]);
    expect((await runValidate({ cwd: dir, skipBuildCheck: true, quiet: true })).valid).toBe(true);

    await writeFile(entry, "<!doctype html><script>window . JumbySDK . initialize({ gameId, shellOrigin }); sdk . loadingStart();</script>");
    expect((await runValidate({ cwd: dir, quiet: true })).valid).toBe(true);
  });

  it("rejects a non-root entry and more than 250 files without strict mode", async () => {
    const dir = await makeTempDir();
    await runInit({ cwd: dir, name: "Artifact Limits", yes: true });
    const assets = Array.from({ length: 248 }, (_, i) => path.join(dir, "game", `asset-${i}.txt`));
    await Promise.all(assets.slice(0, -1).map((file) => writeFile(file, "asset")));
    expect((await runValidate({ cwd: dir, quiet: true })).valid).toBe(true);
    await writeFile(assets.at(-1)!, "asset");
    const configPath = path.join(dir, "jumby.config.json");
    const config = JSON.parse(await readFile(configPath, "utf8"));
    await rename(path.join(dir, "game/index.html"), path.join(dir, "game/custom.html"));
    await writeFile(configPath, JSON.stringify({ ...config, entry: "game/custom.html" }));
    const report = await runValidate({ cwd: dir, quiet: true });
    expect(report.valid).toBe(false);
    expect(report.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "ENTRY_NOT_ROOT_INDEX", severity: "error" }),
      expect.objectContaining({ code: "ARTIFACT_FILE_COUNT_EXCEEDED", severity: "error" }),
    ]));
    expect(JSON.stringify(report)).not.toContain("--archive");
  });

  it('enforces jumby.levels usage when progression is "levels" and leaves non-level games unaffected', async () => {
    const dir = await makeTempDir();
    await runInit({
      cwd: dir,
      name: "Level Puzzle",
      template: "minimal",
      yes: true,
      skipInstall: true,
    });

    await mkdir(path.join(dir, "dist"), { recursive: true });
    await writeFile(
      path.join(dir, "dist/index.html"),
      '<!doctype html><html><body><div id="app"></div></body></html>'
    );

    const configPath = path.join(dir, "jumby.config.json");
    const mainPath = path.join(dir, "src/main.ts");
    const builtPath = path.join(dir, "dist/main.js");
    await writeFile(builtPath, await readFile(mainPath));
    const baseConfig = JSON.parse(
      await readFile(configPath, "utf8")
    ) as Record<string, unknown>;

    // Non-level game with progression: "none" passes without jumby.levels
    await writeFile(
      configPath,
      JSON.stringify({ ...baseConfig, progression: "none" }, null, 2)
    );
    const noneReport = await runValidate({ cwd: dir, quiet: true });
    expect(noneReport.valid).toBe(true);
    expect(noneReport.issues.map((i) => i.code)).not.toContain("SDK_LEVELS_MISSING");

    // Level game without jumby.levels (even with custom levels.start()) fails with SDK_LEVELS_MISSING
    await writeFile(
      configPath,
      JSON.stringify({ ...baseConfig, progression: "levels" }, null, 2)
    );
    const originalMain = await readFile(mainPath, "utf8");
    await writeFile(
      mainPath,
      `${originalMain}\nconst levels = { start: () => {} }; levels.start();\n`
    );
    await writeFile(builtPath, await readFile(mainPath));
    const missingLevelsReport = await runValidate({ cwd: dir, quiet: true });
    expect(missingLevelsReport.valid).toBe(false);
    const levelsIssue = missingLevelsReport.issues.find(
      (i) => i.code === "SDK_LEVELS_MISSING"
    );
    expect(levelsIssue?.severity).toBe("error");

    // Level game calling jumby.levels.configure/start/complete passes
    await writeFile(
      mainPath,
      `${originalMain}\njumby.levels.configure({ mode: "sequential", levels: [{ id: "1" }] });\njumby.levels.start("1");\njumby.levels.complete("1", { stars: 3 });\n`
    );
    await writeFile(builtPath, await readFile(mainPath));
    const directReport = await runValidate({ cwd: dir, quiet: true });
    expect(directReport.valid).toBe(true);
    expect(directReport.issues.map((i) => i.code)).not.toContain("SDK_LEVELS_MISSING");

    // Level game using destructured `const { levels } = jumby; levels.current()` also passes
    await writeFile(
      mainPath,
      `${originalMain}\nconst { levels } = jumby;\nvoid levels.current();\n`
    );
    await writeFile(builtPath, await readFile(mainPath));
    const aliasedReport = await runValidate({ cwd: dir, quiet: true });
    expect(aliasedReport.valid).toBe(true);
    expect(aliasedReport.issues.map((i) => i.code)).not.toContain("SDK_LEVELS_MISSING");
  });

  it("flags missing build output, forbidden files, invalid artifact paths, symlink escapes, and absolute asset paths", async () => {
    const dir = await makeTempDir();
    await runInit({
      cwd: dir,
      name: "Broken Game",
      template: "minimal",
      yes: true,
      skipInstall: true,
    });

    const missingBuild = await runValidate({ cwd: dir, quiet: true });
    expect(missingBuild.valid).toBe(false);
    expect(missingBuild.issues.map((i) => i.code)).toContain(
      "BUILD_OUTPUT_MISSING"
    );

    await mkdir(path.join(dir, "dist"), { recursive: true });
    await writeFile(
      path.join(dir, "dist/index.html"),
      '<!doctype html><html><body><script src="/assets/app.js"></script></body></html>'
    );
    await writeFile(path.join(dir, "dist/.env"), "SECRET=123\n");
    await writeFile(path.join(dir, "dist/bad file name.js"), "console.log(1);");
    const outsideFile = path.join(dir, "outside.txt");
    await writeFile(outsideFile, "secret");
    await symlink(outsideFile, path.join(dir, "dist/escape.txt"));

    const report = await runValidate({ cwd: dir, quiet: true });
    const codes = report.issues.map((i) => i.code);
    expect(report.valid).toBe(false);
    expect(codes).toContain("FORBIDDEN_FILE");
    expect(codes).toContain("INVALID_ASSET_PATH");
    expect(codes).toContain("SYMLINK_ESCAPE");
    expect(codes).toContain("ENTRY_ABSOLUTE_ASSET_PATH");
  });

  it("runs build command and verifies output directory and entry file", async () => {
    const dir = await makeTempDir();
    await runInit({
      cwd: dir,
      name: "Build Test",
      template: "minimal",
      yes: true,
      skipInstall: true,
    });

    const result = await runBuild({
      cwd: dir,
      quiet: true,
      commandRunner: async (_cmd, cwd) => {
        await mkdir(path.join(cwd, "dist"), { recursive: true });
        await writeFile(
          path.join(cwd, "dist/index.html"),
          "<!doctype html><html><body>ok</body></html>"
        );
        return { ok: true, exitCode: 0 };
      },
    });

    expect(result.ok).toBe(true);
    expect(result.fileCount).toBe(1);
    expect(result.totalBytes).toBeGreaterThan(0);
  });

  it("serves Jumby Playtest with the v1 protocol health endpoint", async () => {
    const shell = await createLocalShellServer({
      gameName: "Shell Demo",
      gameSlug: "shell-demo",
      gameUrl: "http://127.0.0.1:5173",
      port: 0,
    });

    try {
      const healthRes = await fetch(`${shell.url}/health`);
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as {
        ok: boolean;
        protocolVersion: number;
        gameUrl: string;
      };
      expect(health.ok).toBe(true);
      expect(health.protocolVersion).toBe(1);

      const pageRes = await fetch(shell.url);
      const html = await pageRes.text();
      expect(html).toContain("Jumby Playtest");
      expect(html).toContain('aria-expanded="false" aria-controls="inspector"');
      expect(html).toContain('<aside id="inspector" aria-labelledby="inspector-heading" hidden>');
      expect(html).toContain("shell.initialize.result");
      expect(html).toContain("leaderboards.submitScore");
      for (const [asset, contentType] of [
        ["jumby-logo.svg", "image/svg+xml"],
        ["grandstander-latin.woff2", "font/woff2"],
        ["figtree-latin.woff2", "font/woff2"],
      ]) {
        const response = await fetch(`${shell.url}/_jumby/playtest/${asset}`);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe(contentType);
        expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
      }
    } finally {
      await shell.close();
    }
  });

  it("handles full v1 @jumby/protocol wire contract in local shell script", async () => {
    const html = renderLocalShellHtml({
      gameName: "Proto Test",
      gameSlug: "proto-test",
      gameUrl: "http://127.0.0.1:5173",
      leaderboards: [
        { id: "high_scores", name: "High Scores", sort: "desc", period: "all_time" },
        { id: "speedrun", name: "Speedrun", sort: "asc", period: "all_time" },
      ],
    });
    const match = html.match(
      /<script id="jumby-local-shell-script">([\s\S]*?)<\/script>/
    );
    expect(match).not.toBeNull();
    const scriptBody = match![1]!;

    const gameOrigin = "http://127.0.0.1:5173";
    const received: Array<Record<string, unknown>> = [];
    const contentWindow = {
      postMessage: (msg: Record<string, unknown>, origin: string) => {
        expect(origin).toBe(gameOrigin);
        received.push(msg);
      },
    };
    const elements = new Map<string, MockElement>();
    const getEl = (id: string) => {
      if (!elements.has(id)) elements.set(id, makeMockElement(id));
      return elements.get(id)!;
    };
    const frameEl = getEl("game-frame") as MockElement & {
      contentWindow: typeof contentWindow;
    };
    frameEl.contentWindow = contentWindow;

    type GameMessageEvent = { data: unknown; source: unknown; origin: string };
    let messageListener: ((ev: GameMessageEvent) => void) | undefined;
    const open = vi.fn();
    const mockWindow = {
      location: { origin: "http://127.0.0.1:4173", search: "?invite=abc42", href: "http://127.0.0.1:4173/?invite=abc42" },
      open,
      addEventListener: (
        ev: string,
        fn: (event: GameMessageEvent) => void
      ) => {
        if (ev === "message") messageListener = fn;
      },
    };
    type ShellKeyEvent = { key: string; preventDefault: () => void };
    let keydownListener: ((ev: ShellKeyEvent) => void) | undefined;
    const mockDocument = {
      getElementById: (id: string) => getEl(id),
      createElement: () => makeMockElement(),
      addEventListener: (ev: string, fn: (event: ShellKeyEvent) => void) => {
        if (ev === "keydown") keydownListener = fn;
      },
    };

    const writeText = vi.fn();
    vm.runInNewContext(scriptBody, {
      window: mockWindow,
      document: mockDocument,
      URL,
      URLSearchParams,
      TextEncoder,
      navigator: { clipboard: { writeText } },
      fetch: async () => ({ json: async () => ({ ok: true, result: { rooms: [] } }) }),
      crypto: globalThis.crypto,
      setTimeout: (fn: () => void, ms: number) => {
        if (ms === 1500) fn();
        return 1;
      },
      clearTimeout: () => undefined,
      Date,
      Map,
      Set,
      JSON,
      String,
      Object,
      Array,
      Boolean,
      Error,
      Promise,
    });

    const postFromGame = async (data: Record<string, unknown>, overrides: Partial<GameMessageEvent> = {}) => {
      messageListener!({ data, source: contentWindow, origin: gameOrigin, ...overrides });
      await new Promise((r) => setImmediate(r));
    };

    const env = { channel: "jumby", protocolVersion: 1 };

    // 1. Reject incompatible SDK major version
    await postFromGame({
      ...env,
      type: "sdk.initialize",
      requestId: "init-bad",
      gameId: "proto-test",
      sdkVersion: "0.9.0",
    });
    expect(received.at(-1)).toMatchObject({
      type: "shell.initialize.result",
      requestId: "init-bad",
      ok: false,
      error: { code: "INCOMPATIBLE_SDK" },
    });

    // 2. Accept v1 sdk.initialize
    await postFromGame({
      ...env,
      type: "sdk.initialize",
      requestId: "init-1",
      gameId: "proto-test",
      sdkVersion: "1.0.0",
    });
    const initReply = received.at(-2) as {
      ok: boolean;
      session: { sessionId: string; gameId: string; profile: { playerId: string } };
      capabilities: string[];
    };
    expect(initReply.ok).toBe(true);
    expect(initReply.session.gameId).toBe("proto-test");
    expect(initReply.capabilities).toContain("save.set");
    expect(initReply.capabilities).toContain("leaderboards.submitScore");
    expect(initReply.capabilities).toContain("playtest");
    const sessionId = initReply.session.sessionId;
    const getStateCommand = received.at(-1);
    expect(getStateCommand).toMatchObject({
      ...env,
      type: "shell.playtest",
      sessionId,
      commandId: expect.any(String),
      command: { type: "playtest.getState" },
    });

    // 3. Loading screen hooks + strict lifecycle transitions
    await postFromGame({ ...env, type: "sdk.lifecycle", sessionId, event: { type: "game.loadingStart" } });
    await postFromGame({ ...env, type: "sdk.lifecycle", sessionId, event: { type: "game.loadingProgress", progress: 0.5 } });
    await postFromGame({ ...env, type: "sdk.lifecycle", sessionId, event: { type: "game.loadingFinished" } });
    expect(getEl("phase-badge").textContent).toBe("loading");
    await postFromGame({ ...env, type: "sdk.lifecycle", sessionId, event: { type: "game.ready" } });
    expect(getEl("phase-badge").textContent).toBe("ready");
    await postFromGame({ ...env, type: "sdk.lifecycle", sessionId, event: { type: "game.start" } });
    expect(getEl("phase-badge").textContent).toBe("running");
    expect(getEl("inspector-btn").classList.contains("healthy")).toBe(true);
    expect(getEl("inspector").hidden).toBe(true);
    getEl("inspector-btn").click();
    expect(getEl("inspector").hidden).toBe(false);
    expect(getEl("inspector-btn").attrs["aria-expanded"]).toBe("true");
    getEl("mobile-btn").click();
    expect(getEl("stage").classList.contains("mobile")).toBe(true);
    getEl("desktop-btn").click();
    expect(getEl("stage").classList.contains("mobile")).toBe(false);

    getEl("notes-btn").click();
    expect(getEl("inspector").hidden).toBe(true);
    expect(getEl("inspector-btn").attrs["aria-expanded"]).toBe("false");
    expect(getEl("notes-panel").hidden).toBe(false);
    expect(getEl("notes-close-btn").focus).toHaveBeenCalled();
    const notes = getEl("playtest-notes");
    notes.value = "The second level starts too fast.";
    for (const input of notes.listeners.input ?? []) input();
    expect(getEl("copy-notes-btn").disabled).toBe(false);
    getEl("copy-notes-btn").click();
    expect(writeText).toHaveBeenCalledWith("Playtest notes — Proto Test\n\nThe second level starts too fast.");
    const preventDefault = vi.fn();
    keydownListener!({ key: "Escape", preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(getEl("notes-panel").hidden).toBe(true);
    expect(getEl("notes-btn").attrs["aria-expanded"]).toBe("false");
    expect(getEl("notes-btn").focus).toHaveBeenCalled();

    // 4. Shell pause & audioMute controls
    getEl("pause-btn").click();
    expect(getEl("pause-btn").attrs["aria-pressed"]).toBe("true");
    expect(getEl("pause-btn").attrs["aria-label"]).toBe("Resume");
    expect(received.at(-1)).toMatchObject({
      type: "shell.lifecycle",
      sessionId,
      event: { type: "game.pause" },
    });
    getEl("mute-btn").click();
    expect(getEl("mute-btn").attrs["aria-label"]).toBe("Unmute");
    expect(received.at(-1)).toMatchObject({
      type: "shell.lifecycle",
      sessionId,
      event: { type: "game.audioMute", muted: true },
    });

    // 5. Save get/set/getAll/delete
    await postFromGame({
      ...env,
      type: "sdk.request",
      requestId: "s1",
      sessionId,
      method: "save.set",
      params: { key: "level", value: 7, schemaVersion: 2 },
    });
    expect(received.at(-1)).toMatchObject({ type: "shell.response", requestId: "s1", ok: true, result: null });

    await postFromGame({
      ...env,
      type: "sdk.request",
      requestId: "s2",
      sessionId,
      method: "save.get",
      params: { key: "level" },
    });
    expect(received.at(-1)).toMatchObject({
      type: "shell.response",
      requestId: "s2",
      ok: true,
      result: { found: true, value: 7, schemaVersion: 2 },
    });

    await postFromGame({
      ...env,
      type: "sdk.request",
      requestId: "s3",
      sessionId,
      method: "save.getAll",
      params: null,
    });
    expect(received.at(-1)).toMatchObject({
      ok: true,
      result: { level: { value: 7, schemaVersion: 2 } },
    });

    await postFromGame({
      ...env,
      type: "sdk.request",
      requestId: "s4",
      sessionId,
      method: "save.delete",
      params: { key: "level" },
    });
    expect(received.at(-1)).toMatchObject({ ok: true, result: null });

    // 6. Share createUrl & getParam
    await postFromGame({
      ...env,
      type: "sdk.request",
      requestId: "sh1",
      sessionId,
      method: "share.getParam",
      params: { name: "invite" },
    });
    expect(received.at(-1)).toMatchObject({ ok: true, result: { value: "abc42" } });

    await postFromGame({
      ...env,
      type: "sdk.request",
      requestId: "sh2",
      sessionId,
      method: "share.createUrl",
      params: { params: { room: "alpha" } },
    });
    expect(received.at(-1)).toMatchObject({
      ok: true,
      result: { url: "http://127.0.0.1:4173/games/proto-test?room=alpha" },
    });

    // 7. Ads showRewarded (with progress, pause/resume, reward toggle, and cooldown)
    const beforeAdIdx = received.length;
    await postFromGame({
      ...env,
      type: "sdk.request",
      requestId: "ad1",
      sessionId,
      method: "ads.showRewarded",
      params: { placement: "extra_life" },
    });
    const adMessages = received.slice(beforeAdIdx);
    expect(adMessages.some((m) => m.type === "shell.request.progress" && m.stage === "started")).toBe(true);
    expect(adMessages.some((m) => m.type === "shell.lifecycle" && (m.event as { type: string }).type === "game.pause")).toBe(true);
    expect(adMessages.some((m) => m.type === "shell.lifecycle" && (m.event as { type: string }).type === "game.resume")).toBe(true);
    expect(adMessages.at(-1)).toMatchObject({
      type: "shell.response",
      requestId: "ad1",
      ok: true,
      result: { completed: true },
    });

    // Enable cooldown -> immediate second ad returns completed: false
    getEl("ad-cooldown-toggle").checked = true;
    await postFromGame({
      ...env,
      type: "sdk.request",
      requestId: "ad2",
      sessionId,
      method: "ads.showCommercial",
      params: null,
    });
    expect(received.at(-1)).toMatchObject({
      requestId: "ad2",
      ok: true,
      result: { completed: false },
    });

    // 8. Leaderboards submitScore / getTopScores / getPlayerRank (asc sort check)
    await postFromGame({
      ...env,
      type: "sdk.request",
      requestId: "lb1",
      sessionId,
      method: "leaderboards.submitScore",
      params: { leaderboardId: "speedrun", score: 42 },
    });
    await postFromGame({
      ...env,
      type: "sdk.request",
      requestId: "lb2",
      sessionId,
      method: "leaderboards.submitScore",
      params: { leaderboardId: "speedrun", score: 31 },
    });
    await postFromGame({
      ...env,
      type: "sdk.request",
      requestId: "lb3",
      sessionId,
      method: "leaderboards.getTopScores",
      params: { leaderboardId: "speedrun", limit: 5 },
    });
    expect(received.at(-1)).toMatchObject({
      requestId: "lb3",
      ok: true,
      result: [
        {
          rank: 1,
          score: 31,
          player: { playerId: "local_player_1", displayName: "Local Player", avatarUrl: null },
        },
      ],
    });
    await postFromGame({
      ...env,
      type: "sdk.request",
      requestId: "lb4",
      sessionId,
      method: "leaderboards.getPlayerRank",
      params: { leaderboardId: "speedrun" },
    });
    expect(received.at(-1)).toMatchObject({
      requestId: "lb4",
      ok: true,
      result: { rank: 1, score: 31 },
    });

    // 9. Playtest declarations, origin/session checks, and correlated results
    expect(getEl("level-controls").hidden).toBe(true);
    expect(getEl("economy-controls").hidden).toBe(true);
    const levels = {
      mode: "chapter",
      procedural: false,
      currentLevelId: "one",
      activeLevelId: "one",
      canJump: true,
      levels: [
        { id: "one", name: "First", status: "unlocked", attempts: 1 },
        { id: "two", name: "Second", chapter: "Forest", status: "locked", attempts: 0 },
      ],
    };
    const economy = { currencies: { coins: 10 }, items: {}, upgrades: {} };
    const state = { ...env, type: "sdk.playtest.state", sessionId, state: { levels, economy } };
    await postFromGame(state, { origin: "http://127.0.0.1:9000" });
    await postFromGame(state, { source: {} });
    await postFromGame({ ...state, sessionId: "stale" });
    expect(getEl("level-controls").hidden).toBe(true);
    await postFromGame({
      ...env, type: "sdk.playtest.result", sessionId,
      commandId: getStateCommand?.commandId, command: "playtest.getState", ok: true, state: {},
    });
    await postFromGame({ ...state, state: { levels: { ...levels, canJump: false } } });
    expect(getEl("level-controls").hidden).toBe(false);
    expect(getEl("jump-btn").disabled).toBe(true);
    expect(getEl("economy-controls").hidden).toBe(true);
    await postFromGame(state);
    expect(getEl("jump-btn").disabled).toBe(false);
    expect(getEl("level-btn").hidden).toBe(false);
    expect(getEl("level-label").textContent).toBe("First");
    getEl("level-btn").click();
    expect(getEl("level-panel").hidden).toBe(false);
    expect(getEl("level-picker").children).toMatchObject([
      { textContent: "First" }, { textContent: "Forest · Second (locked)" },
    ]);
    expect(getEl("economy-controls").hidden).toBe(false);
    getEl("level-picker").value = "two";
    getEl("jump-btn").click();
    getEl("unlock-all-btn").click();
    getEl("level-close-btn").click();
    expect(getEl("level-panel").hidden).toBe(true);
    expect(getEl("level-btn").focus).toHaveBeenCalled();
    getEl("inspector-btn").click();
    const beforeGrant = received.length;
    getEl("currency-amount").value = "1.5";
    getEl("grant-currency-btn").click();
    expect(received).toHaveLength(beforeGrant);
    getEl("currency-amount").value = "25";
    getEl("grant-currency-btn").click();
    getEl("reset-save-btn").click();
    expect(received.slice(-4).map(({ command }) => command)).toEqual([
      { type: "playtest.jumpToLevel", levelId: "two" },
      { type: "playtest.unlockAll" },
      { type: "playtest.grantCurrency", currency: "coins", amount: 25 },
      { type: "playtest.resetProgress" },
    ]);
    const grant = received.at(-2);
    const grantResult = {
      ...env, type: "sdk.playtest.result", sessionId, commandId: grant?.commandId,
      command: "playtest.grantCurrency", ok: true,
      state: { levels, economy: { ...economy, currencies: { coins: 35 } } },
    };
    await postFromGame({ ...grantResult, commandId: "unmatched" });
    expect(getEl("currency-picker").children).toMatchObject([{ textContent: "coins (10)" }]);
    await postFromGame(grantResult);
    expect(getEl("currency-picker").children).toMatchObject([{ textContent: "coins (35)" }]);
    await postFromGame({
      ...env, type: "sdk.playtest.result", sessionId, commandId: received.at(-1)?.commandId,
      command: "playtest.resetProgress", ok: false, error: { code: "UNAUTHENTICATED", message: "Sign in to reset." },
    });
    expect(getEl("playtest-feedback").textContent).toBe("Sign in to reset.");

    expect(getEl("second-tab-btn").hidden).toBe(true);
    await postFromGame({ ...env, type: "sdk.request", sessionId, requestId: "mp1", method: "multiplayer.listRooms", params: null });
    expect(received.at(-1)).toMatchObject({ requestId: "mp1", ok: true, result: { rooms: [] } });
    expect(getEl("second-tab-btn").hidden).toBe(false);
    getEl("second-tab-btn").click();
    expect(open).toHaveBeenCalledWith(mockWindow.location.href, "_blank", "noopener");
    await postFromGame({ ...env, type: "sdk.lifecycle", sessionId, event: { type: "game.error" } });
    expect(getEl("inspector-btn").classList.contains("healthy")).toBe(false);

    await postFromGame({ ...env, type: "sdk.initialize", requestId: "legacy", gameId: "proto-test", sdkVersion: "1.0.0" });
    const legacySessionId = (received.find((msg) => msg.requestId === "legacy") as typeof initReply).session.sessionId;
    await postFromGame({ ...env, type: "sdk.request", sessionId: legacySessionId, requestId: "legacy-save", method: "save.set", params: { key: "level", value: 4 } });
    getEl("reset-save-btn").click();
    expect(getEl("playtest-feedback").textContent).toBe("Save reset.");
    await postFromGame({ ...env, type: "sdk.initialize", requestId: "legacy-reload", gameId: "proto-test", sdkVersion: "1.0.0" });
    const reloadSessionId = (received.find((msg) => msg.requestId === "legacy-reload") as typeof initReply).session.sessionId;
    await postFromGame({ ...env, type: "sdk.request", sessionId: reloadSessionId, requestId: "legacy-save-get", method: "save.get", params: { key: "level" } });
    expect(received.at(-1)).toMatchObject({ requestId: "legacy-save-get", ok: true, result: { found: false } });
  });

  it("emulates local multiplayer rooms over HTTP and WebSocket in the local shell server", async () => {
    const server = await createLocalShellServer({
      gameName: "MP Test",
      gameSlug: "mp-test",
      gameUrl: "http://127.0.0.1:5173",
      port: 0,
    });

    try {
      const createRes = await fetch(
        `${server.url}/__jumby/multiplayer/createRoom`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            params: { maxPlayers: 4, isPublic: true, metadata: { mode: "arena" } },
            player: { id: "p1", displayName: "Alice", avatarUrl: null },
          }),
        }
      );
      const created = (await createRes.json()) as {
        ok: boolean;
        result: {
          roomId: string;
          code: string;
          wsUrl: string;
          token: string;
          shareUrl: string;
          playerId: string;
        };
      };
      expect(created.ok).toBe(true);
      expect(created.result.code).toHaveLength(6);
      expect(created.result.playerId).toBe("p1");

      const listRes = await fetch(`${server.url}/__jumby/multiplayer/listRooms`);
      const listed = (await listRes.json()) as {
        ok: boolean;
        result: { rooms: Array<{ code: string; maxPlayers: number }> };
      };
      expect(listed.ok).toBe(true);
      expect(listed.result.rooms).toHaveLength(1);
      expect(listed.result.rooms[0]?.code).toBe(created.result.code);

      const joinRes = await fetch(
        `${server.url}/__jumby/multiplayer/joinRoom`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            params: { codeOrRoomId: created.result.code },
            player: { id: "p2", displayName: "Bob", avatarUrl: null },
          }),
        }
      );
      const joined = (await joinRes.json()) as {
        ok: boolean;
        result: {
          roomId: string;
          code: string;
          wsUrl: string;
          token: string;
          playerId: string;
        };
      };
      expect(joined.ok).toBe(true);
      expect(joined.result.roomId).toBe(created.result.roomId);

      const openSocket = async (wsUrl: string, token: string) => {
        const frames: Array<Record<string, unknown>> = [];
        const waiters: Array<() => void> = [];
        const parsed = new URL(`${wsUrl}?token=${encodeURIComponent(token)}`);
        const socket = await new Promise<Duplex>(
          (resolve, reject) => {
            const req = http.request({
              agent: false,
              hostname: parsed.hostname,
              port: Number(parsed.port),
              path: `${parsed.pathname}${parsed.search}`,
              headers: {
                Connection: "Upgrade",
                Upgrade: "websocket",
                "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
                "Sec-WebSocket-Version": "13",
              },
            });
            req.once("upgrade", (_res, sock, head) => {
              let buf = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
              const drain = () => {
                while (buf.length >= 2) {
                  const opcode = buf[0]! & 0x0f;
                  let len = buf[1]! & 0x7f;
                  let offset = 2;
                  if (len === 126) {
                    if (buf.length < 4) return;
                    len = buf.readUInt16BE(2);
                    offset = 4;
                  } else if (len === 127) {
                    if (buf.length < 10) return;
                    len = Number(buf.readBigUInt64BE(2));
                    offset = 10;
                  }
                  if (buf.length < offset + len) return;
                  const payload = buf.subarray(offset, offset + len);
                  buf = buf.subarray(offset + len);
                  if (opcode === 0x1) {
                    frames.push(
                      JSON.parse(payload.toString("utf8")) as Record<
                        string,
                        unknown
                      >
                    );
                    while (waiters.length > 0) waiters.shift()?.();
                  }
                }
              };
              sock.on("data", (chunk: Buffer) => {
                buf = Buffer.concat([buf, chunk]);
                drain();
              });
              drain();
              resolve(sock);
            });
            req.once("error", reject);
            req.end();
          }
        );

        const send = (text: string) => {
          const payload = Buffer.from(text, "utf8");
          const mask = randomBytes(4);
          const masked = Buffer.alloc(payload.length);
          for (let i = 0; i < payload.length; i += 1) {
            masked[i] = payload[i]! ^ mask[i % 4]!;
          }
          const header =
            payload.length < 126
              ? Buffer.from([0x81, 0x80 | payload.length])
              : (() => {
                  const h = Buffer.alloc(4);
                  h[0] = 0x81;
                  h[1] = 0x80 | 126;
                  h.writeUInt16BE(payload.length, 2);
                  return h;
                })();
          socket.write(Buffer.concat([header, mask, masked]));
        };

        const close = () => {
          socket.destroy();
        };

        const waitFor = async (
          pred: (frame: Record<string, unknown>) => boolean
        ): Promise<Record<string, unknown>> => {
          const deadline = Date.now() + 3000;
          while (Date.now() < deadline) {
            const found = frames.find(pred);
            if (found) return found;
            await new Promise<void>((resolve) => {
              const t = setTimeout(resolve, 100);
              waiters.push(() => {
                clearTimeout(t);
                resolve();
              });
            });
          }
          throw new Error(`Timed out waiting for frame; got ${JSON.stringify(frames)}`);
        };
        return { ws: { send, close }, frames, waitFor };
      };

      const peer1 = await openSocket(created.result.wsUrl, created.result.token);
      const welcome1 = await peer1.waitFor((f) => f.type === "welcome");
      expect(welcome1.selfId).toBe("p1");
      expect(welcome1.hostId).toBe("p1");

      const peer2 = await openSocket(joined.result.wsUrl, joined.result.token);
      const welcome2 = await peer2.waitFor((f) => f.type === "welcome");
      expect(welcome2.selfId).toBe("p2");
      expect(welcome2.hostId).toBe("p1");
      expect(welcome2.players).toHaveLength(2);

      // Message relay from p1 -> p2
      peer1.ws.send(
        JSON.stringify({ type: "send", event: "ping", payload: { n: 42 } })
      );
      const msg2 = await peer2.waitFor(
        (f) => f.type === "message" && f.event === "ping"
      );
      expect(msg2).toMatchObject({ fromId: "p1", payload: { n: 42 } });

      // Room state update broadcast to both peers
      peer1.ws.send(
        JSON.stringify({ type: "set_state", patch: { round: 2 } })
      );
      const state2 = await peer2.waitFor((f) => f.type === "state_changed");
      expect(state2.state).toEqual({ round: 2 });

      // Host handoff when p1 disconnects
      peer1.ws.close();
      const hostChanged = await peer2.waitFor(
        (f) => f.type === "host_changed"
      );
      expect(hostChanged.hostId).toBe("p2");

      peer2.ws.close();
    } finally {
      await server.close();
    }
  });
});
