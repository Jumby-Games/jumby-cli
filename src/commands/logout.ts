import { JumbyApiClient, type FetchLike } from "../lib/api-client.js";
import {
  clearStoredCredentials,
  loadStoredCredentials,
} from "../lib/auth.js";
import { logInfo, logSuccess, logWarn, printJson } from "../lib/output.js";

export interface LogoutOptions {
  json?: boolean;
  fetchFn?: FetchLike;
}

export interface LogoutResult {
  loggedOut: boolean;
  hadStoredCredentials: boolean;
  envTokenActive: boolean;
}

export async function runLogout(
  options: LogoutOptions = {}
): Promise<LogoutResult> {
  const stored = await loadStoredCredentials();
  if (stored) {
    try {
      const client = new JumbyApiClient({
        apiUrl: stored.apiUrl,
        token: stored.token,
        fetchFn: options.fetchFn,
      });
      await client.logout();
    } catch {
      // Best-effort remote revocation; always clear local credentials.
    }
  }

  const removed = await clearStoredCredentials();
  const envTokenActive = Boolean(
    process.env.JUMBY_TOKEN || process.env.JUMBY_API_KEY
  );

  const result: LogoutResult = {
    loggedOut: true,
    hadStoredCredentials: removed,
    envTokenActive,
  };

  if (options.json) {
    printJson(result);
  } else {
    if (removed) {
      logSuccess("Logged out and removed local credentials.");
    } else {
      logInfo("No stored credentials found.");
    }
    if (envTokenActive) {
      logWarn(
        "JUMBY_TOKEN or JUMBY_API_KEY is set in your environment and will still be used."
      );
    }
  }

  return result;
}
