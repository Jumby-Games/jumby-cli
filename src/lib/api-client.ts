import type { AuthUser } from "./auth.js";
import { normalizeApiUrl } from "./auth.js";
import type { JumbyConfig } from "./config.js";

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

export interface CreateBuildUploadRequest {
  name: string;
  slug: string;
  gameId?: string;
  version?: string;
  checksumSha256: string;
  sizeBytes: number;
  uncompressedBytes: number;
  fileCount: number;
  config: JumbyConfig;
}

export interface CreateBuildUploadResponse {
  buildId: string;
  gameId: string;
  version: string;
  status: "uploading" | "uploaded" | "validating" | "published" | "failed";
  uploadUrl: string;
  uploadMethod?: "PUT" | "POST";
  uploadHeaders?: Record<string, string>;
  r2Key?: string;
}

export interface CompleteBuildUploadRequest {
  checksumSha256: string;
  sizeBytes: number;
  fileCount: number;
  publish: boolean;
  validationReport: {
    valid: boolean;
    errorCount: number;
    warningCount: number;
    issues: Array<{
      code: string;
      severity: "error" | "warning";
      message: string;
    }>;
  };
}

export type BuildState =
  | "uploading"
  | "uploaded"
  | "validating"
  | "published"
  | "failed";

export interface BuildStatusResponse {
  buildId: string;
  gameId?: string;
  version?: string;
  status: BuildState;
  releaseId?: string;
  playUrl?: string;
  dashboardUrl?: string;
  errors?: string[];
}

export interface JumbyApiClientOptions {
  apiUrl: string;
  token?: string;
  fetchFn?: FetchLike;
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

  async createBuildUpload(
    slug: string,
    payload: CreateBuildUploadRequest
  ): Promise<CreateBuildUploadResponse> {
    return this.requestJson<CreateBuildUploadResponse>(
      "POST",
      `/v1/games/${encodeURIComponent(slug)}/builds`,
      payload
    );
  }

  async uploadArtifactToR2(
    uploadUrl: string,
    artifact: Buffer,
    uploadHeaders?: Record<string, string>,
    method: "PUT" | "POST" = "PUT"
  ): Promise<void> {
    const headers: Record<string, string> = {
      "Content-Type": "application/zip",
      "Content-Length": String(artifact.byteLength),
      ...uploadHeaders,
    };

    let response: Response;
    try {
      response = await this.fetchFn(uploadUrl, {
        method,
        headers,
        body: artifact,
      });
    } catch (err) {
      throw new JumbyApiError(
        `Failed to upload build archive to R2: ${(err as Error).message}`,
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

  async completeBuildUpload(
    slug: string,
    buildId: string,
    payload: CompleteBuildUploadRequest
  ): Promise<BuildStatusResponse> {
    return this.requestJson<BuildStatusResponse>(
      "POST",
      `/v1/games/${encodeURIComponent(slug)}/builds/${encodeURIComponent(buildId)}/complete`,
      payload
    );
  }

  async getBuildStatus(
    slug: string,
    buildId: string
  ): Promise<BuildStatusResponse> {
    return this.requestJson<BuildStatusResponse>(
      "GET",
      `/v1/games/${encodeURIComponent(slug)}/builds/${encodeURIComponent(buildId)}`
    );
  }
}
