import pc from "picocolors";
import { JumbyApiClient, type FetchLike } from "../lib/api-client.js";
import {
  resolveAuth,
  saveStoredCredentials,
  type AuthUser,
} from "../lib/auth.js";
import { CliError, printJson } from "../lib/output.js";

export interface WhoamiOptions {
  apiUrl?: string;
  offline?: boolean;
  json?: boolean;
  fetchFn?: FetchLike;
}

export interface WhoamiResult {
  authenticated: boolean;
  apiUrl: string;
  source: "env" | "file";
  user?: AuthUser;
}

export async function runWhoami(
  options: WhoamiOptions = {}
): Promise<WhoamiResult> {
  const auth = await resolveAuth({ apiUrl: options.apiUrl });
  if (!auth) {
    throw new CliError("Not logged in.", {
      hint: "Run `jumby login` or set the JUMBY_TOKEN environment variable.",
    });
  }

  let user = auth.user;
  if (!options.offline) {
    const client = new JumbyApiClient({
      apiUrl: auth.apiUrl,
      token: auth.token,
      fetchFn: options.fetchFn,
    });
    user = await client.getMe();
    if (auth.source === "file") {
      await saveStoredCredentials({
        token: auth.token,
        apiUrl: auth.apiUrl,
        user,
        savedAt: new Date().toISOString(),
      });
    }
  }

  const result: WhoamiResult = {
    authenticated: true,
    apiUrl: auth.apiUrl,
    source: auth.source,
    user,
  };

  if (options.json) {
    printJson(result);
  } else {
    const identity =
      user?.email || user?.handle || user?.name || user?.id || "(authenticated)";
    console.log(`${pc.bold(identity)}`);
    if (user?.id) {
      console.log(`  id:     ${user.id}`);
    }
    if (user?.handle) {
      console.log(`  handle: @${user.handle}`);
    }
    console.log(`  api:    ${auth.apiUrl}`);
    console.log(`  source: ${auth.source}`);
  }

  return result;
}
