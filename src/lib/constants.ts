export const DEFAULT_API_URL =
  "https://jumby-api.spryntworks-support.workers.dev";
export const DEFAULT_STUDIO_URL =
  "https://jumby-web.spryntworks-support.workers.dev/studio";
export const DEFAULT_SHELL_ORIGIN =
  "https://jumby-web.spryntworks-support.workers.dev";
export const DEFAULT_PLAY_BASE_URL =
  "https://jumby-web.spryntworks-support.workers.dev/games";

export const CONFIG_FILENAME = "jumby.config.json";
export const CREDENTIALS_FILENAME = "credentials.json";

export const BRIDGE_CHANNEL = "jumby" as const;
export const PROTOCOL_VERSION = 1 as const;
export const SDK_MAJOR_VERSION = 1 as const;

export const SDK_PACKAGE_NAME = "@jumby/game-sdk";
export const DEFAULT_SDK_VERSION = "^1.0.0";
export const HOSTED_SDK_URL =
  "https://jumby-runtime.spryntworks-support.workers.dev/sdk/v1/jumby-sdk.global.js";
export const STATIC_GAME_ID_SCRIPT = "jumby-game-id.js";

export const DEFAULT_MAX_BUNDLE_SIZE_BYTES = 50 * 1024 * 1024;
export const PLATFORM_MAX_BUNDLE_SIZE_BYTES = 100 * 1024 * 1024;
export const MAX_SINGLE_FILE_SIZE_BYTES = 25 * 1024 * 1024;
export const MAX_COVER_SIZE_BYTES = 5 * 1024 * 1024;
export const MAX_FILE_COUNT = 1000;
export const MAX_ARTIFACT_FILE_COUNT = 250;

export const SUPPORTED_ENGINES = [
  "custom",
  "phaser",
  "pixi",
  "canvas",
  "three",
  "playcanvas",
  "react",
] as const;

export const DEFAULT_TEMPLATE = "html";
export const SUPPORTED_TEMPLATES = [
  DEFAULT_TEMPLATE,
  "minimal",
  "react",
  "phaser",
  "pixi",
  "three",
  "multiplayer",
] as const;

export type SupportedTemplate = (typeof SUPPORTED_TEMPLATES)[number];
