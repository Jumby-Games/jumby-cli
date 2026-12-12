import pc from "picocolors";
import { JumbyApiClient, type FetchLike } from "../lib/api-client.js";
import {
  resolveApiUrl,
  saveStoredCredentials,
  type AuthUser,
} from "../lib/auth.js";
import { CliError, logInfo, logSuccess, printJson } from "../lib/output.js";

export interface LoginOptions {
  token?: string;
  apiUrl?: string;
  verify?: boolean;
  json?: boolean;
  fetchFn?: FetchLike;
  sleepFn?: (ms: number) => Promise<void>;
}

export interface LoginResult {
  authenticated: boolean;
  apiUrl: string;
  credentialsPath: string;
  user?: AuthUser;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export async function runLogin(options: LoginOptions): Promise<LoginResult> {
  const apiUrl = await resolveApiUrl(options.apiUrl);
  const shouldVerify = options.verify !== false;

  if (options.token) {
    const token = options.token.trim();
    if (!token) {
      throw new CliError("Token must not be empty.");
    }

    let user: AuthUser | undefined;
    if (shouldVerify) {
      const client = new JumbyApiClient({
        apiUrl,
        token,
        fetchFn: options.fetchFn,
      });
      user = await client.getMe();
    }

    const credentialsPath = await saveStoredCredentials({
      token,
      apiUrl,
      user,
      savedAt: new Date().toISOString(),
    });

    const result: LoginResult = {
      authenticated: true,
      apiUrl,
      credentialsPath,
      user,
    };

    if (options.json) {
      printJson(result);
    } else {
      const label = user?.email || user?.handle || user?.name || user?.id;
      logSuccess(
        label
          ? `Logged in as ${pc.bold(label)} (${apiUrl})`
          : `Credentials saved for ${apiUrl}`
      );
    }

    return result;
  }

  if (!process.stdin.isTTY && !options.fetchFn) {
    throw new CliError("Interactive login requires a TTY.", {
      hint: "Pass --token <token> or set the JUMBY_TOKEN environment variable.",
    });
  }

  const client = new JumbyApiClient({
    apiUrl,
    fetchFn: options.fetchFn,
  });

  const device = await client.startDeviceAuth();
  if (!options.json) {
    logInfo(`Open ${pc.underline(device.verificationUrl)} in your browser.`);
    logInfo(`Enter verification code: ${pc.bold(device.userCode)}`);
    logInfo("Waiting for authorization...");
  }

  const sleep = options.sleepFn ?? defaultSleep;
  const pollIntervalMs = Math.max(1000, (device.interval || 2) * 1000);
  const deadline = Date.now() + (device.expiresIn || 300) * 1000;

  while (Date.now() < deadline) {
    await sleep(pollIntervalMs);
    const poll = await client.pollDeviceAuth(device.deviceCode);
    if (poll.status === "approved" && poll.token) {
      let user = poll.user;
      if (!user && shouldVerify) {
        const authed = new JumbyApiClient({
          apiUrl,
          token: poll.token,
          fetchFn: options.fetchFn,
        });
        user = await authed.getMe();
      }

      const credentialsPath = await saveStoredCredentials({
        token: poll.token,
        apiUrl,
        user,
        savedAt: new Date().toISOString(),
      });

      const result: LoginResult = {
        authenticated: true,
        apiUrl,
        credentialsPath,
        user,
      };

      if (options.json) {
        printJson(result);
      } else {
        const label = user?.email || user?.handle || user?.name || user?.id;
        logSuccess(
          label
            ? `Logged in as ${pc.bold(label)} (${apiUrl})`
            : `Logged in to ${apiUrl}`
        );
      }
      return result;
    }

    if (poll.status === "denied") {
      throw new CliError("Authorization was denied.");
    }
    if (poll.status === "expired") {
      throw new CliError("Authorization code expired. Run `jumby login` again.");
    }
  }

  throw new CliError("Login timed out waiting for authorization.", {
    hint: "Run `jumby login` again or authenticate with `jumby login --token <token>`.",
  });
}
