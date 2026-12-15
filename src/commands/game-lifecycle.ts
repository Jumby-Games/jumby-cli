import { createInterface } from "node:readline";
import { JumbyApiClient, type FetchLike } from "../lib/api-client.js";
import { resolveAuth } from "../lib/auth.js";
import { loadConfig } from "../lib/config.js";
import { CliError, logInfo, logSuccess } from "../lib/output.js";

export interface GameLifecycleOptions {
  cwd?: string;
  gameId?: string;
  apiUrl?: string;
  fetchFn?: FetchLike;
}

export interface DeleteOptions extends GameLifecycleOptions {
  yes?: boolean;
}

async function resolveGameId(options: GameLifecycleOptions): Promise<string> {
  if (options.gameId !== undefined) {
    const gameId = options.gameId.trim();
    if (!gameId) {
      throw new CliError("Game ID must not be empty.");
    }
    return gameId;
  }

  const loaded = await loadConfig(options.cwd ?? process.cwd());
  if (!loaded.config) {
    throw new CliError(
      `Invalid or missing jumby.config.json:\n  - ${loaded.errors.join("\n  - ")}`,
      { hint: "Pass a game ID as an argument or with --game-id." }
    );
  }
  if (!loaded.config.gameId) {
    throw new CliError("No gameId set in jumby.config.json.", {
      hint: "Pass a game ID as an argument or with --game-id.",
    });
  }
  return loaded.config.gameId;
}

async function createAuthenticatedClient(
  options: GameLifecycleOptions,
  action: string
): Promise<JumbyApiClient> {
  const auth = await resolveAuth({ apiUrl: options.apiUrl });
  if (!auth) {
    throw new CliError(`Authentication required to ${action}.`, {
      hint: "Run `jumby login` or set the JUMBY_TOKEN environment variable.",
    });
  }
  return new JumbyApiClient({
    apiUrl: auth.apiUrl,
    token: auth.token,
    fetchFn: options.fetchFn,
  });
}

function confirmDelete(gameId: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    throw new CliError("Cannot confirm deletion in a non-interactive terminal.", {
      hint: "Pass --yes to confirm deletion.",
    });
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.once("close", () => resolve(false));
    rl.question(`Delete game "${gameId}"? [y/N] `, (answer) => {
      resolve(/^(y|yes)$/i.test(answer.trim()));
      rl.close();
    });
  });
}

export async function runUnpublish(options: GameLifecycleOptions = {}): Promise<void> {
  const gameId = await resolveGameId(options);
  const client = await createAuthenticatedClient(options, "unpublish");
  await client.unpublishGame(gameId);
  logSuccess(`Unpublished game "${gameId}".`);
}

export async function runDelete(options: DeleteOptions = {}): Promise<void> {
  const gameId = await resolveGameId(options);
  const client = await createAuthenticatedClient(options, "delete");
  if (!options.yes && !(await confirmDelete(gameId))) {
    logInfo("Deletion cancelled.");
    return;
  }
  await client.deleteGame(gameId);
  logSuccess(`Deleted game "${gameId}".`);
}
