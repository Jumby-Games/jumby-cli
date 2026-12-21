import { lstat, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import pc from "picocolors";
import {
  contentTypeForPath,
  JumbyApiClient,
  JumbyApiError,
  type BuildState,
  type FetchLike,
  type GameMetadataPatch,
} from "../lib/api-client.js";
import { resolveAuth } from "../lib/auth.js";
import { loadConfig, writeConfig } from "../lib/config.js";
import {
  DEFAULT_PLAY_BASE_URL,
  DEFAULT_SHELL_ORIGIN,
  STATIC_GAME_ID_SCRIPT,
} from "../lib/constants.js";
import { collectDirectoryFiles, createZipArchive } from "../lib/files.js";
import {
  CliError,
  formatBytes,
  logInfo,
  logSuccess,
  printJson,
} from "../lib/output.js";
import { renderStaticGameId } from "../lib/templates.js";
import { runBuild, type BuildOptions } from "./build.js";
import { runValidate, type ValidationReport } from "./validate.js";

export interface PublishOptions {
  cwd?: string;
  apiUrl?: string;
  version?: string;
  skipBuild?: boolean;
  dryRun?: boolean;
  draft?: boolean;
  archive?: boolean;
  yes?: boolean;
  strict?: boolean;
  json?: boolean;
  fetchFn?: FetchLike;
  commandRunner?: BuildOptions["commandRunner"];
}

export type PlaytestOptions = Pick<PublishOptions,
  "cwd" | "apiUrl" | "skipBuild" | "strict" | "json" | "fetchFn" | "commandRunner"
>;

export interface PlaytestResult {
  gameId: string;
  buildId: string;
  status: "preview";
  playtestId: string;
  playtestUrl: string;
  expiresAt: string;
}

export interface PublishResult {
  dryRun: boolean;
  slug: string;
  name: string;
  checksumSha256: string;
  compressedBytes: number;
  uncompressedBytes: number;
  fileCount: number;
  validation: ValidationReport;
  uploadMode?: "artifacts";
  buildId?: string;
  gameId?: string;
  version?: string;
  status?: BuildState;
  releaseId?: string;
  playUrl?: string;
  dashboardUrl?: string;
}

export function runPublish(
  options: PublishOptions = {}
): Promise<PublishResult> {
  return runUpload("publish", options);
}

export function runPlaytest(options: PlaytestOptions = {}): Promise<PlaytestResult> {
  return runUpload("playtest", options);
}

function confirmFirstPublish(slug: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    throw new CliError("First publish requires confirmation; pass --yes in a non-interactive terminal.");
  }
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => {
    rl.once("close", () => resolve(false));
    rl.question(`Publish "${slug}" publicly? [y/N] `, (answer) => {
      resolve(/^(y|yes)$/i.test(answer.trim()));
      rl.close();
    });
  });
}

async function runUpload(mode: "publish", options: PublishOptions): Promise<PublishResult>;
async function runUpload(mode: "playtest", options: PlaytestOptions): Promise<PlaytestResult>;
async function runUpload(
  mode: "publish" | "playtest",
  options: PublishOptions
): Promise<PublishResult | PlaytestResult> {
  if (options.archive) {
    throw new CliError("The --archive option is no longer supported: Jumby only serves per-file artifacts.", {
      hint: "Remove --archive and make sure your build has a root index.html and at most 250 files.",
    });
  }
  const action = mode === "playtest" ? "Playtest" : "Publish";
  const playtestOrigin = mode === "playtest"
    ? new URL(process.env.JUMBY_WEB_ORIGIN || DEFAULT_SHELL_ORIGIN)
    : undefined;
  const projectDir = options.cwd ? path.resolve(options.cwd) : process.cwd();
  const loaded = await loadConfig(projectDir);
  if (!loaded.config) {
    throw new CliError(
      `Invalid or missing jumby.config.json:\n  - ${loaded.errors.join("\n  - ")}`
    );
  }
  const config = loaded.config;

  const auth = options.dryRun
    ? null
    : await resolveAuth({ apiUrl: options.apiUrl });

  if (!options.dryRun && !auth) {
    throw new CliError(`Authentication required to ${mode}.`, {
      hint: "Run `jumby login` or set the JUMBY_TOKEN environment variable.",
    });
  }

  const target = auth ? {
    client: new JumbyApiClient({
      apiUrl: auth.apiUrl,
      token: auth.token,
      fetchFn: options.fetchFn,
    }),
    gameId: config.gameId,
  } : undefined;

  if (target && mode === "publish" && !options.draft && !options.yes) {
    const firstPublish = !target.gameId || !(await target.client.getGame(target.gameId)).publishedAt;
    if (firstPublish && !(await confirmFirstPublish(config.slug))) {
      throw new CliError("Publish cancelled.");
    }
  }

  if (target && !target.gameId) {
    if (!options.json) {
      logInfo(`Creating game record "${config.slug}" on Jumby...`);
    }
    const created = await target.client.createGame({
      name: config.name,
      slug: config.slug,
    });
    await writeConfig(projectDir, { ...config, gameId: created.id });
    target.gameId = created.id;
  }

  // Build (unless skipped)
  if (!options.skipBuild) {
    await runBuild({
      cwd: projectDir,
      quiet: Boolean(options.json),
      commandRunner: options.commandRunner,
    });
  }

  // Local validation (mandatory in v1)
  const validation = await runValidate({
    cwd: projectDir,
    strict: options.strict,
    quiet: Boolean(options.json),
  });

  if (!validation.valid) {
    if (options.json) {
      printJson({
        ok: false,
        stage: "validate",
        validation,
      });
    }
    throw new CliError(
      `${action} aborted: validation failed with ${validation.errorCount} error(s).`,
      {
        hint: `Fix the validation errors above and run \`jumby ${mode}\` again.`,
      }
    );
  }

  const outputDir = path.resolve(projectDir, config.build.output);
  if (config.build.command === null && target?.gameId) {
    const idScript = path.join(outputDir, STATIC_GAME_ID_SCRIPT);
    const stat = await lstat(idScript).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "ENOENT") throw err;
    });
    if (stat?.isFile()) {
      await writeFile(idScript, renderStaticGameId(target.gameId));
    }
  }

  if (!target) {
    const artifact = await createZipArchive(outputDir);
    const dryResult: PublishResult = {
      dryRun: true,
      slug: config.slug,
      name: config.name,
      checksumSha256: artifact.checksumSha256,
      compressedBytes: artifact.compressedBytes,
      uncompressedBytes: artifact.uncompressedBytes,
      fileCount: artifact.fileCount,
      validation,
    };

    if (options.json) {
      printJson(dryResult);
    } else {
      logSuccess(
        `Dry run complete: ${artifact.fileCount} files (${formatBytes(artifact.compressedBytes)} zip, sha256:${artifact.checksumSha256.slice(0, 12)})`
      );
    }
    return dryResult;
  }

  const { client, gameId } = target;
  if (!gameId) {
    throw new CliError("No game ID available for upload.");
  }

  // Sync optional game metadata (description, category, tags, splash) via PATCH /v1/games/:gameId
  const metadataPatch: GameMetadataPatch = {};
  if (config.description !== undefined) {
    metadataPatch.description = config.description;
  }
  if (config.category !== undefined) {
    metadataPatch.category = config.category;
  }
  if (config.tags !== undefined) {
    metadataPatch.tags = config.tags;
  }
  if (config.splash !== undefined) {
    metadataPatch.splash = config.splash;
  }
  if (Object.keys(metadataPatch).length > 0) {
    if (!options.json) {
      logInfo("Updating game metadata on Jumby...");
    }
    await client.updateGameMetadata(gameId, metadataPatch);
  }

  // Upload configured cover image via PUT /v1/games/:gameId/cover if present
  if (config.assets?.cover) {
    const coverPath = path.resolve(projectDir, config.assets.cover);
    const coverBytes = await readFile(coverPath);
    if (!options.json) {
      logInfo(`Uploading cover image "${config.assets.cover}"...`);
    }
    try {
      await client.uploadGameCover(
        gameId,
        coverBytes,
        contentTypeForPath(config.assets.cover)
      );
    } catch (err) {
      if (!(err instanceof JumbyApiError && err.status === 503)) {
        throw err;
      }
    }
  }

  const collected = await collectDirectoryFiles(outputDir);
  const fileMap = new Map(
    collected.files.map((f) => [f.relativePath, f.absolutePath])
  );

  let buildId: string;
  try {
    if (!options.json) {
      logInfo(`Requesting signed R2 artifact URLs for ${collected.files.length} file(s)...`);
    }
    const signed = await client.requestArtifactUploads(gameId, [...fileMap.keys()]);
    buildId = signed.buildId;
    if (!options.json) {
      logInfo(
        `Uploading ${signed.uploads.length} artifact file(s) (${formatBytes(collected.totalBytes)}) directly to R2...`
      );
    }
    for (const upload of signed.uploads) {
      const absPath = fileMap.get(upload.path);
      if (!absPath) {
        throw new CliError(
          `API requested upload for unknown file "${upload.path}".`
        );
      }
      await client.uploadToSignedUrl(
        upload.url,
        await readFile(absPath),
        contentTypeForPath(upload.path),
        signed.headers
      );
    }
  } catch (err) {
    if (err instanceof JumbyApiError && err.status === 503) {
      throw new CliError("Artifact uploads are temporarily unavailable (HTTP 503). Try again later.");
    }
    throw err;
  }

  if (playtestOrigin) {
    const { build, playtest } = await client.createPlaytest(gameId, buildId);
    const result: PlaytestResult = {
      gameId,
      buildId: build.id,
      status: "preview",
      playtestId: playtest.id,
      playtestUrl: new URL(`/playtest/${encodeURIComponent(playtest.token)}`, playtestOrigin).href,
      expiresAt: playtest.expiresAt,
    };
    if (!options.json) {
      logSuccess(`Private playtest URL: ${pc.underline(result.playtestUrl)}`);
      logInfo(`Expires: ${result.expiresAt}`);
    } else {
      printJson(result);
    }
    return result;
  }
  const artifact = await createZipArchive(outputDir);

  // Register build & advance build states (uploaded -> validating -> published)
  if (!options.json) {
    logInfo("Registering build and updating release state...");
  }

  let buildRecord = await client.registerBuild(gameId, buildId);
  if (buildRecord.status === "uploaded") {
    buildRecord = await client.advanceBuild(buildId, "validating");
  }
  if (!options.draft && buildRecord.status === "validating") {
    buildRecord = await client.advanceBuild(buildId, "published");
  }

  if (buildRecord.status === "failed") {
    throw new CliError(`Build ${buildId} failed processing.`);
  }

  const playUrl =
    buildRecord.playUrl ??
    (buildRecord.status === "published"
      ? `${DEFAULT_PLAY_BASE_URL}/${config.slug}`
      : undefined);

  const result: PublishResult = {
    dryRun: false,
    slug: config.slug,
    name: config.name,
    checksumSha256: artifact.checksumSha256,
    compressedBytes: artifact.compressedBytes,
    uncompressedBytes: artifact.uncompressedBytes,
    fileCount: artifact.fileCount,
    validation,
    uploadMode: "artifacts",
    buildId: buildRecord.id || buildId,
    gameId: buildRecord.gameId || gameId,
    version: options.version ?? buildRecord.version,
    status: buildRecord.status,
    releaseId: buildRecord.releaseId,
    playUrl,
    dashboardUrl: buildRecord.dashboardUrl,
  };

  if (options.json) {
    printJson(result);
  } else {
    logSuccess(
      `Build ${pc.bold(result.buildId ?? "")} (artifacts) status: ${pc.bold(result.status ?? "uploaded")}`
    );
    if (result.playUrl) {
      logSuccess(`Play URL: ${pc.underline(result.playUrl)}`);
    }
    if (result.dashboardUrl) {
      logInfo(`Studio: ${pc.underline(result.dashboardUrl)}`);
    }
  }

  return result;
}
