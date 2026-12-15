import { lstat, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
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
  MAX_ARTIFACT_FILE_COUNT,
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
  strict?: boolean;
  json?: boolean;
  fetchFn?: FetchLike;
  commandRunner?: BuildOptions["commandRunner"];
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
  uploadMode?: "artifacts" | "archive";
  buildId?: string;
  gameId?: string;
  version?: string;
  status?: BuildState;
  releaseId?: string;
  playUrl?: string;
  dashboardUrl?: string;
}

export async function runPublish(
  options: PublishOptions = {}
): Promise<PublishResult> {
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
    throw new CliError("Authentication required to publish.", {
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
      `Publish aborted: validation failed with ${validation.errorCount} error(s).`,
      {
        hint: "Fix the validation errors above and run `jumby publish` again.",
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

  // Collect output files & deterministic archive metadata
  if (!options.json) {
    logInfo(`Packaging ${config.build.output} for upload...`);
  }
  const collected = await collectDirectoryFiles(outputDir);
  const artifact = await createZipArchive(outputDir);

  if (!target) {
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

  // Upload directly to R2 via jumby-core signed URL endpoints
  // Prefer per-file artifact uploads (POST /v1/games/:gameId/artifacts),
  // falling back to ZIP upload (POST /v1/games/:gameId/uploads) if --archive,
  // > 250 files, or API returns 503.
  const fileMap = new Map(
    collected.files.map((f) => [f.relativePath, f.absolutePath])
  );
  const canUseArtifacts =
    !options.archive &&
    collected.files.length <= MAX_ARTIFACT_FILE_COUNT &&
    fileMap.has("index.html");

  let buildId: string;
  let uploadMode: "artifacts" | "archive" = "artifacts";

  if (canUseArtifacts) {
    try {
      if (!options.json) {
        logInfo(
          `Requesting signed R2 artifact URLs for ${collected.files.length} file(s)...`
        );
      }
      const signed = await client.requestArtifactUploads(
        gameId,
        collected.files.map((f) => f.relativePath)
      );
      buildId = signed.buildId;

      if (!options.json) {
        logInfo(
          `Uploading ${signed.uploads.length} artifact file(s) (${formatBytes(artifact.uncompressedBytes)}) directly to R2...`
        );
      }
      for (const target of signed.uploads) {
        const absPath = fileMap.get(target.path);
        if (!absPath) {
          throw new CliError(
            `API requested upload for unknown file "${target.path}".`
          );
        }
        const bytes = await readFile(absPath);
        await client.uploadToSignedUrl(
          target.url,
          bytes,
          contentTypeForPath(target.path),
          signed.headers
        );
      }
    } catch (err) {
      if (err instanceof JumbyApiError && err.status === 503) {
        uploadMode = "archive";
        const zipSigned = await client.requestZipUpload(gameId);
        buildId = zipSigned.buildId;
        if (!options.json) {
          logInfo(
            `Artifact uploads unavailable; uploading archive (${formatBytes(artifact.compressedBytes)}) to R2...`
          );
        }
        await client.uploadToSignedUrl(
          zipSigned.uploadUrl,
          artifact.buffer,
          "application/zip",
          zipSigned.headers
        );
      } else {
        throw err;
      }
    }
  } else {
    uploadMode = "archive";
    if (!options.json) {
      logInfo(`Requesting signed R2 archive upload URL for "${config.slug}"...`);
    }
    const zipSigned = await client.requestZipUpload(gameId);
    buildId = zipSigned.buildId;
    if (!options.json) {
      logInfo(
        `Uploading archive (${formatBytes(artifact.compressedBytes)}) directly to R2...`
      );
    }
    await client.uploadToSignedUrl(
      zipSigned.uploadUrl,
      artifact.buffer,
      "application/zip",
      zipSigned.headers
    );
  }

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
    uploadMode,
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
      `Build ${pc.bold(result.buildId ?? "")} (${uploadMode}) status: ${pc.bold(result.status ?? "uploaded")}`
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
