import { spawn } from "node:child_process";
import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import pc from "picocolors";
import {
  CONFIG_FILENAME,
  DEFAULT_SDK_VERSION,
  DEFAULT_TEMPLATE,
  SDK_PACKAGE_NAME,
  SUPPORTED_TEMPLATES,
  type SupportedTemplate,
} from "../lib/constants.js";
import {
  createDefaultConfig,
  getConfigPath,
  slugify,
  writeConfig,
  type JumbyConfig,
} from "../lib/config.js";
import {
  CliError,
  logInfo,
  logSuccess,
  logWarn,
  printJson,
} from "../lib/output.js";
import {
  generateTemplateBundle,
  isSupportedTemplate,
} from "../lib/templates.js";

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

export interface InitOptions {
  targetDir?: string;
  cwd?: string;
  name?: string;
  slug?: string;
  template?: string;
  sdkPath?: string;
  yes?: boolean;
  skipInstall?: boolean;
  force?: boolean;
  packageManager?: PackageManager;
  json?: boolean;
  installRunner?: (
    pm: PackageManager,
    args: string[],
    cwd: string
  ) => Promise<{ ok: boolean; error?: string }>;
}

export interface InitResult {
  mode: "scaffold" | "existing";
  projectDir: string;
  configPath: string;
  config: JumbyConfig;
  template?: SupportedTemplate;
  filesCreated: string[];
  sdkInstalled: boolean;
  sdkInstallWarning?: string;
  packageManager: PackageManager;
}

const IGNORED_EMPTY_ENTRIES = new Set([
  ".git",
  ".DS_Store",
  "README.md",
  "LICENSE",
  ".gitignore",
]);

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function detectPackageManager(
  projectDir: string,
  override?: PackageManager
): Promise<PackageManager> {
  if (override) {
    return override;
  }
  if (await fileExists(path.join(projectDir, "pnpm-lock.yaml"))) {
    return "pnpm";
  }
  if (await fileExists(path.join(projectDir, "yarn.lock"))) {
    return "yarn";
  }
  if (
    (await fileExists(path.join(projectDir, "bun.lockb"))) ||
    (await fileExists(path.join(projectDir, "bun.lock")))
  ) {
    return "bun";
  }
  return "npm";
}

interface ExistingPackageJson {
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function detectEngineFromPackageJson(pkg: ExistingPackageJson): string {
  const deps = {
    ...pkg.devDependencies,
    ...pkg.dependencies,
  };
  if ("phaser" in deps) return "phaser";
  if ("pixi.js" in deps || "@pixi/core" in deps) return "pixi";
  if ("three" in deps) return "three";
  if ("playcanvas" in deps) return "playcanvas";
  if ("react" in deps) return "react";
  return "custom";
}

function detectBuildOutputFromPackageJson(pkg: ExistingPackageJson): string {
  const buildScript = pkg.scripts?.build ?? "";
  if (buildScript.includes("next build")) return "out";
  if (buildScript.includes("react-scripts build")) return "build";
  return "dist";
}

function getInstallArgs(
  pm: PackageManager,
  packages: string[]
): string[] {
  if (packages.length === 0) {
    return ["install"];
  }
  if (pm === "npm") {
    return ["install", ...packages];
  }
  return ["add", ...packages];
}

async function defaultInstallRunner(
  pm: PackageManager,
  args: string[],
  cwd: string
): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const child = spawn(pm, args, {
      cwd,
      stdio: "pipe",
      shell: process.platform === "win32",
    });

    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.on("error", (err) => {
      resolve({ ok: false, error: err.message });
    });

    child.on("close", (code) => {
      if (code === 0) {
        resolve({ ok: true });
      } else {
        resolve({
          ok: false,
          error: stderr.trim() || `${pm} ${args.join(" ")} exited with code ${code}`,
        });
      }
    });
  });
}

async function promptForValue(
  question: string,
  defaultValue: string
): Promise<string> {
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    const answer = await rl.question(`${question} (${defaultValue}): `);
    return answer.trim() || defaultValue;
  } finally {
    rl.close();
  }
}

async function resolveSdkSpecifier(
  sdkPathOption: string | undefined,
  cwd: string
): Promise<{
  specifier: string;
  protocolSpecifier?: string;
  isLocal: boolean;
}> {
  const raw = (sdkPathOption ?? process.env.JUMBY_SDK_PATH)?.trim();
  if (!raw) {
    return { specifier: DEFAULT_SDK_VERSION, isLocal: false };
  }
  if (
    raw.startsWith("file:") ||
    raw.startsWith("link:") ||
    raw.startsWith("github:") ||
    raw.startsWith("http://") ||
    raw.startsWith("https://")
  ) {
    return { specifier: raw, isLocal: true };
  }
  const abs = path.resolve(cwd, raw);
  const repoGameSdk = path.join(abs, "packages", "game-sdk");
  const repoProtocol = path.join(abs, "packages", "protocol");
  if (await fileExists(path.join(repoGameSdk, "package.json"))) {
    const protocolSpecifier = (await fileExists(
      path.join(repoProtocol, "package.json")
    ))
      ? `file:${repoProtocol}`
      : undefined;
    return {
      specifier: `file:${repoGameSdk}`,
      protocolSpecifier,
      isLocal: true,
    };
  }
  const siblingProtocol = path.resolve(abs, "..", "protocol");
  const protocolSpecifier = (await fileExists(
    path.join(siblingProtocol, "package.json")
  ))
    ? `file:${siblingProtocol}`
    : undefined;
  return {
    specifier: `file:${abs}`,
    protocolSpecifier,
    isLocal: true,
  };
}

function formatPreNpmSdkHint(errorText?: string): string | undefined {
  if (!errorText) return undefined;
  if (/404|E404|not found|not in this registry/i.test(errorText)) {
    return (
      `If ${SDK_PACKAGE_NAME} is not published to npm yet, pass ` +
      `--sdk-path <path-to-jumby-sdk/packages/game-sdk> (or set JUMBY_SDK_PATH) to install from a local checkout or tarball.`
    );
  }
  return undefined;
}

export async function runInit(options: InitOptions = {}): Promise<InitResult> {
  const cwd = options.cwd ? path.resolve(options.cwd) : process.cwd();
  const projectDir = options.targetDir
    ? path.resolve(cwd, options.targetDir)
    : cwd;
  const templateName = options.template ?? DEFAULT_TEMPLATE;
  if (!isSupportedTemplate(templateName)) {
    throw new CliError(`Unknown template "${templateName}".`, {
      hint: `Supported templates: ${SUPPORTED_TEMPLATES.join(", ")}`,
    });
  }

  const pkgJsonPath = path.join(projectDir, "package.json");
  const isExistingProject = await fileExists(pkgJsonPath);
  const sdkRef =
    isExistingProject || templateName !== DEFAULT_TEMPLATE
      ? await resolveSdkSpecifier(options.sdkPath, cwd)
      : { specifier: DEFAULT_SDK_VERSION, isLocal: false };
  const configPath = getConfigPath(projectDir);

  if ((await fileExists(configPath)) && !options.force) {
    throw new CliError(`${CONFIG_FILENAME} already exists in ${projectDir}.`, {
      hint: "Pass --force to overwrite the existing configuration.",
    });
  }

  const nonInteractive = Boolean(options.yes) || !process.stdin.isTTY;
  const installRunner = options.installRunner ?? defaultInstallRunner;

  if (isExistingProject) {
    const rawPkg = await readFile(pkgJsonPath, "utf8");
    let pkg: ExistingPackageJson;
    try {
      pkg = JSON.parse(rawPkg) as ExistingPackageJson;
    } catch (err) {
      throw new CliError(
        `Invalid package.json in ${projectDir}: ${(err as Error).message}`
      );
    }

    const defaultName =
      options.name || pkg.name || path.basename(projectDir) || "My Jumby Game";
    const name =
      options.name || nonInteractive
        ? defaultName
        : await promptForValue("Game name", defaultName);
    const slug = options.slug ? slugify(options.slug) : slugify(name);

    const pm = await detectPackageManager(projectDir, options.packageManager);
    const engine =
      options.template &&
      options.template !== DEFAULT_TEMPLATE &&
      options.template !== "minimal" &&
      options.template !== "multiplayer"
        ? options.template
        : detectEngineFromPackageJson(pkg);
    const buildOutput = detectBuildOutputFromPackageJson(pkg);
    const buildCommand = pkg.scripts?.build
      ? pm === "npm"
        ? "npm run build"
        : `${pm} run build`
      : "npm run build";
    const existingSdkVersion =
      pkg.dependencies?.[SDK_PACKAGE_NAME] ??
      pkg.devDependencies?.[SDK_PACKAGE_NAME] ??
      DEFAULT_SDK_VERSION;

    const config = createDefaultConfig({
      name,
      slug,
      engine,
      buildCommand,
      buildOutput,
      entry: `${buildOutput}/index.html`,
      sdkVersion: existingSdkVersion,
    });

    await writeConfig(projectDir, config);

    let sdkInstalled = Boolean(pkg.dependencies?.[SDK_PACKAGE_NAME]);
    let sdkInstallWarning: string | undefined;

    if (!options.skipInstall && !sdkInstalled) {
      const targetPkg = sdkRef.isLocal ? sdkRef.specifier : SDK_PACKAGE_NAME;
      const installArgs = getInstallArgs(pm, [targetPkg]);
      if (!options.json) {
        logInfo(`Installing ${SDK_PACKAGE_NAME} using ${pm}...`);
      }
      const installRes = await installRunner(pm, installArgs, projectDir);
      if (installRes.ok) {
        sdkInstalled = true;
      } else {
        sdkInstallWarning = `Could not install ${SDK_PACKAGE_NAME} automatically: ${installRes.error}`;
      }
    }

    const result: InitResult = {
      mode: "existing",
      projectDir,
      configPath,
      config,
      filesCreated: [CONFIG_FILENAME],
      sdkInstalled,
      sdkInstallWarning,
      packageManager: pm,
    };

    if (options.json) {
      printJson(result);
    } else {
      logSuccess(
        `Added ${pc.bold(CONFIG_FILENAME)} to existing project (game code untouched).`
      );
      if (sdkInstalled) {
        logSuccess(`${SDK_PACKAGE_NAME} is installed.`);
      } else if (sdkInstallWarning) {
        logWarn(sdkInstallWarning);
        const preNpmHint = formatPreNpmSdkHint(sdkInstallWarning);
        if (preNpmHint) {
          logInfo(preNpmHint);
        } else {
          logInfo(
            `Install manually once available: ${pm} ${getInstallArgs(pm, [SDK_PACKAGE_NAME]).join(" ")}`
          );
        }
      }
    }

    return result;
  }

  // New project scaffold mode
  await mkdir(projectDir, { recursive: true });
  const entries = await readdir(projectDir);
  const blockingEntries = entries.filter(
    (entry) => !IGNORED_EMPTY_ENTRIES.has(entry)
  );
  if (blockingEntries.length > 0 && !options.force) {
    throw new CliError(
      `Target directory ${projectDir} is not empty (${blockingEntries.slice(0, 3).join(", ")}).`,
      {
        hint: "Run in an empty directory, pass a new directory name (`jumby init my-game`), or pass --force.",
      }
    );
  }

  const defaultName =
    options.name ||
    (options.targetDir && options.targetDir !== "."
      ? path.basename(projectDir)
      : path.basename(projectDir) || "my-jumby-game");
  const name =
    options.name || nonInteractive
      ? defaultName
      : await promptForValue("Game name", defaultName);
  const slug = options.slug ? slugify(options.slug) : slugify(name);

  const bundle = generateTemplateBundle({
    template: templateName,
    name,
    slug,
    sdkSpecifier: sdkRef.specifier,
    protocolSpecifier: sdkRef.protocolSpecifier,
  });

  const filesCreated: string[] = [];
  for (const file of bundle.files) {
    const absPath = path.join(projectDir, file.relativePath);
    await mkdir(path.dirname(absPath), { recursive: true });
    await writeFile(absPath, file.content, "utf8");
    filesCreated.push(file.relativePath);
  }

  const pm = await detectPackageManager(projectDir, options.packageManager);
  let sdkInstalled = false;
  let sdkInstallWarning: string | undefined;

  if (!options.skipInstall && bundle.template !== DEFAULT_TEMPLATE) {
    const installArgs = getInstallArgs(pm, []);
    if (!options.json) {
      logInfo(`Installing dependencies using ${pm}...`);
    }
    const installRes = await installRunner(pm, installArgs, projectDir);
    if (installRes.ok) {
      sdkInstalled = true;
    } else {
      sdkInstallWarning = `Dependency install failed: ${installRes.error}`;
    }
  }

  const result: InitResult = {
    mode: "scaffold",
    projectDir,
    configPath,
    config: bundle.config,
    template: bundle.template,
    filesCreated,
    sdkInstalled,
    sdkInstallWarning,
    packageManager: pm,
  };

  if (options.json) {
    printJson(result);
  } else {
    logSuccess(
      `Scaffolded ${pc.bold(bundle.config.name)} (${bundle.template}) in ${projectDir}`
    );
    if (sdkInstallWarning) {
      logWarn(sdkInstallWarning);
      const preNpmHint = formatPreNpmSdkHint(sdkInstallWarning);
      if (preNpmHint) {
        logInfo(preNpmHint);
      }
    }
    const cdStep =
      projectDir !== cwd
        ? `  cd ${path.relative(cwd, projectDir) || projectDir}\n`
        : "";
    console.log(`\nNext steps:\n${cdStep}  jumby dev\n  jumby validate\n  jumby publish`);
  }

  return result;
}
