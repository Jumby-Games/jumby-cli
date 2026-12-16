import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runInit, type PackageManager } from "../src/commands/init.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "jumby-cli-init-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("jumby init", () => {
  it("scaffolds HTML and JavaScript by default without installing dependencies", async () => {
    const dir = await makeTempDir();
    const installRunner = vi.fn();
    const result = await runInit({ cwd: dir, name: "HTML Game", yes: true, installRunner });

    expect(result.template).toBe("html");
    expect(result.sdkInstalled).toBe(false);
    expect(installRunner).not.toHaveBeenCalled();
    expect(result.filesCreated).toEqual([
      "game/index.html", "game/main.js", "game/jumby-game-id.js", "jumby.config.json",
    ]);
    expect(result.config.build).toEqual({ command: null, output: "game" });
    expect(result.config.entry).toBe("game/index.html");
    const html = await readFile(path.join(dir, result.config.entry), "utf8");
    expect(html).toContain('src="https://runtime.jumby.app/sdk/v1/jumby-sdk.global.js"');
    const main = await readFile(path.join(dir, "game/main.js"), "utf8");
    expect(main).toContain("window.JumbySDK");
    expect(main).toContain("gameId: window.JumbyGameId");
    expect(main).toContain("shellOrigin: resolveShellOrigin()");
    expect(main).toContain('return "https://jumby.games";');
  });

  it("scaffolds a minimal Vite + TypeScript project using v1 jumby singleton and no canvas or rendering library", async () => {
    const parentDir = await makeTempDir();
    const installCalls: Array<{ pm: PackageManager; args: string[] }> = [];

    const result = await runInit({
      cwd: parentDir,
      targetDir: "my-space-game",
      template: "minimal",
      name: "My Space Game",
      yes: true,
      installRunner: async (pm, args) => {
        installCalls.push({ pm, args });
        return { ok: true };
      },
    });

    expect(result.mode).toBe("scaffold");
    expect(result.template).toBe("minimal");
    expect(result.config.slug).toBe("my-space-game");
    expect(result.config.engine).toBe("custom");
    expect(result.config.sdk.version).toBe("^1.0.0");
    expect(result.sdkInstalled).toBe(true);
    expect(installCalls).toEqual([{ pm: "npm", args: ["install"] }]);

    const projectDir = path.join(parentDir, "my-space-game");
    const indexHtml = await readFile(path.join(projectDir, "index.html"), "utf8");
    const mainTs = await readFile(path.join(projectDir, "src/main.ts"), "utf8");
    const pkg = JSON.parse(
      await readFile(path.join(projectDir, "package.json"), "utf8")
    ) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const viteConfig = await readFile(
      path.join(projectDir, "vite.config.ts"),
      "utf8"
    );
    const tsconfig = JSON.parse(await readFile(path.join(projectDir, "tsconfig.json"), "utf8"));
    expect(tsconfig.compilerOptions.resolveJsonModule).toBe(true);

    // No <canvas> or rendering library assumed in minimal template
    expect(indexHtml).not.toContain("<canvas");
    expect(indexHtml).toContain('<div id="app"></div>');
    // Uses v1 singleton + lifecycle + shell hooks
    expect(mainTs).toContain('import { jumby } from "@jumby/game-sdk"');
    expect(mainTs).toContain('from "../jumby.config.json"');
    expect(mainTs).toContain("jumby.initialize");
    expect(mainTs).toContain('return "https://jumby.games";');
    expect(mainTs).toContain("jumby.ready()");
    expect(mainTs).toContain("jumby.start()");
    expect(mainTs).toContain('jumby.on("game.pause"');
    expect(mainTs).toContain('jumby.on("game.resume"');
    expect(mainTs).toContain('jumby.on("game.audioMute"');
    expect(viteConfig).toContain('base: "./"');
    expect(pkg.dependencies).toEqual({ "@jumby/game-sdk": "^1.0.0" });
    expect(pkg.devDependencies).toHaveProperty("vite");
    expect(pkg.devDependencies).toHaveProperty("typescript");
  });

  it("in an existing project with package.json, only adds jumby.config.json and installs SDK without touching game code", async () => {
    const projectDir = await makeTempDir();
    await mkdir(path.join(projectDir, "src"), { recursive: true });
    const originalMain = "// existing custom game code\nconsole.log('keep me');\n";
    const originalHtml =
      "<!doctype html><html><body><canvas id='c'></canvas></body></html>\n";

    await writeFile(
      path.join(projectDir, "package.json"),
      JSON.stringify({
        name: "existing-phaser-game",
        scripts: { build: "vite build" },
        dependencies: { phaser: "^3.87.0" },
      })
    );
    await writeFile(
      path.join(projectDir, "pnpm-lock.yaml"),
      "lockfileVersion: '9.0'\n"
    );
    await writeFile(path.join(projectDir, "index.html"), originalHtml);
    await writeFile(path.join(projectDir, "src/main.ts"), originalMain);

    const installCalls: Array<{ pm: PackageManager; args: string[] }> = [];
    const result = await runInit({
      cwd: projectDir,
      yes: true,
      installRunner: async (pm, args) => {
        installCalls.push({ pm, args });
        return { ok: true };
      },
    });

    expect(result.mode).toBe("existing");
    expect(result.filesCreated).toEqual(["jumby.config.json"]);
    expect(result.packageManager).toBe("pnpm");
    expect(result.config.engine).toBe("phaser");
    expect(installCalls).toEqual([
      { pm: "pnpm", args: ["add", "@jumby/game-sdk"] },
    ]);

    // Existing game files are completely untouched
    expect(await readFile(path.join(projectDir, "src/main.ts"), "utf8")).toBe(
      originalMain
    );
    expect(await readFile(path.join(projectDir, "index.html"), "utf8")).toBe(
      originalHtml
    );
  });

  it("supports --template phaser and rejects unknown templates", async () => {
    const parentDir = await makeTempDir();
    const res = await runInit({
      cwd: parentDir,
      targetDir: "phaser-demo",
      template: "phaser",
      yes: true,
      skipInstall: true,
    });
    expect(res.config.engine).toBe("phaser");
    const pkg = JSON.parse(
      await readFile(path.join(parentDir, "phaser-demo/package.json"), "utf8")
    ) as { dependencies: Record<string, string> };
    expect(pkg.dependencies).toHaveProperty("phaser");

    await expect(
      runInit({
        cwd: parentDir,
        targetDir: "bad-tpl",
        template: "unity",
        yes: true,
        skipInstall: true,
      })
    ).rejects.toThrow('Unknown template "unity"');
  });

  it("supports --template three and --template multiplayer", async () => {
    const parentDir = await makeTempDir();

    const threeRes = await runInit({
      cwd: parentDir,
      targetDir: "three-demo",
      template: "three",
      yes: true,
      skipInstall: true,
    });
    expect(threeRes.config.engine).toBe("three");
    const threePkg = JSON.parse(
      await readFile(path.join(parentDir, "three-demo/package.json"), "utf8")
    ) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    expect(threePkg.dependencies).toHaveProperty("three");
    expect(threePkg.devDependencies).toHaveProperty("@types/three");
    const threeMain = await readFile(
      path.join(parentDir, "three-demo/src/main.ts"),
      "utf8"
    );
    expect(threeMain).toContain('import * as THREE from "three"');
    expect(threeMain).toContain("jumby.initialize");
    expect(threeMain).toContain("jumby.ready()");

    const mpRes = await runInit({
      cwd: parentDir,
      targetDir: "mp-demo",
      template: "multiplayer",
      yes: true,
      skipInstall: true,
    });
    expect(mpRes.config.engine).toBe("custom");
    const mpMain = await readFile(
      path.join(parentDir, "mp-demo/src/main.ts"),
      "utf8"
    );
    expect(mpMain).toContain("jumby.multiplayer.createRoom");
    expect(mpMain).toContain("jumby.multiplayer.joinRoom");
    expect(mpMain).toContain("jumby.multiplayer.quickMatch");
    expect(mpMain).toContain('jumby.share.getParam("room")');
  });

  it("supports --sdk-path for pre-npm local SDK installation", async () => {
    const parentDir = await makeTempDir();
    const localSdkDir = path.join(parentDir, "local-sdk");
    await mkdir(localSdkDir, { recursive: true });

    const res = await runInit({
      cwd: parentDir,
      targetDir: "local-sdk-game",
      template: "minimal",
      sdkPath: "./local-sdk",
      yes: true,
      skipInstall: true,
    });

    const pkg = JSON.parse(
      await readFile(
        path.join(parentDir, "local-sdk-game/package.json"),
        "utf8"
      )
    ) as { dependencies: Record<string, string> };
    expect(pkg.dependencies["@jumby/game-sdk"]).toBe(`file:${localSdkDir}`);
    expect(res.config.sdk.version).toBe("^1.0.0");
  });
});
