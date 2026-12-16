import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProgram } from "../src/cli.js";
import type { FetchLike } from "../src/lib/api-client.js";
import { saveStoredCredentials } from "../src/lib/auth.js";

const apiUrl = "https://api.example.test";
const summary = {
  slug: "game-validation",
  title: "Validate a game",
  description: "Check configuration and assets.",
  whenToUse: "Before publishing.",
  referencedFiles: ["guides/player funnel.md", "checklist.md"],
};
const markdown = "---\nname: game-validation\n---\n\n# Validate a game\n";
const fetchFn = vi.fn<FetchLike>();
let configDir: string;

beforeEach(async () => {
  configDir = await mkdtemp(path.join(os.tmpdir(), "jumby-cli-skills-"));
  vi.stubEnv("JUMBY_CONFIG_DIR", configDir);
  vi.stubEnv("JUMBY_API_URL", `${apiUrl}/`);
  vi.stubEnv("JUMBY_TOKEN", undefined);
  vi.stubEnv("JUMBY_API_KEY", undefined);
  fetchFn.mockReset();
  vi.stubGlobal("fetch", fetchFn);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(configDir, { recursive: true, force: true });
});

async function runCli(...args: string[]): Promise<void> {
  await createProgram().parseAsync(["skills", ...args], { from: "user" });
}

describe("jumby skills", () => {
  it("lists skill metadata without logging in", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    fetchFn.mockResolvedValueOnce(Response.json({ skills: [summary] }));

    await runCli("list");

    expect(fetchFn).toHaveBeenCalledWith(
      `${apiUrl}/v1/skills`,
      expect.objectContaining({ method: "GET" })
    );
    expect(fetchFn.mock.calls[0]?.[1]?.headers).not.toHaveProperty("Authorization");
    expect(log).toHaveBeenCalledWith(expect.stringContaining([
      summary.title,
      `  ${summary.description}`,
      `  When to use: ${summary.whenToUse}`,
      `  Referenced files: ${summary.referencedFiles.join(", ")}`,
    ].join("\n")));
    expect(log).toHaveBeenCalledWith(expect.stringContaining(summary.slug));
  });

  it("falls back to the production API when there is no override or saved URL", async () => {
    vi.stubEnv("JUMBY_API_URL", undefined);
    vi.spyOn(console, "log").mockImplementation(() => {});
    fetchFn.mockResolvedValueOnce(Response.json({ skills: [summary] }));

    await runCli("list");

    expect(fetchFn).toHaveBeenCalledWith(
      "https://api.jumby.games/v1/skills",
      expect.objectContaining({ method: "GET" })
    );
  });

  it("outputs the complete list as JSON and uses the saved API URL without its token", async () => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.stubEnv("JUMBY_API_URL", undefined);
    await saveStoredCredentials({
      apiUrl: "https://saved.example.test",
      token: "test-token",
      savedAt: "2026-01-01T00:00:00.000Z",
    });
    const result = { skills: [summary] };
    fetchFn.mockResolvedValueOnce(Response.json(result));

    await runCli("list", "--json");

    expect(fetchFn).toHaveBeenCalledWith(
      "https://saved.example.test/v1/skills",
      expect.objectContaining({ method: "GET" })
    );
    expect(fetchFn.mock.calls[0]?.[1]?.headers).not.toHaveProperty("Authorization");
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(`${JSON.stringify(result, null, 2)}\n`);
  });

  it("prints the unmodified Markdown without requesting files by default", async () => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    fetchFn.mockResolvedValueOnce(Response.json({ skill: { ...summary, markdown, files: [] } }));

    await runCli("read", summary.slug);

    expect(fetchFn).toHaveBeenCalledWith(
      `${apiUrl}/v1/skills/${summary.slug}`,
      expect.objectContaining({ method: "GET" })
    );
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(markdown);
  });

  it("prints requested files with path labels and encodes the files query", async () => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const files = summary.referencedFiles.map((path) => ({ path, markdown: `# ${path}\n` }));
    fetchFn.mockResolvedValueOnce(Response.json({ skill: { ...summary, markdown, files } }));

    await runCli("read", summary.slug, ...summary.referencedFiles, "--api-url", "https://override.example.test");

    expect(fetchFn).toHaveBeenCalledWith(
      `https://override.example.test/v1/skills/${summary.slug}?files=guides%2Fplayer+funnel.md%2Cchecklist.md`,
      expect.objectContaining({ method: "GET" })
    );
    expect(write.mock.calls.map(([chunk]) => chunk).join("")).toBe(
      markdown +
      "\n\n---\n\n## Referenced file: guides/player funnel.md\n\n# guides/player funnel.md\n" +
      "\n\n---\n\n## Referenced file: checklist.md\n\n# checklist.md\n"
    );
  });

  it("outputs the complete skill and requested file as JSON", async () => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const result = {
      skill: { ...summary, markdown, files: [{ path: "checklist.md", markdown: "# Checklist\n" }] },
    };
    fetchFn.mockResolvedValueOnce(Response.json(result));

    await runCli("read", summary.slug, "checklist.md", "--json");

    expect(fetchFn).toHaveBeenCalledWith(
      `${apiUrl}/v1/skills/${summary.slug}?file=checklist.md`,
      expect.objectContaining({ method: "GET" })
    );
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(`${JSON.stringify(result, null, 2)}\n`);
  });

  it.each([
    [["missing/skill"], 'Unknown skill "missing/skill". Valid skills: game-validation.', "missing%2Fskill"],
    [[summary.slug, "missing.md"], 'Unknown referenced file "missing.md". Valid files: checklist.md.', "game-validation?file=missing.md"],
  ])("surfaces API 404 guidance for %j", async (args, error, route) => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    fetchFn.mockResolvedValueOnce(Response.json({ error }, { status: 404 }));

    await expect(runCli("read", ...args)).rejects.toMatchObject({ message: error, status: 404 });

    expect(fetchFn).toHaveBeenCalledWith(
      `${apiUrl}/v1/skills/${route}`,
      expect.objectContaining({ method: "GET" })
    );
    expect(write).not.toHaveBeenCalled();
  });
});
