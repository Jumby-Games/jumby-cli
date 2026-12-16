# @jumby/cli

Official CLI for creating, developing, validating, building, and publishing browser games on [Jumby](https://jumby.gg).

## Installation

Requires Node.js 20 or later.

### Local Installation (Pre-npm Testing)

While `@jumby/cli` and `@jumby/game-sdk` are not published to npm yet, clone and link them locally:

```bash
# 1. Build and link @jumby/cli globally
git clone https://github.com/Jumby-Games/jumby-cli.git
cd jumby-cli
npm install
npm run build
npm link

# 2. Build @jumby/game-sdk locally (so `jumby init` can install it without npm)
git clone https://github.com/Jumby-Games/jumby-sdk.git
cd jumby-sdk
npm install
npm run build

# 3. Point `jumby init` at the local SDK package (via env var or --sdk-path)
export JUMBY_SDK_PATH="$(pwd)/packages/game-sdk"
jumby init my-game --yes --template minimal
# Or pass --sdk-path directly:
jumby init my-game --yes --template minimal --sdk-path /path/to/jumby-sdk/packages/game-sdk
```

Once published to npm:

```bash
npm install -g @jumby/cli
```

## Commands

### Authentication

```bash
jumby login [--token <token>] [--api-url <url>]
jumby logout
jumby whoami [--offline] [--json]
```

Default live endpoints point to the Jumby Cloudflare Workers (`https://jumby-api.spryntworks-support.workers.dev` and `https://jumby-web.spryntworks-support.workers.dev`). You can also authenticate non-interactively in CI or AI coding agents via `JUMBY_TOKEN` (or `JUMBY_API_KEY`) and override the API endpoint with `JUMBY_API_URL`.

### Skills

```bash
jumby skills list [--json]
jumby skills read <slug> [file...] [--json]
jumby skills read jumby-game-validation player-funnel.md
```

List available skills, when to use them, and their referenced files. Read a skill's full Markdown and optionally append one or more referenced files by passing their paths after the slug. Use `--json` for structured output.

No login or game project is required. Both commands honor `--api-url <url>`, `JUMBY_API_URL`, or the API URL saved by `jumby login`, in that order, before falling back to the default.

### Project Initialization

```bash
# Scaffold a plain HTML + JavaScript game with no install or build step
jumby init my-game

# Opt in to Vite + TypeScript
jumby init my-game --yes --name "Space Runner" --template minimal

# Three.js or Multiplayer starters
jumby init my-3d-game --yes --template three
jumby init my-mp-game --yes --template multiplayer

# Pre-npm local SDK installation
jumby init my-game --yes --template minimal --sdk-path /path/to/jumby-sdk/packages/game-sdk

# In an existing project with package.json: only adds jumby.config.json
# and installs @jumby/game-sdk without touching your game code
jumby init --yes
```

The default `html` template serves and publishes the files in `game/` as-is. Edit `game/index.html` and `game/main.js`, and keep private or project-only files outside `game/`. The page loads the [hosted v1 SDK](https://jumby-runtime.spryntworks-support.workers.dev/sdk/v1/jumby-sdk.global.js) as `window.JumbySDK`. The CLI updates the generated `game/jumby-game-id.js` on publish; don't edit it by hand.

Supported `--template` values: `html`, `minimal`, `react`, `phaser`, `pixi`, `three`, `multiplayer`. All templates other than `html` use Vite + TypeScript and read the game ID from `jumby.config.json`. The `minimal` template has no rendering library or canvas.

### Local Development

```bash
jumby dev [--port 5173] [--shell-port 4173] [--no-shell]
```

Starts your game dev server alongside **Jumby Playtest** (`http://127.0.0.1:4173`). Switch between Desktop and Mobile viewports, mute or pause the game, and use **Reset Save** to start fresh. Write feedback in **Playtest notes** and use **Copy Notes** to share it with your AI agent. The health dot opens the Inspector, where you can simulate ads and view the SDK event log.

Level and currency controls appear when a compatible Jumby SDK reports them. Jumping to a level also requires a jump handler registered by the game. **Open 2nd Tab** appears after the game uses a multiplayer SDK operation; each tab receives its own local player ID. Create a room in the first tab, then join by code or quick-match in the second.

### Validation

```bash
jumby validate [--strict] [--skip-build-check] [--json]
```

Checks `jumby.config.json` (including optional `leaderboards`), SDK installation (for npm-based projects) and initialization/lifecycle/shell-hook wiring, build output & entry HTML, artifact asset-path rules, relative asset paths, file limits, forbidden files, symlinks, and configured assets.

### Build

```bash
jumby build [--validate] [--json]
```

Runs `build.command` from `jumby.config.json` and verifies `build.output` and `entry`. For a static project, set `build.command` to `null` to verify and serve the output directory without running a build command.

### Publish

```bash
jumby publish [--dry-run] [--skip-build] [--draft] [--archive] [--version <semver>] [--json]
```

If `jumby.config.json` has no `gameId`, publish creates the game (`POST /v1/games`) and saves the assigned ID before running the build. Use `--dry-run` to build, validate, and package locally without creating a game or uploading files. Use `--skip-build` only when your existing output is ready to upload.

After building and validating, publish syncs configured metadata and `splash` settings (`PATCH /v1/games/:gameId`) and cover image (`PUT /v1/games/:gameId/cover`), uploads build artifacts directly to R2 via signed URLs (`POST /v1/games/:gameId/artifacts`, with automatic ZIP fallback via `POST /v1/games/:gameId/uploads`), registers the build (`POST /v1/games/:gameId/builds`), and advances build state (`uploaded` -> `validating` -> `published` via `PATCH /v1/builds/:buildId`).

### Unpublish or delete

```bash
jumby unpublish [gameId] [--game-id <id>] [--api-url <url>]
jumby delete [gameId] [--game-id <id>] [--api-url <url>] [--yes]
```

Use `unpublish` to take a game offline without deleting it, or `delete` to remove it from Jumby. Both commands require authentication and use the `gameId` in `jumby.config.json` by default. You can target a different game or run outside a project by supplying a positional game ID or `--game-id`; the flag takes precedence if both are supplied.

Delete prompts for confirmation. Pass `--yes` to skip the prompt; it is required in non-interactive environments. Neither command modifies your local files or clears the ID from `jumby.config.json`.

## `jumby.config.json`

```json
{
  "schemaVersion": 1,
  "name": "My Game",
  "slug": "my-game",
  "description": "Fast-paced arcade runner.",
  "category": "arcade",
  "tags": ["runner", "endless"],
  "splash": {
    "mode": "platform",
    "backgroundColor": "#101828",
    "accentColor": "#22c55e",
    "showCover": true
  },
  "engine": "custom",
  "entry": "dist/index.html",
  "sdk": {
    "package": "@jumby/game-sdk",
    "version": "^1.0.0"
  },
  "build": {
    "command": "npm run build",
    "output": "dist"
  },
  "leaderboards": [
    {
      "id": "high_scores",
      "name": "High Scores",
      "sort": "desc",
      "period": "all_time"
    }
  ]
}
```

## Development

```bash
npm install
npm run typecheck
npm run lint
npm run build
npm test
```
