import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  CONFIG_FILENAME,
  DEFAULT_SDK_VERSION,
  SDK_PACKAGE_NAME,
} from "./constants.js";

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LEADERBOARD_ID_REGEX = /^[a-z0-9][a-z0-9_-]*$/;
const HEX_COLOR_REGEX = /^#[0-9a-f]{6}$/i;

const hexColorSchema = z
  .string()
  .regex(HEX_COLOR_REGEX, "Color must be a 6-digit hex value like #1a2b3c")
  .transform((color) => color.toLowerCase());

export const splashConfigSchema = z
  .object({
    mode: z.enum(["platform", "custom"]).optional(),
    backgroundColor: hexColorSchema.optional(),
    accentColor: hexColorSchema.optional(),
    showCover: z.boolean().optional(),
  })
  .strict();

export type SplashConfig = z.infer<typeof splashConfigSchema>;

export const progressionModeSchema = z.enum(["none", "levels"]);

export type ProgressionMode = z.infer<typeof progressionModeSchema>;

export const leaderboardDefinitionSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, "Leaderboard id must not be empty")
    .max(64, "Leaderboard id must be 64 characters or fewer")
    .regex(
      LEADERBOARD_ID_REGEX,
      "Leaderboard id must be lowercase alphanumeric with hyphens or underscores"
    ),
  name: z
    .string()
    .trim()
    .min(1, "Leaderboard name must not be empty")
    .max(100, "Leaderboard name must be 100 characters or fewer"),
  sort: z.enum(["desc", "asc"]).default("desc"),
  period: z
    .enum(["all_time", "daily", "weekly", "monthly"])
    .default("all_time"),
});

export type LeaderboardDefinition = z.infer<typeof leaderboardDefinitionSchema>;

export const jumbyConfigSchema = z
  .object({
    schemaVersion: z.literal(1),
    name: z
      .string()
      .trim()
      .min(1, "Game name must not be empty")
      .max(120, "Game name must be 120 characters or fewer"),
    slug: z
      .string()
      .trim()
      .min(2, "Game slug must be at least 2 characters")
      .max(80, "Game slug must be 80 characters or fewer")
      .regex(
        SLUG_REGEX,
        "Game slug must be lowercase kebab-case (letters, numbers, and hyphens)"
      ),
    gameId: z.string().trim().min(1).optional(),
    description: z
      .string()
      .trim()
      .min(1, "Description must not be empty")
      .max(1000, "Description must be 1000 characters or fewer")
      .optional(),
    category: z
      .string()
      .trim()
      .min(1, "Category must not be empty")
      .max(40, "Category must be 40 characters or fewer")
      .optional(),
    tags: z
      .array(
        z
          .string()
          .trim()
          .min(1, "Tag must not be empty")
          .max(24, "Tag must be 24 characters or fewer")
      )
      .max(10, "At most 10 tags are allowed")
      .transform((tags) => [...new Set(tags)])
      .optional(),
    splash: splashConfigSchema.optional(),
    progression: progressionModeSchema.optional(),
    engine: z.string().trim().min(1).default("custom"),
    entry: z
      .string()
      .trim()
      .min(1, "Entry point must not be empty")
      .default("dist/index.html"),
    sdk: z.object({
      package: z.literal(SDK_PACKAGE_NAME, {
        errorMap: () => ({
          message: `SDK package must be "${SDK_PACKAGE_NAME}"`,
        }),
      }),
      version: z.string().trim().min(1, "SDK version range must not be empty"),
    }),
    build: z.object({
      command: z.string().trim().min(1, "Build command must not be empty").nullable(),
      output: z
        .string()
        .trim()
        .min(1, "Build output directory must not be empty"),
    }),
    assets: z
      .object({
        cover: z.string().trim().min(1).optional(),
        screenshots: z.array(z.string().trim().min(1)).max(10).optional(),
      })
      .optional(),
    runtime: z
      .object({
        orientation: z.enum(["any", "landscape", "portrait"]).optional(),
        mobile: z.boolean().optional(),
        maxBundleSizeMb: z.number().positive().max(100).optional(),
      })
      .optional(),
    leaderboards: z.array(leaderboardDefinitionSchema).max(20).optional(),
  })
  .superRefine((cfg, ctx) => {
    if (!cfg.leaderboards) return;
    const seen = new Set<string>();
    cfg.leaderboards.forEach((lb, index) => {
      if (seen.has(lb.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["leaderboards", index, "id"],
          message: `Duplicate leaderboard id "${lb.id}"`,
        });
      }
      seen.add(lb.id);
    });
  });

export type JumbyConfig = z.infer<typeof jumbyConfigSchema>;

export function slugify(input: string): string {
  const normalized = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (normalized.length >= 2) {
    return normalized.slice(0, 64).replace(/-+$/, "");
  }
  return "jumby-game";
}

export function createDefaultConfig(params: {
  name: string;
  slug?: string;
  engine?: string;
  buildCommand?: string | null;
  buildOutput?: string;
  entry?: string;
  sdkVersion?: string;
  progression?: ProgressionMode;
  leaderboards?: LeaderboardDefinition[];
}): JumbyConfig {
  const output = params.buildOutput ?? "dist";
  return {
    schemaVersion: 1,
    name: params.name,
    slug: params.slug ?? slugify(params.name),
    engine: params.engine ?? "custom",
    entry: params.entry ?? path.posix.join(output, "index.html"),
    sdk: {
      package: SDK_PACKAGE_NAME,
      version: params.sdkVersion ?? DEFAULT_SDK_VERSION,
    },
    build: {
      command: params.buildCommand === undefined ? "npm run build" : params.buildCommand,
      output,
    },
    ...(params.progression ? { progression: params.progression } : {}),
    ...(params.leaderboards ? { leaderboards: params.leaderboards } : {}),
  };
}

export function getConfigPath(projectDir: string): string {
  return path.join(projectDir, CONFIG_FILENAME);
}

export interface LoadConfigResult {
  config?: JumbyConfig;
  configPath: string;
  raw?: unknown;
  errors: string[];
  exists: boolean;
}

export async function loadConfig(projectDir: string): Promise<LoadConfigResult> {
  const configPath = getConfigPath(projectDir);
  let text: string;
  try {
    text = await readFile(configPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        configPath,
        exists: false,
        errors: [
          `Missing ${CONFIG_FILENAME} in ${projectDir}. Run "jumby init" to create one.`,
        ],
      };
    }
    return {
      configPath,
      exists: false,
      errors: [`Failed to read ${CONFIG_FILENAME}: ${(err as Error).message}`],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return {
      configPath,
      exists: true,
      errors: [`Invalid JSON in ${CONFIG_FILENAME}: ${(err as Error).message}`],
    };
  }

  const result = jumbyConfigSchema.safeParse(parsed);
  if (!result.success) {
    return {
      configPath,
      exists: true,
      raw: parsed,
      errors: formatZodErrors(result.error),
    };
  }

  return {
    config: result.data,
    configPath,
    raw: parsed,
    errors: [],
    exists: true,
  };
}

export async function writeConfig(
  projectDir: string,
  config: JumbyConfig
): Promise<string> {
  const configPath = getConfigPath(projectDir);
  const validated = jumbyConfigSchema.parse(config);
  await writeFile(configPath, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
  return configPath;
}

export function formatZodErrors(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const field = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `${field}: ${issue.message}`;
  });
}
