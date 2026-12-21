#!/usr/bin/env node
import { Command, Option } from "commander";
import pc from "picocolors";
import { runBuild } from "./commands/build.js";
import { runDev } from "./commands/dev.js";
import { runDelete, runUnpublish } from "./commands/game-lifecycle.js";
import { runInit, type PackageManager } from "./commands/init.js";
import { runLogin } from "./commands/login.js";
import { runLogout } from "./commands/logout.js";
import { runPlaytest, runPublish } from "./commands/publish.js";
import { runSkillsList, runSkillsRead } from "./commands/skills.js";
import { runValidate } from "./commands/validate.js";
import { runWhoami } from "./commands/whoami.js";
import { JumbyApiError } from "./lib/api-client.js";
import { DEFAULT_TEMPLATE, SUPPORTED_TEMPLATES } from "./lib/constants.js";
import { CliError, logError } from "./lib/output.js";

const CLI_VERSION = "0.1.0";

export function createProgram(): Command {
  const program = new Command();

  program
    .name("jumby")
    .description(
      "Official Jumby CLI for initializing, developing, validating, building, and publishing browser games"
    )
    .version(CLI_VERSION);

  program
    .command("login")
    .description("Authenticate with your Jumby creator account")
    .option("--token <token>", "Authenticate non-interactively with an API token")
    .option("--api-url <url>", "Jumby API base URL")
    .option("--no-verify", "Skip remote token verification")
    .option("--json", "Output result as JSON")
    .action(async (opts) => {
      await runLogin({
        token: opts.token,
        apiUrl: opts.apiUrl,
        verify: opts.verify,
        json: opts.json,
      });
    });

  program
    .command("logout")
    .description("Log out and remove stored Jumby credentials")
    .option("--json", "Output result as JSON")
    .action(async (opts) => {
      await runLogout({ json: opts.json });
    });

  program
    .command("whoami")
    .description("Display the currently authenticated Jumby account")
    .option("--api-url <url>", "Jumby API base URL")
    .option("--offline", "Read cached credentials without calling the API")
    .option("--json", "Output result as JSON")
    .action(async (opts) => {
      await runWhoami({
        apiUrl: opts.apiUrl,
        offline: opts.offline,
        json: opts.json,
      });
    });

  const skills = program
    .command("skills")
    .description("Discover and read Jumby skills (no login required)");

  skills
    .command("list")
    .description("List available skills and their referenced files")
    .option("--api-url <url>", "Jumby API base URL")
    .option("--json", "Output result as JSON")
    .action(async (opts) => {
      await runSkillsList({ apiUrl: opts.apiUrl, json: opts.json });
    });

  skills
    .command("read <slug> [file...]")
    .description("Print skill Markdown and any requested referenced files")
    .option("--api-url <url>", "Jumby API base URL")
    .option("--json", "Output result as JSON")
    .action(async (slug: string, files: string[], opts) => {
      await runSkillsRead(slug, files, { apiUrl: opts.apiUrl, json: opts.json });
    });

  program
    .command("init [directory]")
    .description(
      "Initialize a new Jumby game project or add Jumby config to an existing project"
    )
    .option("--name <name>", "Game display name")
    .option("--slug <slug>", "URL-safe lowercase game slug")
    .option(
      "--template <name>",
      `Starter template (${SUPPORTED_TEMPLATES.join(", ")})`,
      DEFAULT_TEMPLATE
    )
    .option(
      "--sdk-path <path>",
      "Local path or tarball for @jumby/game-sdk before npm publish (or set JUMBY_SDK_PATH)"
    )
    .option("-y, --yes", "Accept defaults without prompting (for CI / AI agents)")
    .option("--skip-install", "Skip installing dependencies")
    .option("--force", "Overwrite existing jumby.config.json or non-empty folder")
    .option(
      "--package-manager <pm>",
      "Package manager to use (npm, pnpm, yarn, bun)"
    )
    .option("--json", "Output result as JSON")
    .action(async (directory: string | undefined, opts) => {
      await runInit({
        targetDir: directory,
        name: opts.name,
        slug: opts.slug,
        template: opts.template,
        sdkPath: opts.sdkPath,
        yes: opts.yes,
        skipInstall: opts.skipInstall,
        force: opts.force,
        packageManager: opts.packageManager as PackageManager | undefined,
        json: opts.json,
      });
    });

  program
    .command("dev")
    .description("Start the local game dev server and Jumby Playtest")
    .option("-p, --port <port>", "Game dev server port", (v) => Number(v), 5173)
    .option(
      "--shell-port <port>",
      "Jumby Playtest port",
      (v) => Number(v),
      4173
    )
    .option("--host <host>", "Host interface to bind", "127.0.0.1")
    .option("--no-shell", "Disable the Jumby Playtest wrapper")
    .action(async (opts) => {
      await runDev({
        port: opts.port,
        shellPort: opts.shellPort,
        host: opts.host,
        shell: opts.shell,
      });
    });

  program
    .command("validate")
    .description("Validate jumby.config.json, SDK integration, and build output")
    .option("--strict", "Treat warnings as errors")
    .option("--skip-build-check", "Validate config and source files without requiring build output")
    .option("--json", "Output structured validation report as JSON")
    .action(async (opts) => {
      const report = await runValidate({
        strict: opts.strict,
        skipBuildCheck: opts.skipBuildCheck,
        json: opts.json,
      });
      if (!report.valid) {
        process.exitCode = 1;
      }
    });

  program
    .command("build")
    .description("Build the production game bundle configured in jumby.config.json")
    .option("--validate", "Run `jumby validate` immediately after building")
    .option("--json", "Output build summary as JSON")
    .action(async (opts) => {
      await runBuild({ json: opts.json });
      if (opts.validate) {
        const report = await runValidate({ json: opts.json });
        if (!report.valid) {
          process.exitCode = 1;
        }
      }
    });

  program
    .command("publish")
    .description("Build, validate locally, and publish the game via signed R2 upload")
    .option("--api-url <url>", "Jumby API base URL")
    .option("--version <semver>", "Explicit release version label")
    .option("--skip-build", "Skip running the build command before publishing")
    .option("--dry-run", "Run build, validation, and packaging without uploading")
    .option("--draft", "Upload build without immediately publishing a public release")
    .addOption(new Option("--archive").hideHelp())
    .option("-y, --yes", "Confirm the first public release without prompting")
    .option("--strict", "Treat validation warnings as errors")
    .option("--json", "Output publish result as JSON")
    .action(async (opts) => {
      await runPublish({
        apiUrl: opts.apiUrl,
        version: opts.version,
        skipBuild: opts.skipBuild,
        dryRun: opts.dryRun,
        draft: opts.draft,
        archive: opts.archive,
        yes: opts.yes,
        strict: opts.strict,
        json: opts.json,
      });
    });

  program
    .command("playtest")
    .description("Upload a preview build and print its private playtest link")
    .option("--api-url <url>", "Jumby API base URL")
    .option("--skip-build", "Skip running the build command before uploading")
    .option("--strict", "Treat validation warnings as errors")
    .option("--json", "Output playtest result as JSON")
    .action(async (opts) => {
      await runPlaytest({
        apiUrl: opts.apiUrl,
        skipBuild: opts.skipBuild,
        strict: opts.strict,
        json: opts.json,
      });
    });

  program
    .command("unpublish [gameId]")
    .description("Remove a game from public availability")
    .option("--game-id <id>", "Override the game ID in jumby.config.json")
    .option("--api-url <url>", "Jumby API base URL")
    .action(async (gameId: string | undefined, opts) => {
      await runUnpublish({ gameId: opts.gameId ?? gameId, apiUrl: opts.apiUrl });
    });

  program
    .command("delete [gameId]")
    .description("Delete a game from Jumby")
    .option("--game-id <id>", "Override the game ID in jumby.config.json")
    .option("--api-url <url>", "Jumby API base URL")
    .option("-y, --yes", "Confirm deletion without prompting")
    .action(async (gameId: string | undefined, opts) => {
      await runDelete({
        gameId: opts.gameId ?? gameId,
        apiUrl: opts.apiUrl,
        yes: opts.yes,
      });
    });

  return program;
}

async function main(): Promise<void> {
  const program = createProgram();
  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    if (err instanceof CliError) {
      logError(err.message);
      if (err.hint) {
        console.error(`      ${pc.dim(err.hint)}`);
      }
      process.exitCode = err.exitCode;
      return;
    }
    if (err instanceof JumbyApiError) {
      logError(err.message);
      process.exitCode = 1;
      return;
    }
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

const isDirectExecution =
  process.argv[1] &&
  (process.argv[1].endsWith("/cli.js") ||
    process.argv[1].endsWith("\\cli.js") ||
    process.argv[1].endsWith("/jumby"));

if (isDirectExecution) {
  void main();
}
