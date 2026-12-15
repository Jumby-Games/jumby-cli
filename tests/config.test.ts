import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createDefaultConfig,
  loadConfig,
  slugify,
  writeConfig,
} from "../src/lib/config.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "jumby-cli-config-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("config", () => {
  it("slugifies arbitrary game names into kebab-case", () => {
    expect(slugify("My Racing Game!")).toBe("my-racing-game");
    expect(slugify("  Space_Invaders 2099  ")).toBe("space-invaders-2099");
    expect(slugify("!")).toBe("jumby-game");
  });

  it("writes and loads a valid jumby.config.json with v1 SDK and optional leaderboards", async () => {
    const dir = await makeTempDir();
    const cfg = createDefaultConfig({
      name: "Star Hopper",
      leaderboards: [
        { id: "high_scores", name: "High Scores", sort: "desc", period: "all_time" },
        { id: "speedrun", name: "Fastest Run", sort: "asc", period: "weekly" },
      ],
    });
    await writeConfig(dir, cfg);

    const loaded = await loadConfig(dir);
    expect(loaded.exists).toBe(true);
    expect(loaded.errors).toEqual([]);
    expect(loaded.config).toEqual({
      schemaVersion: 1,
      name: "Star Hopper",
      slug: "star-hopper",
      engine: "custom",
      entry: "dist/index.html",
      sdk: {
        package: "@jumby/game-sdk",
        version: "^1.0.0",
      },
      build: {
        command: "npm run build",
        output: "dist",
      },
      leaderboards: [
        { id: "high_scores", name: "High Scores", sort: "desc", period: "all_time" },
        { id: "speedrun", name: "Fastest Run", sort: "asc", period: "weekly" },
      ],
    });
  });

  it("rejects duplicate leaderboard ids", async () => {
    const dir = await makeTempDir();
    await writeFile(
      path.join(dir, "jumby.config.json"),
      JSON.stringify({
        schemaVersion: 1,
        name: "Dupe Game",
        slug: "dupe-game",
        engine: "custom",
        entry: "dist/index.html",
        sdk: { package: "@jumby/game-sdk", version: "^1.0.0" },
        build: { command: "npm run build", output: "dist" },
        leaderboards: [
          { id: "scores", name: "Scores 1" },
          { id: "scores", name: "Scores 2" },
        ],
      })
    );

    const loaded = await loadConfig(dir);
    expect(loaded.config).toBeUndefined();
    expect(loaded.errors.join("\n")).toContain('Duplicate leaderboard id "scores"');
  });

  it("reports missing config file clearly", async () => {
    const dir = await makeTempDir();
    const loaded = await loadConfig(dir);
    expect(loaded.exists).toBe(false);
    expect(loaded.config).toBeUndefined();
    expect(loaded.errors[0]).toContain("Missing jumby.config.json");
  });

  it("validates splash config and metadata fields (description, category, tags) matching jumby-core", async () => {
    const dir = await makeTempDir();
    await writeFile(
      path.join(dir, "jumby.config.json"),
      JSON.stringify({
        schemaVersion: 1,
        name: "Splash Game",
        slug: "splash-game",
        description: "  An awesome arcade game.  ",
        category: "arcade",
        tags: ["action", "retro", "action"],
        splash: {
          mode: "custom",
          backgroundColor: "#1A2B3C",
          accentColor: "#FF00AA",
          showCover: false,
        },
        engine: "custom",
        entry: "dist/index.html",
        sdk: { package: "@jumby/game-sdk", version: "^1.0.0" },
        build: { command: "npm run build", output: "dist" },
      })
    );

    const loaded = await loadConfig(dir);
    expect(loaded.errors).toEqual([]);
    expect(loaded.config?.description).toBe("An awesome arcade game.");
    expect(loaded.config?.category).toBe("arcade");
    expect(loaded.config?.tags).toEqual(["action", "retro"]);
    expect(loaded.config?.splash).toEqual({
      mode: "custom",
      backgroundColor: "#1a2b3c",
      accentColor: "#ff00aa",
      showCover: false,
    });
  });

  it("rejects invalid splash hex colors, mode, unknown keys, and oversized tags/category", async () => {
    const dir = await makeTempDir();
    await writeFile(
      path.join(dir, "jumby.config.json"),
      JSON.stringify({
        schemaVersion: 1,
        name: "Bad Splash",
        slug: "bad-splash",
        category: "x".repeat(41),
        tags: Array.from({ length: 11 }, (_, i) => `t${i}`),
        splash: {
          mode: "native",
          backgroundColor: "#fff",
          accentColor: "blue",
          extraKey: true,
        },
        engine: "custom",
        entry: "dist/index.html",
        sdk: { package: "@jumby/game-sdk", version: "^1.0.0" },
        build: { command: "npm run build", output: "dist" },
      })
    );

    const loaded = await loadConfig(dir);
    expect(loaded.config).toBeUndefined();
    const joined = loaded.errors.join("\n");
    expect(joined).toContain("splash.mode");
    expect(joined).toContain("splash.backgroundColor");
    expect(joined).toContain("splash.accentColor");
    expect(joined).toContain("category");
    expect(joined).toContain("tags");
  });

  it("validates optional progression field (none | levels) and rejects invalid values", async () => {
    const dir = await makeTempDir();
    const levelsCfg = createDefaultConfig({
      name: "Puzzle Quest",
      progression: "levels",
    });
    await writeConfig(dir, levelsCfg);
    const loadedLevels = await loadConfig(dir);
    expect(loadedLevels.errors).toEqual([]);
    expect(loadedLevels.config?.progression).toBe("levels");

    const noneCfg = createDefaultConfig({
      name: "Endless Arcade",
      progression: "none",
    });
    await writeConfig(dir, noneCfg);
    const loadedNone = await loadConfig(dir);
    expect(loadedNone.errors).toEqual([]);
    expect(loadedNone.config?.progression).toBe("none");

    await writeFile(
      path.join(dir, "jumby.config.json"),
      JSON.stringify({
        schemaVersion: 1,
        name: "Bad Progression",
        slug: "bad-progression",
        progression: "chapters",
        engine: "custom",
        entry: "dist/index.html",
        sdk: { package: "@jumby/game-sdk", version: "^1.0.0" },
        build: { command: "npm run build", output: "dist" },
      })
    );
    const loadedInvalid = await loadConfig(dir);
    expect(loadedInvalid.config).toBeUndefined();
    expect(loadedInvalid.errors.join("\n")).toContain("progression");
  });

  it("reports schema errors for invalid config values", async () => {
    const dir = await makeTempDir();
    await writeFile(
      path.join(dir, "jumby.config.json"),
      JSON.stringify({
        schemaVersion: 2,
        name: "",
        slug: "Invalid Slug!",
        sdk: { package: "wrong-pkg", version: "" },
        build: { command: "", output: "" },
      })
    );

    const loaded = await loadConfig(dir);
    expect(loaded.exists).toBe(true);
    expect(loaded.config).toBeUndefined();
    expect(loaded.errors.length).toBeGreaterThanOrEqual(4);
  });
});
