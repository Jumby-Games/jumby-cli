import path from "node:path";
import pc from "picocolors";
import {
  JumbyApiClient,
  type BuildState,
  type FetchLike,
} from "../lib/api-client.js";
import { resolveAuth } from "../lib/auth.js";
import { loadConfig } from "../lib/config.js";
import { DEFAULT_PLAY_BASE_URL } from "../lib/constants.js";
import { createZipArchive } from "../lib/files.js";
import {
  CliError,
  formatBytes,
  logInfo,
  logSuccess,
  printJson,
} from "../lib/output.js";
import { runBuild, type BuildOptions } from "./build.js";
import { runValidate, type ValidationReport } from "./validate.js";

export interface PublishOptions {
  cwd?: string;
  apiUrl?: string;
  version?: string;
  skipBuild?: boolean;
  dryRun?: boolean;
  draft?: boolean;
  strict?: boolean;
  wait?: boolean;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  json?: boolean;
  fetchFn?: FetchLike;
  commandRunner?: BuildOptions["commandRunner"];
  sleepFn?: (ms: number) => Promise<void>;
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
  buildId?: string;
  gameId?: string;
  version?: string;
  status?: BuildState;
  releaseId?: string;
  playUrl?: string;
  dashboardUrl?: string;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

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

  // Step 1: Build (unless skipped)
  if (!options.skipBuild) {
    await runBuild({
      cwd: projectDir,
      quiet: Boolean(options.json),
      commandRunner: options.commandRunner,
    });
  }

  // Step 2: Local validation (mandatory in v1)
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

  // Step 3: Package build output into deterministic ZIP
  const outputDir = path.resolve(projectDir, config.build.output);
  if (!options.json) {
    logInfo(`Packaging ${config.build.output} into upload archive...`);
  }
  const artifact = await createZipArchive(outputDir);

  if (options.dryRun) {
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

  // Step 4: Signed R2 upload flow via Jumby API
  const client = new JumbyApiClient({
    apiUrl: auth!.apiUrl,
    token: auth!.token,
    fetchFn: options.fetchFn,
  });

  if (!options.json) {
    logInfo(`Requesting signed R2 upload URL for "${config.slug}"...`);
  }

  const uploadInit = await client.createBuildUpload(config.slug, {
    name: config.name,
    slug: config.slug,
    gameId: config.gameId,
    version: options.version,
    checksumSha256: artifact.checksumSha256,
    sizeBytes: artifact.compressedBytes,
    uncompressedBytes: artifact.uncompressedBytes,
    fileCount: artifact.fileCount,
    config,
  });

  if (!options.json) {
    logInfo(
      `Uploading archive (${formatBytes(artifact.compressedBytes)}) directly to R2...`
    );
  }

  await client.uploadArtifactToR2(
    uploadInit.uploadUrl,
    artifact.buffer,
    uploadInit.uploadHeaders,
    uploadInit.uploadMethod ?? "PUT"
  );

  if (!options.json) {
    logInfo("Finalizing build and creating release...");
  }

  let buildStatus = await client.completeBuildUpload(
    config.slug,
    uploadInit.buildId,
    {
      checksumSha256: artifact.checksumSha256,
      sizeBytes: artifact.compressedBytes,
      fileCount: artifact.fileCount,
      publish: !options.draft,
      validationReport: {
        valid: validation.valid,
        errorCount: validation.errorCount,
        warningCount: validation.warningCount,
        issues: validation.issues.map((i) => ({
          code: i.code,
          severity: i.severity,
          message: i.message,
        })),
      },
    }
  );

  const shouldWait = options.wait !== false;
  if (
    shouldWait &&
    (buildStatus.status === "uploaded" || buildStatus.status === "validating")
  ) {
    const sleep = options.sleepFn ?? defaultSleep;
    const pollInterval = options.pollIntervalMs ?? 2000;
    const pollTimeout = options.pollTimeoutMs ?? 120000;
    const deadline = Date.now() + pollTimeout;

    while (
      Date.now() < deadline &&
      (buildStatus.status === "uploaded" || buildStatus.status === "validating")
    ) {
      await sleep(pollInterval);
      buildStatus = await client.getBuildStatus(
        config.slug,
        uploadInit.buildId
      );
    }
  }

  if (buildStatus.status === "failed") {
    const reasons = buildStatus.errors?.length
      ? `\n  - ${buildStatus.errors.join("\n  - ")}`
      : "";
    throw new CliError(`Build ${uploadInit.buildId} failed processing.${reasons}`);
  }

  const playUrl =
    buildStatus.playUrl ??
    (buildStatus.status === "published"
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
    buildId: buildStatus.buildId || uploadInit.buildId,
    gameId: buildStatus.gameId || uploadInit.gameId,
    version: buildStatus.version || uploadInit.version,
    status: buildStatus.status,
    releaseId: buildStatus.releaseId,
    playUrl,
    dashboardUrl: buildStatus.dashboardUrl,
  };

  if (options.json) {
    printJson(result);
  } else {
    logSuccess(
      `Build ${pc.bold(result.buildId ?? "")} (${result.version ?? "latest"}) status: ${pc.bold(result.status ?? "uploaded")}`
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
