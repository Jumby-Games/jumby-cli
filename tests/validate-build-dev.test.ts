import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runBuild } from "../src/commands/build.js";
import { createLocalShellServer } from "../src/commands/dev.js";
import { runInit } from "../src/commands/init.js";
import { runValidate } from "../src/commands/validate.js";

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

describe("jumby validate, build, and local shell", () => {
  it("passes validation on a properly built project", async () => {
    const dir = await makeTempDir();
    await runInit({
      cwd: dir,
      name: "Valid Runner",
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
      "console.log('built');"
    );

    const report = await runValidate({ cwd: dir, quiet: true });
    expect(report.valid).toBe(true);
    expect(report.errorCount).toBe(0);
    expect(report.warningCount).toBe(0);
    expect(report.stats?.fileCount).toBe(2);
  });

  it("flags missing build output, forbidden files, symlink escapes, and absolute asset paths", async () => {
    const dir = await makeTempDir();
    await runInit({
      cwd: dir,
      name: "Broken Game",
      yes: true,
      skipInstall: true,
    });

    // First: missing build output
    const missingBuild = await runValidate({ cwd: dir, quiet: true });
    expect(missingBuild.valid).toBe(false);
    expect(missingBuild.issues.map((i) => i.code)).toContain(
      "BUILD_OUTPUT_MISSING"
    );

    // Create dist with absolute asset path, .env file, and escaping symlink
    await mkdir(path.join(dir, "dist"), { recursive: true });
    await writeFile(
      path.join(dir, "dist/index.html"),
      '<!doctype html><html><body><script src="/assets/app.js"></script></body></html>'
    );
    await writeFile(path.join(dir, "dist/.env"), "SECRET=123\n");
    const outsideFile = path.join(dir, "outside.txt");
    await writeFile(outsideFile, "secret");
    await symlink(outsideFile, path.join(dir, "dist/escape.txt"));

    const report = await runValidate({ cwd: dir, quiet: true });
    const codes = report.issues.map((i) => i.code);
    expect(report.valid).toBe(false);
    expect(codes).toContain("FORBIDDEN_FILE");
    expect(codes).toContain("SYMLINK_ESCAPE");
    expect(codes).toContain("ENTRY_ABSOLUTE_ASSET_PATH");
  });

  it("runs build command and verifies output directory and entry file", async () => {
    const dir = await makeTempDir();
    await runInit({
      cwd: dir,
      name: "Build Test",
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

  it("serves local Jumby Player Shell emulator with health endpoint and sandboxed iframe", async () => {
    const shell = await createLocalShellServer({
      gameName: "Shell Demo",
      gameSlug: "shell-demo",
      gameUrl: "http://127.0.0.1:5173",
      port: 0,
    });

    try {
      const healthRes = await fetch(`${shell.url}/health`);
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as { ok: boolean; gameUrl: string };
      expect(health.ok).toBe(true);

      const pageRes = await fetch(shell.url);
      const html = await pageRes.text();
      expect(html).toContain("Jumby Local Shell");
      expect(html).toContain("http://127.0.0.1:5173");
      expect(html).toContain("jumby:init:ack");
    } finally {
      await shell.close();
    }
  });
});
