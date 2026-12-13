export const DEFAULT_API_URL = "https://api.jumby.gg";
export const DEFAULT_STUDIO_URL = "https://studio.jumby.gg";
export const DEFAULT_PLAY_BASE_URL = "https://jumby.gg/games";

export const CONFIG_FILENAME = "jumby.config.json";
export const CREDENTIALS_FILENAME = "credentials.json";

export const BRIDGE_CHANNEL = "jumby" as const;
export const PROTOCOL_VERSION = 1 as const;
export const SDK_MAJOR_VERSION = 1 as const;

export const SDK_PACKAGE_NAME = "@jumby/game-sdk";
export const DEFAULT_SDK_VERSION = "^1.0.0";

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

export const SUPPORTED_TEMPLATES = [
  "minimal",
  "react",
  "phaser",
  "pixi",
] as const;

export type SupportedTemplate = (typeof SUPPORTED_TEMPLATES)[number];
