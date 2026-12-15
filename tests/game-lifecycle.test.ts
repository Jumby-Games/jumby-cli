import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProgram } from "../src/cli.js";
import { runDelete, runUnpublish } from "../src/commands/game-lifecycle.js";
import type { FetchLike } from "../src/lib/api-client.js";
import { createDefaultConfig, writeConfig } from "../src/lib/config.js";

const apiUrl = "https://api.test.jumby.gg";
const config = createDefaultConfig({ name: "My Game" });
const fetchFn = vi.fn<FetchLike>();
let projectDir: string;

function setInput(isTTY: boolean): PassThrough {
  const input = Object.assign(new PassThrough(), { isTTY });
  vi.spyOn(process, "stdin", "get").mockReturnValue(
    input as unknown as typeof process.stdin
  );
  return input;
}

beforeEach(async () => {
  projectDir = await mkdtemp(path.join(os.tmpdir(), "jumby-cli-lifecycle-"));
  vi.stubEnv("JUMBY_CONFIG_DIR", projectDir);
  vi.stubEnv("JUMBY_TOKEN", "test-token");
  vi.stubEnv("JUMBY_API_KEY", undefined);
  vi.stubEnv("JUMBY_API_URL", apiUrl);
  fetchFn.mockReset().mockImplementation(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchFn);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(projectDir, { recursive: true, force: true });
});

async function runCli(...args: string[]): Promise<void> {
  await createProgram().parseAsync(args, { from: "user" });
}

describe("jumby unpublish and delete", () => {
  it.each([
    ["unpublish", "POST", "/unpublish"],
    ["delete", "DELETE", ""],
  ])("reads gameId from config for %s without rewriting it", async (command, method, suffix) => {
    const configPath = await writeConfig(projectDir, { ...config, gameId: "configured-id" });
    const before = await readFile(configPath, "utf8");
    vi.spyOn(process, "cwd").mockReturnValue(projectDir);

    await runCli(command, ...(command === "delete" ? ["--yes"] : []));

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith(
      `${apiUrl}/v1/games/configured-id${suffix}`,
      expect.objectContaining({
        method,
        headers: expect.objectContaining({ Authorization: "Bearer test-token" }),
      })
    );
    expect(await readFile(configPath, "utf8")).toBe(before);
  });

  it("uses a positional override instead of the configured ID and encodes it", async () => {
    await writeConfig(projectDir, { ...config, gameId: "configured-id" });
    vi.spyOn(process, "cwd").mockReturnValue(projectDir);

    await runCli("unpublish", "other/id");

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith(
      `${apiUrl}/v1/games/other%2Fid/unpublish`,
      expect.objectContaining({ method: "POST" })
    );
  });

  it("uses --game-id and --api-url without a project, and --yes without a TTY", async () => {
    vi.spyOn(process, "cwd").mockReturnValue(projectDir);
    setInput(false);

    await runCli("delete", "positional-id", "--game-id", "flag-id", "--api-url", "https://override.example", "--yes");

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith(
      "https://override.example/v1/games/flag-id",
      expect.objectContaining({ method: "DELETE" })
    );
  });

  it.each([
    ["yes\n", true],
    ["\n", false],
    ["no\n", false],
    ["", false],
  ])("only deletes on explicit confirmation (answer %j)", async (answer, deletes) => {
    setInput(true).end(answer);

    await runCli("delete", "confirmed-id");

    expect(fetchFn).toHaveBeenCalledTimes(deletes ? 1 : 0);
    if (deletes) {
      expect(fetchFn).toHaveBeenCalledWith(
        `${apiUrl}/v1/games/confirmed-id`,
        expect.objectContaining({ method: "DELETE" })
      );
    }
  });

  it("requires --yes when delete cannot prompt", async () => {
    setInput(false);

    await expect(runDelete({ gameId: "explicit-id" })).rejects.toMatchObject({
      hint: "Pass --yes to confirm deletion.",
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("reports a missing configured gameId without calling the API", async () => {
    await writeConfig(projectDir, config);

    await expect(runUnpublish({ cwd: projectDir })).rejects.toThrow("No gameId set");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("requires authentication before making a request", async () => {
    vi.stubEnv("JUMBY_TOKEN", undefined);

    await expect(runUnpublish({ gameId: "explicit-id" })).rejects.toThrow(
      "Authentication required to unpublish."
    );
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("surfaces API errors", async () => {
    fetchFn.mockResolvedValueOnce(Response.json({ error: "Game not found" }, { status: 404 }));

    await expect(runDelete({ gameId: "missing-id", yes: true })).rejects.toMatchObject({
      message: "Game not found",
      status: 404,
    });
  });
});
