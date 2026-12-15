import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import path from "node:path";
import pc from "picocolors";
import { loadConfig, type LeaderboardDefinition } from "../lib/config.js";
import {
  BRIDGE_CHANNEL,
  PROTOCOL_VERSION,
  SDK_MAJOR_VERSION,
} from "../lib/constants.js";
import { CliError, logInfo, logSuccess } from "../lib/output.js";
import { LocalMultiplayerHub } from "../lib/local-multiplayer.js";
import { createStaticGameServer } from "../lib/static-server.js";

export interface LocalShellServer {
  url: string;
  port: number;
  close: () => Promise<void>;
}

export interface RenderLocalShellOptions {
  gameName: string;
  gameSlug: string;
  gameId?: string;
  gameUrl: string;
  leaderboards?: LeaderboardDefinition[];
}

export function renderLocalShellHtml(params: RenderLocalShellOptions): string {
  const safeName = params.gameName
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  const safeUrl = params.gameUrl.replace(/"/g, "&quot;");
  const shellConfigJson = JSON.stringify({
    channel: BRIDGE_CHANNEL,
    protocolVersion: PROTOCOL_VERSION,
    sdkMajorVersion: SDK_MAJOR_VERSION,
    gameSlug: params.gameSlug,
    gameId: params.gameId ?? params.gameSlug,
    leaderboards: params.leaderboards ?? [],
  }).replace(/</g, "\\u003c");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeName} — Jumby Local Runtime</title>
    <style>
      * { box-sizing: border-box; }
      body { margin: 0; font-family: system-ui, sans-serif; background: #0f1115; color: #e6e8ec; display: flex; flex-direction: column; height: 100vh; }
      header { padding: 0.55rem 1rem; background: #171a21; border-bottom: 1px solid #262b36; display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; font-size: 0.82rem; flex-wrap: wrap; }
      .controls { display: flex; align-items: center; gap: 0.45rem; flex-wrap: wrap; }
      button { background: #262b36; color: #e6e8ec; border: 1px solid #394152; border-radius: 5px; padding: 0.3rem 0.6rem; font-size: 0.78rem; cursor: pointer; }
      button:hover:not(:disabled) { background: #313847; }
      button:disabled { opacity: 0.45; cursor: not-allowed; }
      .badge { padding: 0.2rem 0.5rem; border-radius: 999px; background: #1e293b; color: #7dd3fc; font-weight: 600; font-size: 0.74rem; }
      .workspace { flex: 1; display: flex; min-height: 0; }
      .stage { flex: 1; position: relative; min-width: 0; display: flex; }
      iframe { flex: 1; border: 0; background: #000; width: 100%; height: 100%; }
      .overlay { position: absolute; inset: 0; background: rgba(10, 12, 18, 0.84); display: none; flex-direction: column; align-items: center; justify-content: center; gap: 0.75rem; text-align: center; padding: 1.5rem; z-index: 10; }
      .overlay.visible { display: flex; }
      aside { width: 340px; border-left: 1px solid #262b36; background: #13161c; display: flex; flex-direction: column; }
      aside h2 { margin: 0; padding: 0.55rem 0.75rem; font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.05em; color: #9aa3b2; border-bottom: 1px solid #262b36; }
      .dev-toggles { padding: 0.55rem 0.75rem; border-bottom: 1px solid #262b36; display: flex; flex-direction: column; gap: 0.4rem; font-size: 0.76rem; color: #cbd5e1; }
      .dev-toggles label { display: flex; align-items: center; gap: 0.4rem; cursor: pointer; }
      #log { flex: 1; overflow: auto; padding: 0.5rem 0.75rem; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.73rem; line-height: 1.45; }
      .entry { margin-bottom: 0.4rem; padding-bottom: 0.4rem; border-bottom: 1px solid #1e222b; word-break: break-word; }
      .tag { color: #7dd3fc; font-weight: 600; }
      .tag.warn { color: #fbbf24; }
    </style>
  </head>
  <body>
    <header>
      <div class="controls">
        <strong>Jumby Local Shell</strong>
        <span>&middot; ${safeName}</span>
        <span id="phase-badge" class="badge">loading</span>
      </div>
      <div class="controls">
        <button id="pause-btn" type="button" disabled>Pause</button>
        <button id="mute-btn" type="button" aria-pressed="false">Mute</button>
        <button id="auth-btn" type="button">Player: Signed In</button>
        <button id="second-tab-btn" type="button" title="Open a second local shell tab to test multiplayer">Open 2nd Tab</button>
        <a href="${safeUrl}" target="_blank" rel="noreferrer" style="color:#7dd3fc;font-size:0.78rem">Open Game</a>
      </div>
    </header>
    <div class="workspace">
      <div class="stage">
        <iframe
          id="game-frame"
          src="${safeUrl}"
          sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-forms"
          allow="autoplay; fullscreen; gamepad"
        ></iframe>
        <div id="shell-overlay" class="overlay" role="status">
          <div id="overlay-title" style="font-size:1.1rem;font-weight:600">Paused</div>
          <div id="overlay-actions" class="controls"></div>
        </div>
      </div>
      <aside>
        <h2>Ad &amp; Runtime Controls</h2>
        <div class="dev-toggles">
          <label><input id="ad-reward-toggle" type="checkbox" checked /> Rewarded ad completes</label>
          <label><input id="ad-cooldown-toggle" type="checkbox" /> Enforce 60s ad cooldown</label>
          <div class="controls">
            <button id="ad-reset-btn" type="button">Reset Ad Cooldown</button>
            <button id="clear-log-btn" type="button">Clear Log</button>
          </div>
        </div>
        <h2>SDK v1 Bridge Events</h2>
        <div id="log"></div>
      </aside>
    </div>
    <script id="jumby-local-shell-script">
      (function () {
        const CONFIG = ${shellConfigJson};
        const ENVELOPE = { channel: CONFIG.channel, protocolVersion: CONFIG.protocolVersion };
        const PUBLIC_CAPABILITIES = [
          "analytics.track",
          "ads.showCommercial",
          "ads.showRewarded",
          "player.login",
          "player.getProfile",
          "share.createUrl",
          "share.getParam",
          "leaderboards.getTopScores",
          "multiplayer.createRoom",
          "multiplayer.joinRoom",
          "multiplayer.quickMatch",
          "multiplayer.listRooms",
        ];
        const ACCOUNT_CAPABILITIES = [
          "save.get",
          "save.set",
          "save.delete",
          "save.getAll",
          "leaderboards.submitScore",
          "leaderboards.getPlayerRank",
        ];
        const TRANSITIONS = {
          "game.ready": { loading: "ready" },
          "game.start": { ready: "running" },
          "game.pause": { running: "paused" },
          "game.resume": { paused: "running" },
          "game.over": { running: "over", paused: "over" },
          "game.restart": { over: "running" },
        };
        const MAX_SAVE_BYTES = 1024 * 1024;
        const AD_COOLDOWN_MS = 60000;

        const frame = document.getElementById("game-frame");
        const logEl = document.getElementById("log");
        const phaseBadge = document.getElementById("phase-badge");
        const pauseBtn = document.getElementById("pause-btn");
        const muteBtn = document.getElementById("mute-btn");
        const authBtn = document.getElementById("auth-btn");
        const secondTabBtn = document.getElementById("second-tab-btn");
        const overlay = document.getElementById("shell-overlay");
        const overlayTitle = document.getElementById("overlay-title");
        const overlayActions = document.getElementById("overlay-actions");
        const adRewardToggle = document.getElementById("ad-reward-toggle");
        const adCooldownToggle = document.getElementById("ad-cooldown-toggle");
        const adResetBtn = document.getElementById("ad-reset-btn");
        const clearLogBtn = document.getElementById("clear-log-btn");

        const leaderboardMeta = new Map(
          (CONFIG.leaderboards || []).map((lb) => [lb.id, lb])
        );
        const saveStore = new Map();
        const leaderboardStore = new Map();

        let sessionId = null;
        let phase = "loading";
        let loadState = "idle";
        let lastLifecycle = null;
        let shellPaused = false;
        let muted = false;
        let signedIn = true;
        let activeAd = false;
        let lastAdAt = 0;

        function initLocalPlayerProfile() {
          try {
            if (typeof sessionStorage !== "undefined") {
              let id = sessionStorage.getItem("jumby_local_player_id");
              if (!id) {
                const suffix = Math.random().toString(36).slice(2, 6);
                id = "local_player_" + suffix;
                sessionStorage.setItem("jumby_local_player_id", id);
              }
              return {
                playerId: id,
                displayName: "Local Player " + id.slice(-4),
                avatarUrl: null,
              };
            }
          } catch {
            // Fall back to default profile when sessionStorage is unavailable.
          }
          return {
            playerId: "local_player_1",
            displayName: "Local Player",
            avatarUrl: null,
          };
        }

        const defaultProfile = initLocalPlayerProfile();

        function currentProfile() {
          return signedIn ? { ...defaultProfile } : null;
        }

        function currentCapabilities() {
          return signedIn
            ? [...PUBLIC_CAPABILITIES, ...ACCOUNT_CAPABILITIES]
            : [...PUBLIC_CAPABILITIES];
        }

        function appendLog(tag, payload, isWarn) {
          if (!logEl) return;
          const div = document.createElement("div");
          div.className = "entry";
          const time = new Date().toLocaleTimeString();
          const cls = isWarn ? "tag warn" : "tag";
          div.innerHTML =
            '<span class="' + cls + '">[' + time + " " + tag + "]</span> " +
            String(JSON.stringify(payload)).replace(/</g, "&lt;");
          logEl.prepend(div);
        }

        function updateUi() {
          if (phaseBadge) phaseBadge.textContent = phase;
          if (pauseBtn) {
            pauseBtn.disabled = phase !== "running" && phase !== "paused";
            pauseBtn.textContent = shellPaused ? "Resume" : "Pause";
          }
          if (muteBtn) {
            muteBtn.setAttribute("aria-pressed", String(muted));
            muteBtn.textContent = muted ? "Unmute" : "Mute";
          }
          if (authBtn) {
            authBtn.textContent = signedIn ? "Player: Signed In" : "Player: Guest";
          }
          if (overlay && !activeAd) {
            if (shellPaused) {
              overlayTitle.textContent = "Paused by Shell";
              overlayActions.innerHTML = "";
              overlay.classList.add("visible");
            } else {
              overlay.classList.remove("visible");
            }
          }
        }

        function send(message) {
          if (frame && frame.contentWindow) {
            frame.contentWindow.postMessage(message, "*");
          }
        }

        function sendControl(event) {
          if (!sessionId) return;
          const msg = {
            ...ENVELOPE,
            type: "shell.lifecycle",
            sessionId,
            event,
          };
          appendLog("shell.lifecycle", event);
          send(msg);
        }

        function isValidSdkVersion(version) {
          return (
            typeof version === "string" &&
            /^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)$/.test(version) &&
            version.split(".")[0] === String(CONFIG.sdkMajorVersion)
          );
        }

        function computeSaveBytes() {
          let total = 0;
          for (const [k, v] of saveStore.entries()) {
            total += new TextEncoder().encode(k + JSON.stringify(v)).length;
          }
          return total;
        }

        function getLeaderboardBucket(leaderboardId, periodKey) {
          const meta = leaderboardMeta.get(leaderboardId);
          const period = periodKey || (meta && meta.period) || "all_time";
          const bucketKey = leaderboardId + "::" + period;
          if (!leaderboardStore.has(bucketKey)) {
            leaderboardStore.set(bucketKey, new Map());
          }
          return { bucket: leaderboardStore.get(bucketKey), sort: (meta && meta.sort) || "desc" };
        }

        function rankedEntries(leaderboardId, periodKey) {
          const { bucket, sort } = getLeaderboardBucket(leaderboardId, periodKey);
          const rows = Array.from(bucket.values());
          rows.sort((a, b) => (sort === "asc" ? a.score - b.score : b.score - a.score));
          return rows.map((row, idx) => ({
            rank: idx + 1,
            score: row.score,
            player: row.player,
          }));
        }

        async function runSimulatedAd(request) {
          const enforceCooldown = Boolean(adCooldownToggle && adCooldownToggle.checked);
          if (
            activeAd ||
            phase !== "running" ||
            (enforceCooldown && Date.now() - lastAdAt < AD_COOLDOWN_MS)
          ) {
            return { completed: false };
          }
          activeAd = true;
          lastAdAt = Date.now();
          const isRewarded = request.method === "ads.showRewarded";
          const defaultCompleted = isRewarded
            ? Boolean(!adRewardToggle || adRewardToggle.checked)
            : true;

          send({
            ...ENVELOPE,
            type: "shell.request.progress",
            requestId: request.requestId,
            sessionId: request.sessionId,
            method: request.method,
            stage: "started",
          });
          sendControl({ type: "game.pause" });

          try {
            const completed = await new Promise((resolve) => {
              let settled = false;
              let timer = null;
              const finish = (value) => {
                if (settled) return;
                settled = true;
                if (timer !== null) clearTimeout(timer);
                resolve(value);
              };
              timer = setTimeout(() => finish(defaultCompleted), 1500);
              if (overlay && overlayTitle && overlayActions) {
                overlayTitle.textContent = isRewarded
                  ? "Simulated Rewarded Ad" + (request.params && request.params.placement ? " (" + request.params.placement + ")" : "")
                  : "Simulated Commercial Ad";
                overlayActions.innerHTML = "";
                const completeBtn = document.createElement("button");
                completeBtn.type = "button";
                completeBtn.textContent = "Finish Ad (Complete)";
                completeBtn.onclick = () => finish(true);
                const skipBtn = document.createElement("button");
                skipBtn.type = "button";
                skipBtn.textContent = "Skip Ad";
                skipBtn.onclick = () => finish(false);
                overlayActions.append(completeBtn, skipBtn);
                overlay.classList.add("visible");
              }
            });
            return { completed };
          } finally {
            activeAd = false;
            if (overlay) overlay.classList.remove("visible");
            sendControl({ type: "game.resume" });
            updateUi();
          }
        }

        async function dispatchRequest(request) {
          const { method, params } = request;
          switch (method) {
            case "analytics.track":
              return null;
            case "save.get": {
              const entry = saveStore.get(params.key);
              return entry
                ? { found: true, value: entry.value, schemaVersion: entry.schemaVersion }
                : { found: false };
            }
            case "save.set": {
              const nextEntry = {
                value: params.value,
                schemaVersion: params.schemaVersion ?? 1,
              };
              const prev = saveStore.get(params.key);
              saveStore.set(params.key, nextEntry);
              if (computeSaveBytes() > MAX_SAVE_BYTES) {
                if (prev) saveStore.set(params.key, prev);
                else saveStore.delete(params.key);
                throw Object.assign(new Error("Save exceeds 1 MB cap."), { code: "SAVE_TOO_LARGE" });
              }
              return null;
            }
            case "save.delete":
              saveStore.delete(params.key);
              return null;
            case "save.getAll": {
              const all = {};
              for (const [k, v] of saveStore.entries()) {
                all[k] = { value: v.value, schemaVersion: v.schemaVersion };
              }
              return all;
            }
            case "player.getProfile":
              return currentProfile();
            case "player.login":
              signedIn = true;
              updateUi();
              return { signedIn: true };
            case "share.getParam":
              if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(params.name)) {
                return { value: null };
              }
              return { value: new URLSearchParams(window.location.search).get(params.name) };
            case "share.createUrl": {
              const url = new URL("/games/" + encodeURIComponent(CONFIG.gameSlug), window.location.origin);
              const entries = Object.entries(params.params || {});
              if (entries.length > 20) {
                throw Object.assign(new Error("Too many share params."), { code: "INVALID_SHARE_PARAMS" });
              }
              for (const [key, value] of entries) {
                if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(key) || typeof value !== "string" || value.length > 256) {
                  throw Object.assign(new Error("Invalid share parameter."), { code: "INVALID_SHARE_PARAMS" });
                }
                url.searchParams.set(key, value);
              }
              return { url: url.href };
            }
            case "ads.showCommercial":
            case "ads.showRewarded":
              return runSimulatedAd(request);
            case "leaderboards.submitScore": {
              const player = currentProfile();
              if (!player) {
                throw Object.assign(new Error("Sign in required."), { code: "UNAUTHENTICATED" });
              }
              const { bucket, sort } = getLeaderboardBucket(params.leaderboardId, params.periodKey);
              const existing = bucket.get(player.playerId);
              const isBetter =
                !existing ||
                (sort === "asc" ? params.score < existing.score : params.score > existing.score);
              if (isBetter) {
                bucket.set(player.playerId, { score: params.score, player });
              }
              return null;
            }
            case "leaderboards.getTopScores": {
              const limit = params.limit ?? 10;
              return rankedEntries(params.leaderboardId, params.periodKey).slice(0, limit);
            }
            case "leaderboards.getPlayerRank": {
              const player = currentProfile();
              if (!player) return null;
              const rows = rankedEntries(params.leaderboardId, params.periodKey);
              return rows.find((r) => r.player.playerId === player.playerId) ?? null;
            }
            case "multiplayer.createRoom":
            case "multiplayer.joinRoom":
            case "multiplayer.quickMatch":
            case "multiplayer.listRooms": {
              const op = data.method.slice("multiplayer.".length);
              const isGet = op === "listRooms";
              const profile = currentProfile() || defaultProfile;
              const response = await fetch("/__jumby/multiplayer/" + op, {
                method: isGet ? "GET" : "POST",
                headers: isGet ? undefined : { "content-type": "application/json" },
                body: isGet
                  ? undefined
                  : JSON.stringify({
                      params: data.params || {},
                      player: {
                        id: profile.playerId,
                        displayName: profile.displayName,
                        avatarUrl: profile.avatarUrl,
                      },
                    }),
              });
              const payload = await response.json();
              if (!payload || !payload.ok) {
                const errInfo = (payload && payload.error) || {};
                throw Object.assign(
                  new Error(errInfo.message || "Local multiplayer request failed."),
                  { code: errInfo.code || "SERVICE_ERROR" }
                );
              }
              return payload.result;
            }
            default:
              throw Object.assign(new Error("Unsupported method"), { code: "UNSUPPORTED_CAPABILITY" });
          }
        }

        async function handleMessage(event) {
          const data = event.data;
          if (
            !data ||
            typeof data !== "object" ||
            data.channel !== CONFIG.channel ||
            data.protocolVersion !== CONFIG.protocolVersion
          ) {
            return;
          }
          if (frame && frame.contentWindow && event.source && event.source !== frame.contentWindow) {
            return;
          }

          if (data.type === "sdk.initialize") {
            appendLog("sdk.initialize", { gameId: data.gameId, sdkVersion: data.sdkVersion });
            if (!isValidSdkVersion(data.sdkVersion)) {
              send({
                ...ENVELOPE,
                type: "shell.initialize.result",
                requestId: data.requestId,
                ok: false,
                error: {
                  code: "INCOMPATIBLE_SDK",
                  message: "Expected @jumby/game-sdk major version " + CONFIG.sdkMajorVersion + ".",
                },
              });
              return;
            }
            if (data.gameId !== CONFIG.gameId && data.gameId !== CONFIG.gameSlug) {
              appendLog(
                "warn",
                { message: "gameId differs from jumby.config.json", received: data.gameId, expected: CONFIG.gameId },
                true
              );
            }
            sessionId =
              typeof crypto !== "undefined" && crypto.randomUUID
                ? crypto.randomUUID()
                : "local-" + Date.now();
            phase = "loading";
            loadState = "idle";
            lastLifecycle = null;
            shellPaused = false;
            const profile = currentProfile();
            send({
              ...ENVELOPE,
              type: "shell.initialize.result",
              requestId: data.requestId,
              ok: true,
              session: {
                gameId: data.gameId,
                sessionId,
                ...(profile ? { profile } : {}),
              },
              capabilities: currentCapabilities(),
            });
            if (muted) sendControl({ type: "game.audioMute", muted: true });
            updateUi();
            return;
          }

          if (data.sessionId !== sessionId) return;

          if (data.type === "sdk.lifecycle") {
            const ev = data.event;
            if (ev.type === "game.loadingStart") {
              if (loadState !== "idle") {
                appendLog("sdk.lifecycle.invalid", { event: ev, loadState }, true);
                return;
              }
              loadState = "loading";
              lastLifecycle = ev.type;
              appendLog("sdk.lifecycle", ev);
              updateUi();
              return;
            }
            if (ev.type === "game.loadingProgress") {
              const validProgress =
                typeof ev.progress === "number" &&
                Number.isFinite(ev.progress) &&
                ev.progress >= 0 &&
                ev.progress <= 1;
              if (loadState !== "loading" || !validProgress) {
                appendLog("sdk.lifecycle.invalid", { event: ev, loadState }, true);
                return;
              }
              lastLifecycle = ev.type;
              appendLog("sdk.lifecycle", ev);
              updateUi();
              return;
            }
            if (ev.type === "game.loadingFinished") {
              if (loadState !== "loading") {
                appendLog("sdk.lifecycle.invalid", { event: ev, loadState }, true);
                return;
              }
              loadState = "idle";
              lastLifecycle = ev.type;
              appendLog("sdk.lifecycle", ev);
              updateUi();
              return;
            }
            const next =
              ev.type === "game.error"
                ? "error"
                : TRANSITIONS[ev.type] && TRANSITIONS[ev.type][phase];
            if (!next || lastLifecycle === ev.type) {
              appendLog(
                "sdk.lifecycle.invalid",
                { event: ev, currentPhase: phase, lastLifecycle },
                true
              );
              return;
            }
            phase = next;
            lastLifecycle = ev.type;
            appendLog("sdk.lifecycle", ev);
            updateUi();
            return;
          }

          if (data.type === "sdk.request") {
            appendLog("sdk.request", { method: data.method, params: data.params });
            const reply = {
              ...ENVELOPE,
              type: "shell.response",
              requestId: data.requestId,
              sessionId: data.sessionId,
              method: data.method,
            };
            if (!currentCapabilities().includes(data.method)) {
              send({
                ...reply,
                ok: false,
                error: { code: "UNSUPPORTED_CAPABILITY", message: "Capability not granted." },
              });
              return;
            }
            try {
              const result = await dispatchRequest(data);
              send({ ...reply, ok: true, result });
            } catch (err) {
              send({
                ...reply,
                ok: false,
                error: {
                  code: (err && err.code) || "SERVICE_ERROR",
                  message: (err && err.message) || "Local shell request failed.",
                },
              });
            }
          }
        }

        window.addEventListener("message", (event) => {
          void handleMessage(event);
        });

        pauseBtn && pauseBtn.addEventListener("click", () => {
          shellPaused = !shellPaused;
          sendControl({ type: shellPaused ? "game.pause" : "game.resume" });
          updateUi();
        });

        muteBtn && muteBtn.addEventListener("click", () => {
          muted = !muted;
          sendControl({ type: "game.audioMute", muted });
          updateUi();
        });

        authBtn && authBtn.addEventListener("click", () => {
          signedIn = !signedIn;
          appendLog("shell.auth", { signedIn });
          updateUi();
        });

        secondTabBtn && secondTabBtn.addEventListener("click", () => {
          window.open(window.location.href, "_blank", "noopener");
        });

        adResetBtn && adResetBtn.addEventListener("click", () => {
          lastAdAt = 0;
          appendLog("shell.ads", { cooldownReset: true });
        });

        clearLogBtn && clearLogBtn.addEventListener("click", () => {
          if (logEl) logEl.innerHTML = "";
        });

        updateUi();
        appendLog("shell", { status: "ready", protocolVersion: CONFIG.protocolVersion, gameSlug: CONFIG.gameSlug });
      })();
    </script>
  </body>
</html>
`;
}

export async function createLocalShellServer(params: {
  gameName: string;
  gameSlug: string;
  gameId?: string;
  gameUrl: string;
  leaderboards?: LeaderboardDefinition[];
  port: number;
  host?: string;
}): Promise<LocalShellServer> {
  const host = params.host ?? "127.0.0.1";
  const html = renderLocalShellHtml({
    gameName: params.gameName,
    gameSlug: params.gameSlug,
    gameId: params.gameId,
    gameUrl: params.gameUrl,
    leaderboards: params.leaderboards,
  });

  const hub = new LocalMultiplayerHub();

  let shellOrigin = `http://${host}:${params.port}`;
  const server = http.createServer((req, res) => {
    void (async () => {
      if (await hub.handleHttpRequest(req, res, shellOrigin)) {
        return;
      }
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            protocolVersion: PROTOCOL_VERSION,
            gameUrl: params.gameUrl,
            multiplayer: true,
          })
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    })();
  });

  const sockets = new Set<Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  server.on("upgrade", (req, socket, head) => {
    if (!hub.handleUpgrade(req, socket, head)) {
      socket.destroy();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(params.port, host, () => resolve());
  });

  const addr = server.address() as AddressInfo;
  shellOrigin = `http://${host}:${addr.port}`;
  return {
    port: addr.port,
    url: shellOrigin,
    close: () =>
      new Promise<void>((resolve, reject) => {
        hub.close();
        for (const socket of sockets) {
          socket.destroy();
        }
        sockets.clear();
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections?.();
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

  if (config.build.command === null) {
    const gameServer = await createStaticGameServer({
      outputDir: path.resolve(projectDir, config.build.output),
      entryPath: path.resolve(projectDir, config.entry),
      host,
      port,
    });
    let shellServer: LocalShellServer | undefined;
    try {
      if (enableShell) {
        shellServer = await createLocalShellServer({
          gameName: config.name,
          gameSlug: config.slug,
          gameId: config.gameId,
          gameUrl: gameServer.url,
          leaderboards: config.leaderboards,
          port: shellPort,
          host,
        });
        logSuccess(`Jumby Local Player Shell: ${pc.underline(shellServer.url)}`);
      }
    } catch (err) {
      await gameServer.close();
      throw err;
    }
    logSuccess(`Serving game files at ${pc.underline(gameServer.url)}`);
    const stop = (): void => {
      void Promise.all([gameServer.close(), shellServer?.close()]).finally(() => process.exit(0));
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    return;
  }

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
    throw new CliError('No "dev" script found in package.json.', {
      hint: 'Add a `"dev": "vite"` script to package.json or run `jumby init` in a new directory.',
    });
  }

  const gameUrl = `http://${host}:${port}`;
  let shellServer: LocalShellServer | undefined;

  if (enableShell) {
    shellServer = await createLocalShellServer({
      gameName: config.name,
      gameSlug: config.slug,
      gameId: config.gameId,
      gameUrl,
      leaderboards: config.leaderboards,
      port: shellPort,
      host,
    });
    logSuccess(`Jumby Local Player Shell: ${pc.underline(shellServer.url)}`);
  }

  logInfo(`Starting game dev server on ${pc.underline(gameUrl)}...`);

  const child = spawn(
    "npm",
    ["run", "dev", "--", "--port", String(port), "--host", host],
    {
      cwd: projectDir,
      stdio: "inherit",
      shell: process.platform === "win32",
      env: {
        ...process.env,
        JUMBY_LOCAL_DEV: "1",
        JUMBY_GAME_SLUG: config.slug,
        JUMBY_SHELL_URL: shellServer?.url ?? "",
      },
    }
  );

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
