import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";
import pc from "picocolors";
import { loadConfig, type JumbyConfig } from "../lib/config.js";
import { collectDirectoryFiles } from "../lib/files.js";
import {
  CliError,
  formatBytes,
  logInfo,
  logSuccess,
  printJson,
} from "../lib/output.js";

export interface BuildOptions {
  cwd?: string;
  json?: boolean;
  quiet?: boolean;
  commandRunner?: (
    command: string,
    cwd: string,
    inheritStdio: boolean
  ) => Promise<{ ok: boolean; exitCode: number; stderr?: string }>;
}

export interface BuildResult {
  ok: boolean;
  projectDir: string;
  config: JumbyConfig;
  command: string | null;
  outputDir: string;
  entryPath: string;
  fileCount: number;
  totalBytes: number;
  durationMs: number;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function defaultCommandRunner(
  command: string,
  cwd: string,
  inheritStdio: boolean
): Promise<{ ok: boolean; exitCode: number; stderr?: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      stdio: inheritStdio ? "inherit" : "pipe",
    });

    let stderr = "";
    if (!inheritStdio) {
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
    }

    child.on("error", (err) => {
      resolve({ ok: false, exitCode: 1, stderr: err.message });
    });

    child.on("close", (code) => {
      const exitCode = code ?? 1;
      resolve({
        ok: exitCode === 0,
        exitCode,
        stderr: stderr.trim() || undefined,
      });
    });
  });
}

export async function runBuild(options: BuildOptions = {}): Promise<BuildResult> {
  const projectDir = options.cwd ? path.resolve(options.cwd) : process.cwd();
  const loaded = await loadConfig(projectDir);
  if (!loaded.config) {
    throw new CliError(
      `Invalid or missing jumby.config.json:\n  - ${loaded.errors.join("\n  - ")}`
    );
  }

  const config = loaded.config;
  const command = config.build.command;
  const inheritStdio = !options.json && !options.quiet;
  const runner = options.commandRunner ?? defaultCommandRunner;

  const startedAt = Date.now();
  if (command !== null) {
    if (inheritStdio) {
      logInfo(`Running build: ${pc.dim(command)}`);
    }
    const execResult = await runner(command, projectDir, inheritStdio);
    if (!execResult.ok) {
      throw new CliError(
        `Build command "${command}" failed with exit code ${execResult.exitCode}.${execResult.stderr ? `\n${execResult.stderr}` : ""}`,
        {
          hint: "Fix the build errors above and run `jumby build` again.",
        }
      );
    }
  }
  const durationMs = Date.now() - startedAt;

  const outputDir = path.resolve(projectDir, config.build.output);
  if (!(await pathExists(outputDir))) {
    throw new CliError(
      `Build completed but output directory "${config.build.output}" was not found.`,
      {
        hint: "Update \"build.output\" in jumby.config.json or ensure that directory exists.",
      }
    );
  }

  const entryPath = path.resolve(projectDir, config.entry);
  if (!(await pathExists(entryPath))) {
    throw new CliError(
      `Build completed but entry file "${config.entry}" was not found.`,
      {
        hint: `Update "entry" in jumby.config.json to point to your built HTML entry file.`,
      }
    );
  }

  const collected = await collectDirectoryFiles(outputDir);
  const result: BuildResult = {
    ok: true,
    projectDir,
    config,
    command,
    outputDir,
    entryPath,
    fileCount: collected.files.length,
    totalBytes: collected.totalBytes,
    durationMs,
  };

  if (options.json) {
    printJson(result);
  } else if (!options.quiet) {
    logSuccess(
      `Build succeeded in ${(durationMs / 1000).toFixed(2)}s (${collected.files.length} files, ${formatBytes(collected.totalBytes)}) -> ${config.build.output}`
    );
  }

  return result;
}
