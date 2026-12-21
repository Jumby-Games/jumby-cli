import { access, readFile, stat } from "node:fs/promises";
import path from "node:path";
import pc from "picocolors";
import {
  DEFAULT_MAX_BUNDLE_SIZE_BYTES,
  MAX_ARTIFACT_FILE_COUNT,
  MAX_COVER_SIZE_BYTES,
  MAX_SINGLE_FILE_SIZE_BYTES,
  PLATFORM_MAX_BUNDLE_SIZE_BYTES,
  SDK_MAJOR_VERSION,
  SDK_PACKAGE_NAME,
} from "../lib/constants.js";
import { loadConfig, type JumbyConfig } from "../lib/config.js";
import { collectDirectoryFiles } from "../lib/files.js";
import {
  formatBytes,
  logError,
  logSuccess,
  logWarn,
  printJson,
} from "../lib/output.js";

export type ValidationSeverity = "error" | "warning";

export interface ValidationIssue {
  code: string;
  severity: ValidationSeverity;
  message: string;
  hint?: string;
}

export interface ValidationReport {
  valid: boolean;
  projectDir: string;
  errorCount: number;
  warningCount: number;
  config?: JumbyConfig;
  stats?: {
    fileCount: number;
    totalBytes: number;
    maxBundleSizeBytes: number;
  };
  issues: ValidationIssue[];
}

export interface ValidateOptions {
  cwd?: string;
  strict?: boolean;
  skipBuildCheck?: boolean;
  json?: boolean;
  quiet?: boolean;
}

const FORBIDDEN_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /(^|\/)\.env($|\.)/i, label: "environment file (.env)" },
  { pattern: /(^|\/)\.git(\/|$)/i, label: ".git directory" },
  { pattern: /(^|\/)node_modules(\/|$)/i, label: "node_modules directory" },
  { pattern: /\.(pem|key|p12|pfx)$/i, label: "private key or certificate" },
  {
    pattern: /\.(exe|dll|so|dylib|bat|cmd|sh)$/i,
    label: "executable binary/script",
  },
];

const SUPPORTED_IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

export function isValidArtifactPath(relativePath: string): boolean {
  return (
    relativePath.length > 0 &&
    relativePath.length <= 240 &&
    relativePath
      .split("/")
      .every((part) => /^[A-Za-z0-9_@-][A-Za-z0-9_.@-]*$/.test(part))
  );
}

export function isV1SdkVersionRange(versionRange: string): boolean {
  const trimmed = versionRange.trim();
  if (
    trimmed.startsWith("workspace:") ||
    trimmed.startsWith("file:") ||
    trimmed.startsWith("link:") ||
    trimmed.startsWith("github:") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed === "latest"
  ) {
    return true;
  }
  const match = trimmed.match(/(\d+)\.\d+\.\d+/);
  if (!match) {
    return trimmed === String(SDK_MAJOR_VERSION) || trimmed.startsWith(`${SDK_MAJOR_VERSION}.`);
  }
  return Number(match[1]) === SDK_MAJOR_VERSION;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

interface PackageJsonShape {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const sdkObject = String.raw`\b(?:jumby|sdk|(?:window\s*\.\s*)?JumbySDK)\b`;
const sdk = String.raw`${sdkObject}\s*\.\s*`;
const initializeCall = new RegExp(String.raw`${sdk}initialize\s*\(`);
const lifecycleCall = new RegExp(
  String.raw`${sdk}(?:ready|start|pause|resume|over|restart|loadingStart|loadingProgress|loadingFinished|report)\s*\(`
);
const levelMethod = String.raw`\s*\.\s*(?:configure|current|get|start|complete|fail|unlock|getStreak|saveCheckpoint|clearCheckpoint|unlockHint|skip)\s*\(`;
const directLevelsCall = new RegExp(`${sdk}levels${levelMethod}`);
const levelsBinding = new RegExp(
  String.raw`\b(?:const|let|var)\s+(?:([\w$]+)\s*=\s*${sdk}levels\b|\{[^{}]*\blevels\b(?:\s*:\s*([\w$]+))?[^{}]*\}\s*=\s*${sdkObject})`,
  "g"
);

async function inspectSdkIntegration(
  scanDir: string,
  sourceOnly: boolean
): Promise<{
  hasSdkImport: boolean;
  hasInitializeCall: boolean;
  hasLifecycleCall: boolean;
  hasShellHooks: boolean;
  hasLevelsCall: boolean;
}> {
  let hasSdkImport = false;
  let hasShellHooks = false;
  const sources: string[] = [];

  if (await pathExists(scanDir)) {
    const collected = await collectDirectoryFiles(scanDir);
    for (const file of collected.files) {
      const ext = path.extname(file.relativePath).toLowerCase();
      const isHtml = ext === ".html" || ext === ".htm";
      if (!isHtml && !(sourceOnly ? SOURCE_EXTENSIONS.has(ext) : ext === ".js" || ext === ".mjs")) {
        continue;
      }
      const content = await readFile(file.absolutePath, "utf8");
      if (isHtml) {
        for (const [, script] of content
          .replace(/<!--[\s\S]*?-->/g, "")
          .matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
          if (script) sources.push(script);
        }
      } else {
        sources.push(content);
      }
      if (
        content.includes(SDK_PACKAGE_NAME) ||
        /\bnew\s+Jumby\s*\(/.test(content) ||
        /\bwindow\.JumbySDK\b/.test(content)
      ) {
        hasSdkImport = true;
      }
      if (
        /\.on\s*\(\s*["']game\.(pause|resume|audioMute)["']/.test(content) ||
        /["']game\.audioMute["']/.test(content)
      ) {
        hasShellHooks = true;
      }
    }
  }

  const code = sources.map((source) =>
    source.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/[^\r\n]*/g, " ")
  ).join("\n");
  const hasInitializeCall = initializeCall.test(code);
  return {
    hasSdkImport: hasSdkImport || (!sourceOnly && hasInitializeCall),
    hasInitializeCall,
    hasLifecycleCall: lifecycleCall.test(code),
    hasShellHooks,
    hasLevelsCall: directLevelsCall.test(code) ||
      Array.from(code.matchAll(levelsBinding)).some(([, assigned, renamed]) => {
        const binding = (assigned ?? renamed ?? "levels").replaceAll("$", "\\$");
        return new RegExp(String.raw`(?:^|[^\w$])${binding}${levelMethod}`).test(code);
      }),
  };
}

export async function runValidate(
  options: ValidateOptions = {}
): Promise<ValidationReport> {
  const projectDir = options.cwd ? path.resolve(options.cwd) : process.cwd();
  const issues: ValidationIssue[] = [];

  const loaded = await loadConfig(projectDir);
  if (!loaded.exists) {
    issues.push({
      code: "CONFIG_MISSING",
      severity: "error",
      message: loaded.errors[0] ?? "Missing jumby.config.json",
      hint: "Run `jumby init` to generate jumby.config.json.",
    });
  } else if (!loaded.config) {
    for (const err of loaded.errors) {
      issues.push({
        code: "CONFIG_INVALID",
        severity: "error",
        message: `jumby.config.json: ${err}`,
        hint: "Fix the configuration field in jumby.config.json.",
      });
    }
  }

  const config = loaded.config;
  if (config && !isV1SdkVersionRange(config.sdk.version)) {
    issues.push({
      code: "SDK_VERSION_OUTDATED",
      severity: "warning",
      message: `jumby.config.json specifies sdk.version "${config.sdk.version}", which is outside v${SDK_MAJOR_VERSION}.`,
      hint: `Update sdk.version to "^${SDK_MAJOR_VERSION}.0.0" for the v${SDK_MAJOR_VERSION} protocol.`,
    });
  }

  // Check package.json & @jumby/game-sdk dependency
  const pkgPath = path.join(projectDir, "package.json");
  if (config?.build.command === null) {
    // Static projects load the SDK in the browser; inspect their integration below.
  } else if (!(await pathExists(pkgPath))) {
    issues.push({
      code: "PACKAGE_JSON_MISSING",
      severity: "error",
      message: "Missing package.json in project root.",
      hint: "Run `jumby init` to create a valid Jumby project.",
    });
  } else {
    try {
      const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as PackageJsonShape;
      const depVersion = pkg.dependencies?.[SDK_PACKAGE_NAME];
      const devDepVersion = pkg.devDependencies?.[SDK_PACKAGE_NAME];

      if (!depVersion && !devDepVersion) {
        issues.push({
          code: "SDK_DEPENDENCY_MISSING",
          severity: "error",
          message: `Required dependency "${SDK_PACKAGE_NAME}" is missing from package.json.`,
          hint: `Run \`npm install ${SDK_PACKAGE_NAME}\` and wire up initialization in your game.`,
        });
      } else {
        if (!depVersion && devDepVersion) {
          issues.push({
            code: "SDK_IN_DEV_DEPENDENCIES",
            severity: "warning",
            message: `"${SDK_PACKAGE_NAME}" is listed under devDependencies instead of dependencies.`,
            hint: `Move "${SDK_PACKAGE_NAME}" to "dependencies" in package.json.`,
          });
        }
        const declared = depVersion ?? devDepVersion ?? "";
        if (declared && !isV1SdkVersionRange(declared)) {
          issues.push({
            code: "SDK_VERSION_OUTDATED",
            severity: "warning",
            message: `package.json declares "${SDK_PACKAGE_NAME}": "${declared}", expected v${SDK_MAJOR_VERSION} (^${SDK_MAJOR_VERSION}.0.0).`,
            hint: `Upgrade "${SDK_PACKAGE_NAME}" to "^${SDK_MAJOR_VERSION}.0.0".`,
          });
        }
      }
    } catch (err) {
      issues.push({
        code: "PACKAGE_JSON_INVALID",
        severity: "error",
        message: `Invalid package.json: ${(err as Error).message}`,
      });
    }
  }

  let stats: ValidationReport["stats"];
  const outputDir = config
    ? path.resolve(projectDir, config.build.output)
    : undefined;

  const sourceOnly = Boolean(options.skipBuildCheck && config?.build.command !== null);
  const sdkScan = await inspectSdkIntegration(
    sourceOnly || !outputDir ? path.join(projectDir, "src") : outputDir,
    sourceOnly || !outputDir
  );
  const sdkLocation = sourceOnly ? "src/" : "build output";
  const sdkHint = sourceOnly
    ? undefined
    : "Keep the SDK calls in a small unminified JavaScript file included in the build output.";
  if (sourceOnly && !sdkScan.hasSdkImport) {
    issues.push({
      code: "SDK_IMPORT_MISSING",
      severity: "error",
      message: `No "${SDK_PACKAGE_NAME}" import, Jumby instance, or window.JumbySDK found in src/.`,
      hint: `Import { jumby } from "${SDK_PACKAGE_NAME}" and call await jumby.initialize({ gameId, shellOrigin }).`,
    });
  }
  if (!sdkScan.hasInitializeCall) {
    issues.push({
      code: "SDK_INITIALIZE_MISSING",
      severity: "error",
      message: `Call jumby.initialize({ gameId, shellOrigin }) in ${sdkLocation}.`,
      hint: sdkHint,
    });
  }
  if (!sdkScan.hasLifecycleCall) {
    issues.push({
      code: "SDK_LIFECYCLE_MISSING",
      severity: "error",
      message: `Report the game lifecycle through the SDK in ${sdkLocation}, starting with jumby.ready().`,
      hint: sdkHint,
    });
  }
  if (sdkScan.hasSdkImport) {
    if (!sdkScan.hasShellHooks) {
      issues.push({
        code: "SDK_SHELL_HOOKS_MISSING",
        severity: "warning",
        message:
          'No shell pause/audio listeners (`jumby.on("game.pause", ...)` / `jumby.on("game.audioMute", ...)`) detected.',
        hint: 'Register `jumby.on("game.pause", ...)` and `jumby.on("game.audioMute", ...)` so shell overlays and ads pause/mute cleanly.',
      });
    }
  }

  if (config?.progression === "levels" && !sdkScan.hasLevelsCall) {
    issues.push({
      code: "SDK_LEVELS_MISSING",
      severity: "error",
      message:
        `jumby.config.json declares "progression": "levels", but no \`jumby.levels\` calls were found in ${sdkLocation}.`,
      hint: "Use `jumby.levels.configure(...)`, `jumby.levels.start(id)`, and `jumby.levels.complete(id, metrics?)` (or `jumby.levels.current()`) to track level progression, or remove `progression` if this is not a level-based game.",
    });
  }

  // Validate build output & entry point
  if (config && outputDir && !options.skipBuildCheck) {
    const maxBundleSizeBytes = Math.min(
      config.runtime?.maxBundleSizeMb
        ? config.runtime.maxBundleSizeMb * 1024 * 1024
        : DEFAULT_MAX_BUNDLE_SIZE_BYTES,
      PLATFORM_MAX_BUNDLE_SIZE_BYTES
    );

    if (!(await pathExists(outputDir))) {
      issues.push({
        code: "BUILD_OUTPUT_MISSING",
        severity: "error",
        message: `Build output directory "${config.build.output}" does not exist.`,
        hint: "Run `jumby build` first before validating.",
      });
    } else {
      const entryPath = path.resolve(projectDir, config.entry);
      const relEntry = path.relative(outputDir, entryPath);
      if (relEntry.startsWith("..") || path.isAbsolute(relEntry)) {
        issues.push({
          code: "ENTRY_OUTSIDE_OUTPUT",
          severity: "error",
          message: `Entry point "${config.entry}" must be inside build output directory "${config.build.output}".`,
          hint: `Set "entry" to "${config.build.output}/index.html" in jumby.config.json.`,
        });
      } else if (!(await pathExists(entryPath))) {
        issues.push({
          code: "ENTRY_MISSING",
          severity: "error",
          message: `Entry file "${config.entry}" does not exist.`,
          hint: "Ensure your build generates an index.html at the configured entry path.",
        });
      } else {
        if (relEntry !== "index.html") {
          issues.push({
            code: "ENTRY_NOT_ROOT_INDEX",
          severity: "error",
          message: `Entry file "${relEntry}" is not "index.html" at the root of "${config.build.output}".`,
            hint: "Jumby artifact hosting serves index.html from the root of the build output directory.",
          });
        }
        const html = await readFile(entryPath, "utf8");
        if (!/<!doctype\s+html|<html[\s>]|<script[\s>]/i.test(html)) {
          issues.push({
            code: "ENTRY_HTML_INVALID",
            severity: "error",
            message: `Entry file "${config.entry}" does not look like a valid HTML document.`,
          });
        }
        if (/(?:src|href)=["']\/(?!\/)[^"']+["']/i.test(html)) {
          issues.push({
            code: "ENTRY_ABSOLUTE_ASSET_PATH",
            severity: "warning",
            message: `Entry HTML "${config.entry}" references root-relative paths (e.g. src="/assets/...").`,
            hint: 'Configure relative asset paths (e.g. `base: "./"` in vite.config.ts) so assets load under versioned R2/CDN prefixes.',
          });
        }
      }

      const collected = await collectDirectoryFiles(outputDir);
      stats = {
        fileCount: collected.files.length,
        totalBytes: collected.totalBytes,
        maxBundleSizeBytes,
      };

      if (collected.files.length === 0) {
        issues.push({
          code: "BUILD_OUTPUT_EMPTY",
          severity: "error",
          message: `Build output directory "${config.build.output}" is empty.`,
          hint: "Run `jumby build` and confirm it outputs your game files.",
        });
      }

      if (collected.symlinkEscapes.length > 0) {
        issues.push({
          code: "SYMLINK_ESCAPE",
          severity: "error",
          message: `Build output contains symlinks pointing outside "${config.build.output}": ${collected.symlinkEscapes.join(", ")}`,
          hint: "Remove external symlinks from the build output directory.",
        });
      }

      if (collected.files.length > MAX_ARTIFACT_FILE_COUNT) {
        issues.push({
          code: "ARTIFACT_FILE_COUNT_EXCEEDED",
          severity: "error",
          message: `Build output has ${collected.files.length} files, exceeding the direct artifact upload limit of ${MAX_ARTIFACT_FILE_COUNT}.`,
          hint: `Reduce the output to ${MAX_ARTIFACT_FILE_COUNT} files or fewer (e.g. use sprite atlases).`,
        });
      }

      if (collected.totalBytes > maxBundleSizeBytes) {
        issues.push({
          code: "BUNDLE_TOO_LARGE",
          severity: "error",
          message: `Total build size (${formatBytes(collected.totalBytes)}) exceeds the ${formatBytes(maxBundleSizeBytes)} limit.`,
          hint: "Compress textures/audio or remove unused assets from the build.",
        });
      }

      let hasSourceMaps = false;
      for (const file of collected.files) {
        if (file.sizeBytes > MAX_SINGLE_FILE_SIZE_BYTES) {
          issues.push({
            code: "SINGLE_FILE_TOO_LARGE",
            severity: "error",
            message: `File "${file.relativePath}" (${formatBytes(file.sizeBytes)}) exceeds the ${formatBytes(MAX_SINGLE_FILE_SIZE_BYTES)} per-file limit.`,
          });
        }

        let isForbidden = false;
        for (const rule of FORBIDDEN_PATTERNS) {
          if (rule.pattern.test(file.relativePath)) {
            issues.push({
              code: "FORBIDDEN_FILE",
              severity: "error",
              message: `Forbidden ${rule.label} found in build output: "${file.relativePath}".`,
              hint: "Exclude sensitive or non-runtime files from your build output.",
            });
            isForbidden = true;
            break;
          }
        }

        if (!isForbidden && !isValidArtifactPath(file.relativePath)) {
          issues.push({
            code: "INVALID_ASSET_PATH",
            severity: "error",
            message: `Build output file "${file.relativePath}" uses characters or length not allowed by Jumby artifact hosting.`,
            hint: "Use paths <= 240 chars with segments starting with [A-Za-z0-9_@-] and containing only [A-Za-z0-9_.@-].",
          });
        }

        if (file.relativePath.endsWith(".map")) {
          hasSourceMaps = true;
        }
      }

      if (hasSourceMaps) {
        issues.push({
          code: "SOURCEMAP_IN_BUILD",
          severity: "warning",
          message: "Source map (.map) files detected in build output.",
          hint: "Disable production sourcemaps to reduce bundle size.",
        });
      }
    }
  }

  // Validate configured assets (cover / screenshots)
  if (config?.assets) {
    const assetEntries: Array<{ label: string; value: string }> = [];
    if (config.assets.cover) {
      assetEntries.push({ label: "cover", value: config.assets.cover });
    }
    for (const shot of config.assets.screenshots ?? []) {
      assetEntries.push({ label: "screenshot", value: shot });
    }

    for (const asset of assetEntries) {
      const absAsset = path.resolve(projectDir, asset.value);
      if (!(await pathExists(absAsset))) {
        issues.push({
          code: "ASSET_MISSING",
          severity: "error",
          message: `Configured ${asset.label} asset "${asset.value}" does not exist.`,
        });
      } else {
        const ext = path.extname(absAsset).toLowerCase();
        if (!SUPPORTED_IMAGE_EXTENSIONS.has(ext)) {
          issues.push({
            code: "ASSET_UNSUPPORTED_FORMAT",
            severity: "error",
            message: `Configured ${asset.label} asset "${asset.value}" uses unsupported format "${ext || "(none)"}".`,
            hint: "Use .png, .jpg, .jpeg, or .webp images.",
          });
        } else if (asset.label === "cover") {
          const info = await stat(absAsset);
          if (info.size > MAX_COVER_SIZE_BYTES) {
            issues.push({
              code: "COVER_TOO_LARGE",
              severity: "error",
              message: `Configured cover asset "${asset.value}" (${formatBytes(info.size)}) exceeds the ${formatBytes(MAX_COVER_SIZE_BYTES)} limit.`,
              hint: "Compress the cover image to 5 MB or smaller.",
            });
          }
        }
      }
    }
  }

  const errorCount = issues.filter((i) => i.severity === "error").length;
  const warningCount = issues.filter((i) => i.severity === "warning").length;
  const valid = options.strict
    ? errorCount === 0 && warningCount === 0
    : errorCount === 0;

  const report: ValidationReport = {
    valid,
    projectDir,
    errorCount,
    warningCount,
    config,
    stats,
    issues,
  };

  if (options.json) {
    printJson(report);
  } else if (!options.quiet) {
    for (const issue of issues) {
      const prefix = `[${issue.code}] ${issue.message}`;
      if (issue.severity === "error") {
        logError(prefix);
      } else {
        logWarn(prefix);
      }
      if (issue.hint) {
        console.log(`      ${pc.dim(issue.hint)}`);
      }
    }

    if (valid) {
      const sizeSummary = stats
        ? ` (${stats.fileCount} files, ${formatBytes(stats.totalBytes)})`
        : "";
      logSuccess(
        `Validation passed${sizeSummary}${warningCount > 0 ? ` with ${warningCount} warning(s)` : ""}.`
      );
    } else {
      logError(
        `Validation failed with ${errorCount} error(s) and ${warningCount} warning(s).`
      );
    }
  }

  return report;
}
