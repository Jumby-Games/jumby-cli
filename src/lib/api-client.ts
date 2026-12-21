import type { AuthUser } from "./auth.js";
import { normalizeApiUrl } from "./auth.js";
import type { SplashConfig } from "./config.js";

export type FetchLike = typeof fetch;

export class JumbyApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: unknown;

  constructor(
    message: string,
    status: number,
    code?: string,
    details?: unknown
  ) {
    super(message);
    this.name = "JumbyApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface DeviceAuthStartResponse {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  expiresIn: number;
  interval: number;
}

export interface DeviceAuthPollResponse {
  status: "pending" | "approved" | "expired" | "denied";
  token?: string;
  user?: AuthUser;
}

export interface SkillSummary {
  slug: string;
  title: string;
  description: string;
  whenToUse: string;
  referencedFiles: string[];
}

export interface SkillDetail extends SkillSummary {
  markdown: string;
  files: { path: string; markdown: string }[];
}

export interface GameMetadataPatch {
  description?: string | null;
  category?: string | null;
  tags?: string[];
  splash?: SplashConfig | null;
}

export interface GameRecord {
  id: string;
  creatorId?: string;
  name: string;
  slug: string;
  description?: string | null;
  category?: string | null;
  tags?: string[];
  coverImage?: string | null;
  splash?: SplashConfig | null;
  createdAt?: string;
  publishedAt?: string | null;
}

export interface ArtifactUploadTarget {
  path: string;
  url: string;
}

export interface RequestArtifactUploadsResponse {
  buildId: string;
  uploads: ArtifactUploadTarget[];
  headers?: Record<string, string>;
}

export interface RequestZipUploadResponse {
  buildId: string;
  uploadUrl: string;
  headers?: Record<string, string>;
}

export type BuildState =
  | "uploading"
  | "uploaded"
  | "validating"
  | "preview"
  | "published"
  | "failed";

export interface BuildRecord {
  id: string;
  gameId: string;
  objectKey?: string;
  status: BuildState;
  version?: string;
  releaseId?: string;
  playUrl?: string;
  dashboardUrl?: string;
  createdAt?: string;
}

export interface CreatePlaytestResponse {
  build: BuildRecord;
  playtest: {
    id: string;
    token: string;
    expiresAt: string;
  };
}

export interface JumbyApiClientOptions {
  apiUrl: string;
  token?: string;
  fetchFn?: FetchLike;
}

const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json",
  wasm: "application/wasm",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  ico: "image/x-icon",
  avif: "image/avif",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  mp4: "video/mp4",
  webm: "video/webm",
  woff: "font/woff",
  woff2: "font/woff2",
  txt: "text/plain; charset=utf-8",
  zip: "application/zip",
};

export function contentTypeForPath(relativePath: string): string {
  const ext = relativePath.split(".").at(-1)?.toLowerCase() ?? "";
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

export class JumbyApiClient {
  readonly apiUrl: string;
  private readonly token?: string;
  private readonly fetchFn: FetchLike;

  constructor(options: JumbyApiClientOptions) {
    this.apiUrl = normalizeApiUrl(options.apiUrl);
    this.token = options.token;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
  }

  private async requestJson<T>(
    method: string,
    pathname: string,
    body?: unknown
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": "@jumby/cli/0.1.0",
    };

    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    const url = `${this.apiUrl}${pathname}`;
    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      throw new JumbyApiError(
        `Unable to reach Jumby API at ${this.apiUrl}: ${(err as Error).message}`,
        0,
        "NETWORK_ERROR"
      );
    }

    const text = await response.text();
    let parsed: unknown = undefined;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const obj =
        parsed && typeof parsed === "object"
          ? (parsed as Record<string, unknown>)
          : undefined;
      const message =
        (typeof obj?.message === "string" && obj.message) ||
        (typeof obj?.error === "string" && obj.error) ||
        `Jumby API request failed (${response.status} ${response.statusText})`;
      const code = typeof obj?.code === "string" ? obj.code : undefined;
      throw new JumbyApiError(message, response.status, code, parsed);
    }

    return parsed as T;
  }

  async listSkills(): Promise<{ skills: SkillSummary[] }> {
    return this.requestJson("GET", "/v1/skills");
  }

  async readSkill(slug: string, files: string[] = []): Promise<{ skill: SkillDetail }> {
    const params = new URLSearchParams();
    if (files.length) {
      params.set(files.length === 1 ? "file" : "files", files.join(","));
    }
    const query = files.length ? `?${params}` : "";
    return this.requestJson("GET", `/v1/skills/${encodeURIComponent(slug)}${query}`);
  }

  async getMe(): Promise<AuthUser> {
    const res = await this.requestJson<AuthUser | { user: AuthUser }>(
      "GET",
      "/v1/auth/me"
    );
    if ("user" in res && res.user) {
      return res.user;
    }
    return res as AuthUser;
  }

  async startDeviceAuth(): Promise<DeviceAuthStartResponse> {
    return this.requestJson<DeviceAuthStartResponse>(
      "POST",
      "/v1/auth/cli/device",
      {}
    );
  }

  async pollDeviceAuth(deviceCode: string): Promise<DeviceAuthPollResponse> {
    return this.requestJson<DeviceAuthPollResponse>(
      "POST",
      "/v1/auth/cli/token",
      { deviceCode }
    );
  }

  async logout(): Promise<void> {
    await this.requestJson<unknown>("POST", "/v1/auth/cli/logout", {});
  }

  async createGame(input: { name: string; slug: string }): Promise<GameRecord> {
    return this.requestJson<GameRecord>("POST", "/v1/games", input);
  }

  async getGame(gameId: string): Promise<GameRecord> {
    return this.requestJson<GameRecord>("GET", `/v1/games/${encodeURIComponent(gameId)}`);
  }

  async unpublishGame(gameId: string): Promise<void> {
    await this.requestJson<void>(
      "POST",
      `/v1/games/${encodeURIComponent(gameId)}/unpublish`
    );
  }

  async deleteGame(gameId: string): Promise<void> {
    await this.requestJson<void>(
      "DELETE",
      `/v1/games/${encodeURIComponent(gameId)}`
    );
  }

  async updateGameMetadata(
    gameId: string,
    metadata: GameMetadataPatch
  ): Promise<GameRecord> {
    return this.requestJson<GameRecord>(
      "PATCH",
      `/v1/games/${encodeURIComponent(gameId)}`,
      metadata
    );
  }

  async uploadGameCover(
    gameId: string,
    body: Buffer,
    contentType: string
  ): Promise<GameRecord> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": contentType,
      "Content-Length": String(body.byteLength),
      "User-Agent": "@jumby/cli/0.1.0",
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    const url = `${this.apiUrl}/v1/games/${encodeURIComponent(gameId)}/cover`;
    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method: "PUT",
        headers,
        body,
      });
    } catch (err) {
      throw new JumbyApiError(
        `Unable to reach Jumby API at ${this.apiUrl}: ${(err as Error).message}`,
        0,
        "NETWORK_ERROR"
      );
    }

    const text = await response.text();
    let parsed: unknown = undefined;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const obj =
        parsed && typeof parsed === "object"
          ? (parsed as Record<string, unknown>)
          : undefined;
      const message =
        (typeof obj?.message === "string" && obj.message) ||
        (typeof obj?.error === "string" && obj.error) ||
        `Cover upload failed (${response.status} ${response.statusText})`;
      const code = typeof obj?.code === "string" ? obj.code : undefined;
      throw new JumbyApiError(message, response.status, code, parsed);
    }

    return parsed as GameRecord;
  }

  async requestArtifactUploads(
    gameId: string,
    files: string[]
  ): Promise<RequestArtifactUploadsResponse> {
    return this.requestJson<RequestArtifactUploadsResponse>(
      "POST",
      `/v1/games/${encodeURIComponent(gameId)}/artifacts`,
      { files }
    );
  }

  async requestZipUpload(gameId: string): Promise<RequestZipUploadResponse> {
    return this.requestJson<RequestZipUploadResponse>(
      "POST",
      `/v1/games/${encodeURIComponent(gameId)}/uploads`,
      {}
    );
  }

  async uploadToSignedUrl(
    uploadUrl: string,
    body: Buffer,
    contentType: string,
    uploadHeaders?: Record<string, string>,
    method: "PUT" | "POST" = "PUT"
  ): Promise<void> {
    const headers: Record<string, string> = {
      "Content-Type": contentType,
      "Content-Length": String(body.byteLength),
      ...uploadHeaders,
    };

    let response: Response;
    try {
      response = await this.fetchFn(uploadUrl, {
        method,
        headers,
        body,
      });
    } catch (err) {
      throw new JumbyApiError(
        `Failed to upload to R2: ${(err as Error).message}`,
        0,
        "R2_UPLOAD_NETWORK_ERROR"
      );
    }

    if (!response.ok) {
      const bodyText = await response.text().catch(() => "");
      throw new JumbyApiError(
        `R2 upload failed (${response.status} ${response.statusText})${bodyText ? `: ${bodyText.slice(0, 200)}` : ""}`,
        response.status,
        "R2_UPLOAD_FAILED"
      );
    }
  }

  async registerBuild(gameId: string, buildId: string): Promise<BuildRecord> {
    return this.requestJson<BuildRecord>(
      "POST",
      `/v1/games/${encodeURIComponent(gameId)}/builds`,
      { buildId }
    );
  }

  async createPlaytest(gameId: string, buildId: string): Promise<CreatePlaytestResponse> {
    return this.requestJson<CreatePlaytestResponse>(
      "POST",
      `/v1/games/${encodeURIComponent(gameId)}/playtests`,
      { buildId }
    );
  }

  async getBuild(buildId: string): Promise<BuildRecord> {
    return this.requestJson<BuildRecord>(
      "GET",
      `/v1/builds/${encodeURIComponent(buildId)}`
    );
  }

  async advanceBuild(
    buildId: string,
    status: "validating" | "published"
  ): Promise<BuildRecord> {
    return this.requestJson<BuildRecord>(
      "PATCH",
      `/v1/builds/${encodeURIComponent(buildId)}`,
      { status }
    );
  }
}
