# Jumby CLI

Create, playtest, validate, build, and publish browser games on [Jumby](https://jumby.games). The [Jumby docs](https://docs.jumby.games) cover the platform and Game SDK.

## Install

Requires Node.js 20 or later and npm.

If `@jumby/cli` isn't available in your npm registry yet, install from source:

```bash
git clone https://github.com/Jumby-Games/jumby-cli.git
cd jumby-cli
npm ci
npm run build
npm link
jumby --version
```

Once the package is available on npm, install it globally or run it without a global install:

```bash
npm install -g @jumby/cli
npx --package @jumby/cli jumby --help
```

The default HTML starter doesn't need an SDK package install. For other starters, if `@jumby/game-sdk` isn't available on npm, build it from a local [SDK checkout](https://github.com/Jumby-Games/jumby-sdk) with `pnpm install --frozen-lockfile` and `pnpm build`. Pass `--sdk-path /path/to/jumby-sdk` or set `JUMBY_SDK_PATH` when running `init`.

## Quickstart

```bash
jumby init space-runner --yes
cd space-runner
jumby dev
```

Open Jumby Playtest at `http://127.0.0.1:4173`. Edit `game/index.html` and `game/main.js`, then refresh to see your changes. This is plain HTML and JavaScript: there are no project dependencies to install and no compilation step. The browser loads the [hosted v1 SDK](https://runtime.jumby.app/sdk/v1/jumby-sdk.global.js) as `window.JumbySDK`.

When ready, stop Playtest with Ctrl+C and check the upload locally:

```bash
jumby validate
jumby publish --dry-run
```

Run `jumby login`, then `jumby playtest` to upload a private preview and get a shareable link. When you're ready to go live, run `jumby publish` and confirm the first public release.

## Command reference

Run project commands from the directory containing `jumby.config.json`. Use `jumby --help` to list commands, `jumby <command> --help` for command-specific help, and `jumby -V` or `jumby --version` to print the CLI version.

### `jumby init [directory]`

Scaffold a game in the given directory (current directory if omitted). If the target already has a `package.json`, `init` writes `jumby.config.json` and installs `@jumby/game-sdk` if needed, without changing game source. It detects the engine and guesses the build output (`out` for a Next.js build script, `build` for `react-scripts build`, otherwise `dist`). Review the generated config and wire up the SDK in your game.

| Option | Effect |
| --- | --- |
| `--name <name>` | Set the game display name. Defaults to the package name for an existing project, if present, or the directory name. |
| `--slug <slug>` | Set the URL slug. The CLI normalizes it to lowercase kebab-case; if omitted, it uses the game name. |
| `--template <name>` | Select a starter (default: `html`). In an existing project, choosing `react`, `phaser`, `pixi`, or `three` sets the engine without scaffolding. |
| `--sdk-path <path>` | Use a local SDK checkout, package directory, or tarball. Overrides `JUMBY_SDK_PATH`. Not used when scaffolding `html`. |
| `-y, --yes` | Accept defaults without prompting. Defaults are also accepted when stdin is not a terminal. |
| `--skip-install` | Do not install dependencies. The `html` starter never installs dependencies. |
| `--force` | Allow overwriting `jumby.config.json` or writing into a non-empty scaffold directory. Generated files can overwrite files of the same name. |
| `--package-manager <pm>` | Use `npm`, `pnpm`, `yarn`, or `bun` to install dependencies. If omitted, check for pnpm, Yarn, then Bun lockfiles; otherwise use npm. |
| `--json` | Print the initialization result as JSON, including any install warning. |

| Template | Starter |
| --- | --- |
| `html` | Default. Plain HTML and JavaScript in `game/`, hosted v1 SDK, no build or install. |
| `minimal` | Vite + TypeScript with the SDK; no canvas or rendering library. |
| `react` | Minimal starter with React and React DOM dependencies. |
| `phaser` | Minimal starter with Phaser installed as a dependency. |
| `pixi` | Minimal starter with PixiJS installed as a dependency. |
| `three` | Vite + TypeScript with a Three.js demo. |
| `multiplayer` | Vite + TypeScript with a room creation, join-by-code, and quick-match demo. |

All starters except `html` use Vite + TypeScript, build to `dist/` and read the game ID from `jumby.config.json`. The HTML starter uses a generated `game/jumby-game-id.js`; publish updates it with the assigned game ID. Keep private and project-only files outside `game/` because it is the upload directory.

```bash
jumby init space-runner --name "Space Runner" --yes
jumby init room-demo --template multiplayer --sdk-path /path/to/jumby-sdk --yes
# In an existing project:
jumby init --yes
```

### `jumby dev` and Playtest

Starts the game server and, by default, serves Jumby Playtest at a separate local URL. For static projects (`build.command: null`), the CLI serves files directly from `build.output` and serves `entry` at `/`. Otherwise, it runs `npm run dev -- --port <port> --host <host>` regardless of the package manager used during initialization. Your project's `dev` script must accept those arguments.

| Option | Default | Effect |
| --- | --- | --- |
| `-p, --port <port>` | `5173` | Game server port. |
| `--shell-port <port>` | `4173` | Playtest port. |
| `--host <host>` | `127.0.0.1` | Bind interface for both servers. |
| `--no-shell` | Off | Start only the game server. |

Open the printed Playtest URL to exercise the SDK integration:

- Switch between desktop and mobile viewports; test pause, mute, and **Reset Save**.
- Open the **Inspector** from the health dot to inspect SDK events and simulate commercial or rewarded ads. **Playtest notes** can be copied for sharing.
- Level and currency controls appear when a compatible SDK reports them. Jumping to a level also requires a jump handler in your game.
- **Open 2nd Tab** appears after a multiplayer SDK request. The second tab gets a separate local player ID; create a room in the first tab and join by code or quick-match in the second. Saves, leaderboards, and multiplayer are simulated locally, not production data.

```bash
jumby dev --port 5180 --shell-port 4180
jumby dev --no-shell
```

### `jumby validate`

Checks the project without running a build. Errors cause exit code 1; warnings only do so with `--strict`.

| Option | Effect |
| --- | --- |
| `--strict` | Fail on warnings as well as errors. |
| `--skip-build-check` | Skip entry and bundle checks. Check SDK calls in `src/` (or in the static game directory when there is no build command). Config and image checks still run. |
| `--json` | Print a report with issue codes, severities, counts, and bundle stats when available. |

| Area | Errors | Warnings |
| --- | --- | --- |
| Config and SDK | Missing or invalid config; missing or invalid `package.json` or missing SDK dependency for non-static projects; no detectable SDK initialization or lifecycle call. If `progression` is `levels`, SDK levels calls must be detectable. | SDK version outside v1, SDK listed only in dev dependencies, no detectable shell pause/resume/audio hooks. |
| Build output | Missing or empty output; configured entry isn't a valid root `index.html`; symlinks pointing outside the output. | Root-relative `src` or `href` in entry HTML; source maps. |
| Bundle files | More than 250 files; any file over 25 MiB; total uncompressed size over 50 MiB by default (`runtime.maxBundleSizeMb` can set a limit up to 100 MiB); invalid artifact paths or forbidden files. | — |
| Cover and screenshots | Missing configured file or extension other than PNG, JPG, JPEG, or WebP; cover over 5 MiB. | — |

Output paths are relative to `build.output` for upload. They must be at most 240 characters; each slash-separated segment starts with an ASCII letter, digit, `_`, `@`, or `-`, and the remaining characters can also contain `.`. Keep `.env` and `.env.*` files, `.git`, `node_modules`, keys/certificates (`.pem`, `.key`, `.p12`, `.pfx`), and executables/scripts (`.exe`, `.dll`, `.so`, `.dylib`, `.bat`, `.cmd`, `.sh`) out of the output.

By default, the SDK checks scan built JavaScript and inline HTML scripts, matching the text checks used for MCP uploads. Keep calls such as `jumby.initialize({ gameId, shellOrigin })` and `jumby.ready()` in a small unminified JavaScript file included in the output if your bundler renames the SDK variable. These checks don't exercise the runtime handshake; playtest the build to verify it works.

```bash
jumby validate --skip-build-check
jumby validate --strict --json
```

### `jumby build`

Runs `build.command` in the project directory, verifies that `build.output` and `entry` exist, and reports the file count and size. With `build.command: null`, it checks the existing files without running a build command.

| Option | Effect |
| --- | --- |
| `--validate` | Run validation after a successful build; fail if validation reports errors. |
| `--json` | Print the build summary as JSON. With `--validate`, a separate JSON validation report follows it. |

```bash
jumby build --validate
```

### Authentication: `jumby login`, `jumby whoami`, `jumby logout`

Run `jumby login` in a terminal, open the printed URL in your browser, enter the device code, and approve access with your creator account. The CLI polls until you approve, deny, or the code expires. For CI, inject `JUMBY_TOKEN` as a secret and run authenticated commands directly; you don't need to run `login` first.

| Command | Option | Effect |
| --- | --- | --- |
| `login` | `--token <token>` | Verify and save a token without the browser flow. |
| `login` | `--no-verify` | Skip the account lookup when saving a supplied token, or when device approval doesn't return an account. |
| `login`, `whoami` | `--api-url <url>` | Override the API base URL. |
| `whoami` | `--offline` | Report credential source and any cached identity without checking whether the token is still valid. |
| All three | `--json` | Print structured output. For `login`, use with a token: JSON mode hides the interactive URL and code. |

`whoami` checks the current account with the API by default. `logout` attempts to revoke the stored token remotely and removes the local credentials file even if revocation fails. It does not unset environment tokens.

Stored credentials live in `~/.config/jumby/credentials.json` by default. Keep this file private. For authenticated calls, the CLI uses `JUMBY_TOKEN`, then `JUMBY_API_KEY`, then the stored token. API URL precedence is `--api-url`, `JUMBY_API_URL`, the saved URL, then `https://api.jumby.games`.

```bash
jumby login
jumby whoami
jumby whoami --offline --json
jumby logout
```

### `jumby skills list` and `jumby skills read <slug> [file...]`

Discover Jumby guides and read them in the terminal. `list` prints each skill's slug, description, when to use it, and referenced files. `read` prints the skill's Markdown plus any referenced files you name. Neither command needs a login or project.

| Option (both commands) | Effect |
| --- | --- |
| `--api-url <url>` | Override the API base URL using the same precedence as login. No token is sent. |
| `--json` | Return the skill list or skill detail as JSON. |

```bash
jumby skills list
jumby skills read jumby-game-validation
jumby skills read jumby-game-validation player-funnel.md --json
```

### `jumby playtest`

Builds, validates, and uploads a private preview without making a public release. Requires authentication and creates and saves a game ID if needed. The command prints a shareable link and its expiration; share the link only with intended testers.

| Option | Effect |
| --- | --- |
| `--api-url <url>` | Override the API base URL. |
| `--skip-build` | Reuse existing output. Validation still runs. |
| `--strict` | Treat validation warnings as failures. |
| `--json` | Print the result, including `playtestUrl` and `expiresAt`, or a structured validation failure. |

The link uses `https://jumby.games` by default. For a custom installation, set `JUMBY_WEB_ORIGIN` to its player site origin.

### `jumby publish`

Requires authentication except in dry-run mode. If `gameId` is missing, a real publish creates the game and writes its ID to `jumby.config.json` **before** building and validating. Subsequent publishes reuse that ID. After validation, publish packages the files, syncs any configured `description`, `category`, `tags`, and `splash`, and attempts to upload the configured cover. It does not separately upload screenshots or sync leaderboard settings.

| Option | Effect |
| --- | --- |
| `--api-url <url>` | Override the API base URL. |
| `--version <semver>` | Override the version field in the CLI's result. The label is not validated or sent to the API. |
| `--skip-build` | Reuse existing output. Validation still runs. |
| `--dry-run` | Build, validate, and package locally. The CLI does not authenticate, create a record, or upload. |
| `--draft` | Upload and register the build, but don't request the transition to `published`. |
| `-y, --yes` | Confirm the first public release without prompting. Required on first release in CI or another non-interactive terminal. |
| `--strict` | Treat validation warnings as failures. |
| `--json` | Print the publish result or structured validation failure. |

Both `publish` and `playtest` upload per-file **artifacts** directly to R2 using signed URLs. The output must contain a root `index.html` and at most 250 files. The CLI no longer supports `--archive` because ZIPs aren't served by the game runtime. If artifact uploads return HTTP 503, try again later. Dry runs still create a ZIP in memory to calculate packaging statistics.

After upload, the CLI registers the build. If the API returns `uploaded`, it requests `validating`; if the build is then `validating`, it requests `published` unless this is a draft. `failed` is an error. The API can also return `uploading`; the CLI reports the resulting status without polling for further changes. A published game has a play URL, typically `https://jumby.games/games/<slug>`.

```bash
jumby publish --dry-run --json
jumby publish --draft
jumby publish --skip-build
```

### `jumby unpublish [gameId]` and `jumby delete [gameId]`

`unpublish` takes a game offline without deleting it. `delete` removes it from Jumby after confirmation. Both require authentication. Neither changes local files or clears `gameId` from your config.

| Option | Applies to | Effect |
| --- | --- | --- |
| `--game-id <id>` | Both | Select the game. Overrides the positional ID, which in turn overrides `gameId` in the config. An explicit ID lets you run outside a project. |
| `--api-url <url>` | Both | Override the API base URL. |
| `-y, --yes` | Delete only | Skip the confirmation prompt. Required in non-interactive terminals. |

```bash
jumby unpublish
jumby delete --game-id YOUR_GAME_ID
```

## `jumby.config.json`

Keep this manifest in the project root. Here is the shape for a zero-build game:

```json
{
  "schemaVersion": 1,
  "name": "Space Runner",
  "slug": "space-runner",
  "entry": "game/index.html",
  "sdk": {
    "package": "@jumby/game-sdk",
    "version": "^1.0.0"
  },
  "build": {
    "command": null,
    "output": "game"
  }
}
```

Paths are resolved from the project root. Dots in the table denote nested fields; `[]` denotes each element in an array. Optional fields without a listed default can be omitted.

| Field | Type | Requirements and defaults |
| --- | --- | --- |
| `schemaVersion` | number | Required; must be `1`. |
| `name` | string | Required, 1–120 characters. |
| `slug` | string | Required, 2–80 characters in lowercase kebab-case (letters, digits, single hyphens between segments). |
| `gameId` | string | Optional non-empty ID. Leave out for a new game; publish saves the server-assigned value. |
| `description` | string | Optional, 1–1,000 characters. |
| `category` | string | Optional, 1–40 characters. |
| `tags` | string[] | Optional, up to 10 strings of 1–24 characters each. Trimmed and deduplicated. |
| `splash` | object | Optional; rejects unknown keys. |
| `splash.mode` | string | Optional: `platform` or `custom`. |
| `splash.backgroundColor`, `splash.accentColor` | string | Optional six-digit hex colors such as `#101828`; normalized to lowercase. |
| `splash.showCover` | boolean | Optional; whether to show the cover in the splash. |
| `progression` | string | Optional: `none` or `levels`. Use `levels` only with SDK levels calls. |
| `engine` | string | Non-empty; defaults to `custom`. Known labels include `custom`, `phaser`, `pixi`, `canvas`, `three`, `playcanvas`, and `react`; the schema accepts other non-empty strings. |
| `entry` | string | Non-empty HTML entry path inside the build output. Defaults to `dist/index.html`; set it explicitly if using another output directory. |
| `sdk` | object | Required. |
| `sdk.package` | string | Required; must be `@jumby/game-sdk`. |
| `sdk.version` | string | Required, non-empty. New scaffolds use `^1.0.0`. |
| `build` | object | Required. |
| `build.command` | string or null | Required; a non-empty shell command (usually `npm run build` for generated Vite projects), or `null` to use existing static files. |
| `build.output` | string | Required, non-empty directory path. Generated projects use `game` for HTML or `dist` for Vite. |
| `assets` | object | Optional. |
| `assets.cover` | string | Optional non-empty image path; at most 5 MiB. |
| `assets.screenshots` | string[] | Optional, up to 10 non-empty image paths. |
| `runtime` | object | Optional. |
| `runtime.orientation` | string | Optional: `any`, `landscape`, or `portrait`. |
| `runtime.mobile` | boolean | Optional mobile support setting. |
| `runtime.maxBundleSizeMb` | number | Optional positive number up to 100; validation uses 50 MiB if omitted. |
| `leaderboards` | object[] | Optional, up to 20 local `jumby dev` leaderboard definitions. |
| `leaderboards[].id` | string | Required and unique, 1–64 characters. Starts with a lowercase letter or digit; remaining characters may also include `_` and `-`. |
| `leaderboards[].name` | string | Required, 1–100 characters. |
| `leaderboards[].sort` | string | `desc` (default, highest first) or `asc` (lowest first). |
| `leaderboards[].period` | string | `all_time` (default), `daily`, `weekly`, or `monthly`. |

These settings only configure the local mock. Hosted leaderboards use `all`, `daily`, or `weekly` and rank highest score first; the first accepted score creates the board for that game and period.

## Environment variables

| Variable | Effect |
| --- | --- |
| `JUMBY_TOKEN` | Token for authenticated commands; takes precedence over stored credentials. |
| `JUMBY_API_KEY` | Fallback environment token if `JUMBY_TOKEN` is unset. |
| `JUMBY_API_URL` | API base URL override, unless the command provides `--api-url`. |
| `JUMBY_CONFIG_DIR` | Directory for `credentials.json`; overrides `XDG_CONFIG_HOME`. |
| `XDG_CONFIG_HOME` | Credentials go in `$XDG_CONFIG_HOME/jumby` if `JUMBY_CONFIG_DIR` is unset. |
| `JUMBY_SDK_PATH` | Default SDK source for `init` when using a package-based project and no `--sdk-path`. |

For package-based projects, `jumby dev` sets `JUMBY_LOCAL_DEV=1`, `JUMBY_GAME_SLUG` (configured slug), and `JUMBY_SHELL_URL` (Playtest URL, or an empty string with `--no-shell`) in the child process.

## Troubleshooting

| Problem | What to check |
| --- | --- |
| npm reports a package not found | Use the source install for the CLI. Use the default HTML starter or supply a built local SDK with `--sdk-path` for package-based starters. |
| Existing project fails to start | Make sure `package.json` has a `dev` script that accepts `--port` and `--host`. For static files, set `build.command` to `null`. If a port is taken, change it with `--port` or `--shell-port`. |
| SDK doesn't initialize | Open the Playtest URL rather than the raw game URL and check the Inspector and browser console. For the HTML starter, check that the browser can load the hosted SDK. |
| Assets work locally but not after upload | Avoid root-relative asset URLs. In Vite, set `base: "./"`, rebuild, and run `jumby validate`. |
| Wrong account or API | Run `jumby whoami` to check your identity, API URL, and credential source. Clear an unintended environment override or sign in again. |
| Publish fails validation or upload | Check `jumby validate --json` or `jumby publish --dry-run --json`. If you have more than 250 files, combine assets (e.g. use sprite atlases). For artifact upload HTTP 503, try again later. |
| A deleted game ID is still in your config | Replace it with the intended game's ID or remove it before publishing as a new game. |

## Contributing

Clone the repository and run the same checks used by CI (Node.js 20 and 22):

```bash
npm ci
npm run typecheck
npm run lint
npm run build
npm test
```

Use `npm run dev` to watch and compile the CLI, `npm run test:watch` to watch tests, and `npm run clean` to remove `dist/`. To try a local build without linking it globally, run `node /path/to/jumby-cli/dist/cli.js --help`.

## License

[MIT](LICENSE).
