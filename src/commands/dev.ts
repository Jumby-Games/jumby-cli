import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import pc from "picocolors";
import { loadConfig } from "../lib/config.js";
import { CliError, logInfo, logSuccess } from "../lib/output.js";

export interface LocalShellServer {
  url: string;
  port: number;
  close: () => Promise<void>;
}

export function renderLocalShellHtml(params: {
  gameName: string;
  gameSlug: string;
  gameUrl: string;
}): string {
  const safeName = params.gameName
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  const safeUrl = params.gameUrl.replace(/"/g, "&quot;");
  const safeSlug = JSON.stringify(params.gameSlug);

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeName} — Jumby Local Runtime</title>
    <style>
      * { box-sizing: border-box; }
      body { margin: 0; font-family: system-ui, sans-serif; background: #0f1115; color: #e6e8ec; display: flex; flex-direction: column; height: 100vh; }
      header { padding: 0.6rem 1rem; background: #171a21; border-bottom: 1px solid #262b36; display: flex; align-items: center; justify-content: space-between; font-size: 0.875rem; }
      .workspace { flex: 1; display: flex; min-height: 0; }
      iframe { flex: 1; border: 0; background: #000; width: 100%; height: 100%; }
      aside { width: 320px; border-left: 1px solid #262b36; background: #13161c; display: flex; flex-direction: column; }
      aside h2 { margin: 0; padding: 0.6rem 0.75rem; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; color: #9aa3b2; border-bottom: 1px solid #262b36; }
      #log { flex: 1; overflow: auto; padding: 0.5rem 0.75rem; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.75rem; line-height: 1.45; }
      .entry { margin-bottom: 0.4rem; padding-bottom: 0.4rem; border-bottom: 1px solid #1e222b; word-break: break-word; }
      .tag { color: #7dd3fc; font-weight: 600; }
    </style>
  </head>
  <body>
    <header>
      <div><strong>Jumby Local Shell</strong> &middot; ${safeName}</div>
      <div>Game URL: <a href="${safeUrl}" target="_blank" rel="noreferrer" style="color:#7dd3fc">${safeUrl}</a></div>
    </header>
    <div class="workspace">
      <iframe
        id="game-frame"
        src="${safeUrl}"
        sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-forms"
        allow="autoplay; fullscreen; gamepad"
      ></iframe>
      <aside>
        <h2>SDK Bridge Events</h2>
        <div id="log"></div>
      </aside>
    </div>
    <script>
      const logEl = document.getElementById("log");
      const frame = document.getElementById("game-frame");
      const gameSlug = ${safeSlug};
      const localSaveStore = new Map();

      function appendLog(tag, payload) {
        const div = document.createElement("div");
        div.className = "entry";
        const time = new Date().toLocaleTimeString();
        div.innerHTML = '<span class="tag">[' + time + ' ' + tag + ']</span> ' +
          String(JSON.stringify(payload)).replace(/</g, "&lt;");
        logEl.prepend(div);
      }

      window.addEventListener("message", (event) => {
        const data = event.data;
        if (!data || typeof data !== "object") return;
        const type = data.type || data.event || "message";
        appendLog(String(type), data);

        if (frame && frame.contentWindow && event.source === frame.contentWindow) {
          if (type === "jumby:init" || type === "jumby:handshake" || type === "sdk.init") {
            frame.contentWindow.postMessage({
              type: "jumby:init:ack",
              requestId: data.requestId,
              ok: true,
              session: {
                sessionId: "local-dev-session",
                gameId: gameSlug,
                mode: "development",
                capabilities: ["lifecycle", "analytics", "save", "player"],
              },
            }, "*");
          } else if (type === "jumby:save:set") {
            localSaveStore.set(data.key, data.value);
            frame.contentWindow.postMessage({
              type: "jumby:save:set:ack",
              requestId: data.requestId,
              ok: true,
            }, "*");
          } else if (type === "jumby:save:get") {
            frame.contentWindow.postMessage({
              type: "jumby:save:get:ack",
              requestId: data.requestId,
              ok: true,
              value: localSaveStore.get(data.key) ?? null,
            }, "*");
          }
        }
      });

      appendLog("shell", { status: "ready", gameSlug });
    </script>
  </body>
</html>
`;
}

export async function createLocalShellServer(params: {
  gameName: string;
  gameSlug: string;
  gameUrl: string;
  port: number;
  host?: string;
}): Promise<LocalShellServer> {
  const host = params.host ?? "127.0.0.1";
  const html = renderLocalShellHtml({
    gameName: params.gameName,
    gameSlug: params.gameSlug,
    gameUrl: params.gameUrl,
  });

  const server = http.createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, gameUrl: params.gameUrl }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(params.port, host, () => resolve());
  });

  const addr = server.address() as AddressInfo;
  return {
    port: addr.port,
    url: `http://${host}:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

export interface DevOptions {
  cwd?: string;
  port?: number;
  shellPort?: number;
  shell?: boolean;
  host?: string;
}

export async function runDev(options: DevOptions = {}): Promise<void> {
  const projectDir = options.cwd ? path.resolve(options.cwd) : process.cwd();
  const loaded = await loadConfig(projectDir);
  if (!loaded.config) {
    throw new CliError(
      `Invalid or missing jumby.config.json:\n  - ${loaded.errors.join("\n  - ")}`
    );
  }

  const config = loaded.config;
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 5173;
  const shellPort = options.shellPort ?? 4173;
  const enableShell = options.shell !== false;

  const pkgPath = path.join(projectDir, "package.json");
  let devScript: string | undefined;
  try {
    const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as {
      scripts?: Record<string, string>;
    };
    devScript = pkg.scripts?.dev;
  } catch {
    devScript = undefined;
  }

  if (!devScript) {
    throw new CliError(
      'No "dev" script found in package.json.',
      {
        hint: 'Add a `"dev": "vite"` script to package.json or run `jumby init` in a new directory.',
      }
    );
  }

  const gameUrl = `http://${host}:${port}`;
  let shellServer: LocalShellServer | undefined;

  if (enableShell) {
    shellServer = await createLocalShellServer({
      gameName: config.name,
      gameSlug: config.slug,
      gameUrl,
      port: shellPort,
      host,
    });
    logSuccess(`Jumby Local Player Shell: ${pc.underline(shellServer.url)}`);
  }

  logInfo(`Starting game dev server on ${pc.underline(gameUrl)}...`);

  const child = spawn("npm", ["run", "dev", "--", "--port", String(port), "--host", host], {
    cwd: projectDir,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: {
      ...process.env,
      JUMBY_LOCAL_DEV: "1",
      JUMBY_GAME_SLUG: config.slug,
      JUMBY_SHELL_URL: shellServer?.url ?? "",
    },
  });

  const cleanup = async (): Promise<void> => {
    if (!child.killed) {
      child.kill("SIGTERM");
    }
    if (shellServer) {
      await shellServer.close().catch(() => undefined);
    }
  };

  process.once("SIGINT", () => {
    void cleanup().finally(() => process.exit(0));
  });
  process.once("SIGTERM", () => {
    void cleanup().finally(() => process.exit(0));
  });

  await new Promise<void>((resolve, reject) => {
    child.on("error", (err) => {
      void cleanup().finally(() =>
        reject(new CliError(`Failed to start dev server: ${err.message}`))
      );
    });
    child.on("close", (code) => {
      void cleanup().finally(() => {
        if (code && code !== 0) {
          reject(new CliError(`Dev server exited with code ${code}`));
        } else {
          resolve();
        }
      });
    });
  });
}
