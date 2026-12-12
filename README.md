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

The default `minimal` template scaffolds a Vite + TypeScript project (`index.html`, `src/main.ts`, `vite.config.ts`, `jumby.config.json`) with `@jumby/game-sdk` wired up and no rendering library or `<canvas>` assumed. Supported `--template` values: `minimal`, `react`, `phaser`, `pixi`.

### Local Development

```bash
jumby dev [--port 5173] [--shell-port 4173] [--no-shell]
```

Starts your game dev server alongside a local Jumby Player Shell emulator (`http://127.0.0.1:4173`) that hosts your game in a sandboxed iframe and logs `@jumby/game-sdk` bridge events.

### Validation

```bash
jumby validate [--strict] [--skip-build-check] [--json]
```

Checks `jumby.config.json`, `@jumby/game-sdk` dependency and initialization/lifecycle wiring, build output & entry HTML, relative asset paths, file limits, forbidden files, symlinks, and configured assets.

### Build

```bash
jumby build [--validate] [--json]
```

Runs `build.command` from `jumby.config.json` and verifies `build.output` and `entry`.

### Publish

```bash
jumby publish [--dry-run] [--skip-build] [--draft] [--version <semver>] [--json]
```

Runs `build` and local `validate` checks, packages the build output into a deterministic ZIP with SHA-256 checksum, requests a signed R2 upload URL from the Jumby API, uploads directly to R2, and finalizes the release.

## `jumby.config.json`

```json
{
  "schemaVersion": 1,
  "name": "My Game",
  "slug": "my-game",
  "engine": "custom",
  "entry": "dist/index.html",
  "sdk": {
    "package": "@jumby/game-sdk",
    "version": "^0.1.0"
  },
  "build": {
    "command": "npm run build",
    "output": "dist"
  }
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
