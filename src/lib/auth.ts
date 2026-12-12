import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CREDENTIALS_FILENAME, DEFAULT_API_URL } from "./constants.js";

export interface AuthUser {
  id: string;
  email?: string;
  name?: string;
  handle?: string;
}

export interface StoredCredentials {
  token: string;
  apiUrl: string;
  user?: AuthUser;
  savedAt: string;
}

export interface ResolvedAuth {
  token: string;
  apiUrl: string;
  source: "env" | "file";
  user?: AuthUser;
}

export function getConfigDir(): string {
  if (process.env.JUMBY_CONFIG_DIR) {
    return path.resolve(process.env.JUMBY_CONFIG_DIR);
  }
  if (process.env.XDG_CONFIG_HOME) {
    return path.join(process.env.XDG_CONFIG_HOME, "jumby");
  }
  return path.join(os.homedir(), ".config", "jumby");
}

export function getCredentialsPath(): string {
  return path.join(getConfigDir(), CREDENTIALS_FILENAME);
}

export function normalizeApiUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

export async function loadStoredCredentials(): Promise<StoredCredentials | null> {
  const credPath = getCredentialsPath();
  try {
    const raw = await readFile(credPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<StoredCredentials>;
    if (!parsed.token || typeof parsed.token !== "string") {
      return null;
    }
    return {
      token: parsed.token,
      apiUrl: normalizeApiUrl(parsed.apiUrl || DEFAULT_API_URL),
      user: parsed.user,
      savedAt: parsed.savedAt || new Date().toISOString(),
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    return null;
  }
}

export async function saveStoredCredentials(
  creds: StoredCredentials
): Promise<string> {
  const configDir = getConfigDir();
  const credPath = getCredentialsPath();
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const normalized: StoredCredentials = {
    ...creds,
    apiUrl: normalizeApiUrl(creds.apiUrl),
    savedAt: creds.savedAt || new Date().toISOString(),
  };
  await writeFile(credPath, `${JSON.stringify(normalized, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    await chmod(credPath, 0o600);
  } catch {
    // Ignore chmod failures on filesystems that don't support POSIX modes.
  }
  return credPath;
}

export async function clearStoredCredentials(): Promise<boolean> {
  const credPath = getCredentialsPath();
  try {
    await rm(credPath, { force: false });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw err;
  }
}

export async function resolveAuth(options?: {
  apiUrl?: string;
}): Promise<ResolvedAuth | null> {
  const envToken = process.env.JUMBY_TOKEN || process.env.JUMBY_API_KEY;
  const stored = await loadStoredCredentials();
  const apiUrl = normalizeApiUrl(
    options?.apiUrl ||
      process.env.JUMBY_API_URL ||
      stored?.apiUrl ||
      DEFAULT_API_URL
  );

  if (envToken) {
    return {
      token: envToken.trim(),
      apiUrl,
      source: "env",
    };
  }

  if (stored) {
    return {
      token: stored.token,
      apiUrl,
      source: "file",
      user: stored.user,
    };
  }

  return null;
}

export async function resolveApiUrl(override?: string): Promise<string> {
  if (override) {
    return normalizeApiUrl(override);
  }
  if (process.env.JUMBY_API_URL) {
    return normalizeApiUrl(process.env.JUMBY_API_URL);
  }
  const stored = await loadStoredCredentials();
  return normalizeApiUrl(stored?.apiUrl || DEFAULT_API_URL);
}
