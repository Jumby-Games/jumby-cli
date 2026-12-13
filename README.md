# @jumby/cli

Official CLI for creating, developing, validating, building, and publishing browser games on [Jumby](https://jumby.gg).

## Installation

```bash
npm install -g @jumby/cli
```

Requires Node.js 20 or later.

## Commands

### Authentication

```bash
jumby login [--token <token>] [--api-url <url>]
jumby logout
jumby whoami [--offline] [--json]
```

You can also authenticate non-interactively in CI or AI coding agents via `JUMBY_TOKEN` (or `JUMBY_API_KEY`) and override the API endpoint with `JUMBY_API_URL`.

### Project Initialization

```bash
# Scaffold a minimal Vite + TypeScript game project in a new folder
jumby init my-game

# Non-interactive mode for AI agents / CI
jumby init my-game --yes --name "Space Runner" --template minimal

# In an existing project with package.json: only adds jumby.config.json
# and installs @jumby/game-sdk without touching your game code
jumby init --yes
```

The default `minimal` template scaffolds a Vite + TypeScript project (`index.html`, `src/main.ts`, `vite.config.ts`, `jumby.config.json`) using the v1 `@jumby/game-sdk` singleton (`import { jumby } from "@jumby/game-sdk"`) with `jumby.initialize`, lifecycle calls (`ready`, `start`), and shell hooks (`game.pause`, `game.resume`, `game.audioMute`), with no rendering library or `<canvas>` assumed. Supported `--template` values: `minimal`, `react`, `phaser`, `pixi`.

### Local Development

```bash
jumby dev [--port 5173] [--shell-port 4173] [--no-shell]
```

Starts your game dev server alongside a local Jumby Player Shell emulator (`http://127.0.0.1:4173`) implementing the full v1 `@jumby/protocol` bridge: `sdk.initialize`, strict lifecycle transitions, shell pause/resume/audio-mute controls, `save.*`, `analytics.track`, simulated `ads.showCommercial`/`showRewarded` overlays with reward & cooldown toggles, `player.*`, `share.*`, and local mock `leaderboards.*`.

### Validation

```bash
jumby validate [--strict] [--skip-build-check] [--json]
```

Checks `jumby.config.json` (including optional `leaderboards`), `@jumby/game-sdk` v1 dependency and initialization/lifecycle/shell-hook wiring, build output & entry HTML, artifact asset-path rules, relative asset paths, file limits, forbidden files, symlinks, and configured assets.

### Build

```bash
jumby build [--validate] [--json]
```

Runs `build.command` from `jumby.config.json` and verifies `build.output` and `entry`.

### Publish

```bash
jumby publish [--dry-run] [--skip-build] [--draft] [--archive] [--version <semver>] [--json]
```

Runs `build` and local `validate` checks, ensures the game exists (`POST /v1/games`), syncs configured metadata and `splash` settings (`PATCH /v1/games/:gameId`) and cover image (`PUT /v1/games/:gameId/cover`), uploads build artifacts directly to R2 via signed URLs (`POST /v1/games/:gameId/artifacts`, with automatic ZIP fallback via `POST /v1/games/:gameId/uploads`), registers the build (`POST /v1/games/:gameId/builds`), and advances build state (`uploaded` -> `validating` -> `published` via `PATCH /v1/builds/:buildId`).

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
