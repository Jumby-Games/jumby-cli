import {
  DEFAULT_SHELL_ORIGIN,
  DEFAULT_SDK_VERSION,
  HOSTED_SDK_URL,
  SDK_PACKAGE_NAME,
  STATIC_GAME_ID_SCRIPT,
  SUPPORTED_TEMPLATES,
  type SupportedTemplate,
} from "./constants.js";
import { createDefaultConfig, type JumbyConfig } from "./config.js";

export interface ScaffoldFile {
  relativePath: string;
  content: string;
}

export interface TemplateBundle {
  template: SupportedTemplate;
  engine: string;
  config: JumbyConfig;
  files: ScaffoldFile[];
}

export function isSupportedTemplate(value: string): value is SupportedTemplate {
  return (SUPPORTED_TEMPLATES as readonly string[]).includes(value);
}

export function renderStaticGameId(gameId: string): string {
  return `window.JumbyGameId = ${JSON.stringify(gameId)};\n`;
}

function buildHtmlTemplate(name: string, slug: string): TemplateBundle {
  const config = createDefaultConfig({
    name,
    slug,
    buildCommand: null,
    buildOutput: "game",
  });
  const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(name)}</title>
    <script defer src="${HOSTED_SDK_URL}"></script>
    <script defer src="./${STATIC_GAME_ID_SCRIPT}"></script>
    <script defer src="./main.js"></script>
  </head>
  <body>
    <main>
      <h1>${escapeHtml(name)}</h1>
      <p id="status" role="status">Connecting to Jumby…</p>
      <button id="start" type="button" disabled>Start Game</button>
    </main>
  </body>
</html>
`;
  const mainJs = `const jumby = window.JumbySDK;
const statusLabel = document.querySelector("#status");
const start = document.querySelector("#start");

function resolveShellOrigin() {
  if (document.referrer) {
    const referrer = new URL(document.referrer);
    if (referrer.protocol === location.protocol && referrer.hostname === location.hostname) {
      return referrer.origin;
    }
  }
  return "${DEFAULT_SHELL_ORIGIN}";
}

async function bootstrap() {
  await jumby.initialize({
    gameId: window.JumbyGameId,
    shellOrigin: resolveShellOrigin(),
  });

  let started = false;
  let paused = false;
  let muted = false;
  function render() {
    statusLabel.textContent = (paused ? "Paused" : started ? "Running" : "Ready") +
      " · Audio: " + (muted ? "Muted" : "Unmuted");
    start.disabled = started || paused;
  }

  jumby.on("game.pause", () => {
    paused = true;
    render();
  });
  jumby.on("game.resume", () => {
    paused = false;
    render();
  });
  jumby.on("game.audioMute", ({ muted: nextMuted }) => {
    muted = nextMuted;
    render();
  });
  start.addEventListener("click", () => {
    started = true;
    jumby.start();
    render();
  });

  render();
  jumby.ready();
}

bootstrap().catch((error) => {
  statusLabel.textContent = "Could not initialize the Jumby SDK.";
  console.error(error);
});
`;

  return {
    template: "html",
    engine: config.engine,
    config,
    files: [
      { relativePath: "game/index.html", content: indexHtml },
      { relativePath: "game/main.js", content: mainJs },
      { relativePath: `game/${STATIC_GAME_ID_SCRIPT}`, content: renderStaticGameId(slug) },
      { relativePath: "jumby.config.json", content: `${JSON.stringify(config, null, 2)}\n` },
    ],
  };
}

const viteSdkConfig = `import gameConfig from "../jumby.config.json";

const { gameId, slug }: { gameId?: string; slug: string } = gameConfig;

function resolveShellOrigin(): string {
  if (import.meta.env.DEV && document.referrer) {
    return new URL(document.referrer).origin;
  }
  return "${DEFAULT_SHELL_ORIGIN}";
}
`;

function buildMinimalTemplate(
  name: string,
  slug: string,
  sdkSpecifier = DEFAULT_SDK_VERSION,
  protocolSpecifier?: string
): TemplateBundle {
  const config = createDefaultConfig({
    name,
    slug,
    engine: "custom",
    buildCommand: "npm run build",
    buildOutput: "dist",
    entry: "dist/index.html",
  });

  const packageJson: Record<string, unknown> = {
    name: slug,
    version: "0.1.0",
    private: true,
    type: "module",
    scripts: {
      dev: "vite",
      build: "tsc --noEmit && vite build",
      preview: "vite preview",
      typecheck: "tsc --noEmit",
    },
    dependencies: {
      [SDK_PACKAGE_NAME]: sdkSpecifier,
    },
    devDependencies: {
      typescript: "^5.7.2",
      vite: "^6.0.6",
    },
    ...(protocolSpecifier
      ? {
          overrides: { "@jumby/protocol": protocolSpecifier },
          pnpm: { overrides: { "@jumby/protocol": protocolSpecifier } },
        }
      : {}),
  };

  const tsconfig = {
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      resolveJsonModule: true,
      lib: ["ES2022", "DOM", "DOM.Iterable"],
      types: ["vite/client"],
      strict: true,
      noEmit: true,
      isolatedModules: true,
      skipLibCheck: true,
    },
    include: ["src"],
  };

  const viteConfig = `import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: {
    outDir: "dist",
    assetsDir: "assets",
    minify: false,
  },
});
`;

  const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(name)}</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
`;

  const mainTs = `import { jumby } from "${SDK_PACKAGE_NAME}";
${viteSdkConfig}

async function bootstrap(): Promise<void> {
  const root = document.getElementById("app");
  if (!root) {
    throw new Error("Missing #app mount element");
  }

  let paused = false;
  let muted = false;
  let started = false;

  const session = await jumby.initialize({
    gameId: gameId ?? slug,
    shellOrigin: resolveShellOrigin(),
  });

  const render = (): void => {
    root.innerHTML = \`
      <main style="font-family: system-ui, sans-serif; padding: 2rem; text-align: center;">
        <h1>${escapeJsTemplate(name)}</h1>
        <p>Jumby SDK v1 connected (\${jumby.mode ?? "standalone"} &middot; session \${session.sessionId}).</p>
        <p>State: \${started ? (paused ? "Paused" : "Running") : "Ready"} &middot; Audio: \${muted ? "Muted" : "Unmuted"}</p>
        <button id="start-btn" type="button">\${started ? "Running" : "Start Game"}</button>
      </main>
    \`;

    const startBtn = document.getElementById("start-btn") as HTMLButtonElement | null;
    if (startBtn) {
      startBtn.disabled = started;
      startBtn.addEventListener("click", () => {
        if (started) return;
        started = true;
        jumby.start();
        render();
      });
    }
  };

  jumby.on("game.pause", () => {
    paused = true;
    render();
  });

  jumby.on("game.resume", () => {
    paused = false;
    render();
  });

  jumby.on("game.audioMute", ({ muted: nextMuted }) => {
    muted = nextMuted;
    render();
  });

  jumby.ready();
  render();
}

void bootstrap();
`;

  const gitignore = `node_modules/
dist/
.DS_Store
*.log
`;

  return {
    template: "minimal",
    engine: "custom",
    config,
    files: [
      {
        relativePath: "package.json",
        content: `${JSON.stringify(packageJson, null, 2)}\n`,
      },
      {
        relativePath: "tsconfig.json",
        content: `${JSON.stringify(tsconfig, null, 2)}\n`,
      },
      {
        relativePath: "vite.config.ts",
        content: viteConfig,
      },
      {
        relativePath: "index.html",
        content: indexHtml,
      },
      {
        relativePath: "src/main.ts",
        content: mainTs,
      },
      {
        relativePath: "jumby.config.json",
        content: `${JSON.stringify(config, null, 2)}\n`,
      },
      {
        relativePath: ".gitignore",
        content: gitignore,
      },
    ],
  };
}

function buildThreeMainTs(name: string): string {
  return `import * as THREE from "three";
import { jumby } from "${SDK_PACKAGE_NAME}";
${viteSdkConfig}

async function bootstrap(): Promise<void> {
  const root = document.getElementById("app");
  if (!root) {
    throw new Error("Missing #app mount element");
  }

  root.style.margin = "0";
  root.style.width = "100vw";
  root.style.height = "100vh";
  root.style.overflow = "hidden";
  document.body.style.margin = "0";

  let paused = false;
  let muted = false;

  await jumby.initialize({
    gameId: gameId ?? slug,
    shellOrigin: resolveShellOrigin(),
  });

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0f172a);

  const camera = new THREE.PerspectiveCamera(
    60,
    window.innerWidth / Math.max(1, window.innerHeight),
    0.1,
    100
  );
  camera.position.z = 3.2;

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  root.appendChild(renderer.domElement);

  const light = new THREE.DirectionalLight(0xffffff, 1.4);
  light.position.set(2, 3, 4);
  scene.add(light, new THREE.AmbientLight(0x94a3b8, 0.7));

  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(1.1, 1.1, 1.1),
    new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.35 })
  );
  scene.add(mesh);

  const hud = document.createElement("div");
  hud.style.cssText =
    "position:fixed;top:12px;left:12px;color:#e2e8f0;font:600 13px/1.4 system-ui,sans-serif;pointer-events:none;";
  root.appendChild(hud);

  const updateHud = (): void => {
    hud.textContent = \`${escapeJsTemplate(name)} · \${paused ? "Paused" : "Running"} · \${muted ? "Muted" : "Audio On"}\`;
  };

  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  jumby.on("game.pause", () => {
    paused = true;
    updateHud();
  });

  jumby.on("game.resume", () => {
    paused = false;
    updateHud();
  });

  jumby.on("game.audioMute", ({ muted: nextMuted }) => {
    muted = nextMuted;
    updateHud();
  });

  jumby.ready();
  jumby.start();
  updateHud();

  let last = performance.now();
  const tick = (now: number): void => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!paused) {
      mesh.rotation.x += dt * 0.8;
      mesh.rotation.y += dt * 1.1;
    }
    renderer.render(scene, camera);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

void bootstrap();
`;
}

function buildMultiplayerMainTs(name: string): string {
  return `import { jumby, type MultiplayerRoom } from "${SDK_PACKAGE_NAME}";

${viteSdkConfig}

async function bootstrap(): Promise<void> {
  const root = document.getElementById("app");
  if (!root) {
    throw new Error("Missing #app mount element");
  }

  let paused = false;
  let muted = false;
  let started = false;
  let room: MultiplayerRoom | null = null;
  let status = "Ready to create or join a room.";
  const messages: string[] = [];

  const session = await jumby.initialize({
    gameId: gameId ?? slug,
    shellOrigin: resolveShellOrigin(),
  });

  const attachRoom = (next: MultiplayerRoom | null): void => {
    room = next;
    if (!next) {
      status = "Multiplayer unavailable or room could not be opened.";
      render();
      return;
    }
    status = \`Connected to room \${next.code} (\${next.isHost ? "Host" : "Guest"})\`;
    if (!started) {
      started = true;
      jumby.start();
    }
    next.onPlayersChange(() => render());
    next.onStateChange(() => render());
    next.onHostChange((_hostId, amIHost) => {
      status = \`Room \${next.code} (\${amIHost ? "Host" : "Guest"})\`;
      render();
    });
    next.onMessage((event, payload, fromPlayerId) => {
      messages.unshift(\`[\${fromPlayerId}] \${event}: \${JSON.stringify(payload)}\`);
      if (messages.length > 8) messages.pop();
      render();
    });
    next.onDisconnect((reason) => {
      status = \`Disconnected: \${reason}\`;
      render();
    });
    render();
  };

  const render = (): void => {
    const playersHtml = room
      ? room.players
          .map(
            (p) =>
              \`<li>\${p.displayName} (\${p.id})\${p.isHost ? " ★ Host" : ""}</li>\`
          )
          .join("")
      : "<li>Not in a room</li>";

    const logHtml =
      messages.length > 0
        ? messages.map((m) => \`<li>\${m}</li>\`).join("")
        : "<li>No messages yet</li>";

    root.innerHTML = \`
      <main style="font-family: system-ui, sans-serif; padding: 1.5rem; max-width: 640px; margin: 0 auto;">
        <h1>${escapeJsTemplate(name)}</h1>
        <p>SDK v1 (\${jumby.mode ?? "standalone"} &middot; session \${session.sessionId}) &middot; \${paused ? "Paused" : started ? "Running" : "Ready"} &middot; Audio: \${muted ? "Muted" : "On"}</p>
        <p><strong>Status:</strong> \${status}</p>
        \${room ? \`<p><strong>Room code:</strong> <code>\${room.code}</code> &middot; <strong>Invite:</strong> <code>\${room.shareUrl}</code></p>\` : ""}
        <div style="display: flex; gap: 0.5rem; flex-wrap: wrap; margin: 1rem 0;">
          <button id="create-btn" type="button">Create Room</button>
          <button id="quick-btn" type="button">Quick Match</button>
          <input id="code-input" placeholder="Room code" style="padding: 0.35rem 0.5rem;" />
          <button id="join-btn" type="button">Join</button>
          <button id="ping-btn" type="button" \${room ? "" : "disabled"}>Send Ping</button>
          <button id="leave-btn" type="button" \${room ? "" : "disabled"}>Leave</button>
        </div>
        <h3>Players</h3>
        <ul>\${playersHtml}</ul>
        <h3>Messages</h3>
        <ul>\${logHtml}</ul>
      </main>
    \`;

    document.getElementById("create-btn")?.addEventListener("click", async () => {
      status = "Creating room...";
      render();
      attachRoom(
        await jumby.multiplayer.createRoom({ maxPlayers: 4, isPublic: true })
      );
    });
    document.getElementById("quick-btn")?.addEventListener("click", async () => {
      status = "Finding match...";
      render();
      attachRoom(
        await jumby.multiplayer.quickMatch({ maxPlayers: 4, mode: "default" })
      );
    });
    document.getElementById("join-btn")?.addEventListener("click", async () => {
      const code = (
        document.getElementById("code-input") as HTMLInputElement | null
      )?.value.trim();
      if (!code) return;
      status = \`Joining \${code}...\`;
      render();
      attachRoom(await jumby.multiplayer.joinRoom(code));
    });
    document.getElementById("ping-btn")?.addEventListener("click", () => {
      room?.send("ping", { at: Date.now() });
    });
    document.getElementById("leave-btn")?.addEventListener("click", () => {
      room?.leave();
      room = null;
      status = "Left room.";
      render();
    });
  };

  jumby.on("game.pause", () => {
    paused = true;
    render();
  });

  jumby.on("game.resume", () => {
    paused = false;
    render();
  });

  jumby.on("game.audioMute", ({ muted: nextMuted }) => {
    muted = nextMuted;
    render();
  });

  jumby.ready();
  render();

  const invite = await jumby.share.getParam("room");
  if (invite) {
    status = \`Joining invite room \${invite}...\`;
    render();
    attachRoom(await jumby.multiplayer.joinRoom(invite));
  }
}

void bootstrap();
`;
}

function buildEngineTemplate(
  template: Exclude<SupportedTemplate, "html" | "minimal">,
  name: string,
  slug: string,
  sdkSpecifier = DEFAULT_SDK_VERSION,
  protocolSpecifier?: string
): TemplateBundle {
  const base = buildMinimalTemplate(name, slug, sdkSpecifier, protocolSpecifier);
  const engine = template === "multiplayer" ? "custom" : template;
  const config = createDefaultConfig({
    name,
    slug,
    engine,
    buildCommand: "npm run build",
    buildOutput: "dist",
    entry: "dist/index.html",
  });

  const pkgFile = base.files.find((f) => f.relativePath === "package.json");
  if (pkgFile) {
    const pkg = JSON.parse(pkgFile.content) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    if (template === "phaser") {
      pkg.dependencies.phaser = "^3.87.0";
    } else if (template === "pixi") {
      pkg.dependencies["pixi.js"] = "^8.6.6";
    } else if (template === "three") {
      pkg.dependencies.three = "^0.172.0";
      pkg.devDependencies["@types/three"] = "^0.172.0";
    } else if (template === "react") {
      pkg.dependencies.react = "^19.0.0";
      pkg.dependencies["react-dom"] = "^19.0.0";
      pkg.devDependencies["@types/react"] = "^19.0.0";
      pkg.devDependencies["@types/react-dom"] = "^19.0.0";
    }
    pkgFile.content = `${JSON.stringify(pkg, null, 2)}\n`;
  }

  const mainFile = base.files.find((f) => f.relativePath === "src/main.ts");
  if (mainFile) {
    if (template === "three") {
      mainFile.content = buildThreeMainTs(name);
    } else if (template === "multiplayer") {
      mainFile.content = buildMultiplayerMainTs(name);
    }
  }

  const configFile = base.files.find(
    (f) => f.relativePath === "jumby.config.json"
  );
  if (configFile) {
    configFile.content = `${JSON.stringify(config, null, 2)}\n`;
  }

  return {
    template,
    engine,
    config,
    files: base.files,
  };
}

export function generateTemplateBundle(params: {
  template: SupportedTemplate;
  name: string;
  slug: string;
  sdkSpecifier?: string;
  protocolSpecifier?: string;
}): TemplateBundle {
  if (params.template === "html") {
    return buildHtmlTemplate(params.name, params.slug);
  }
  if (params.template === "minimal") {
    return buildMinimalTemplate(
      params.name,
      params.slug,
      params.sdkSpecifier,
      params.protocolSpecifier
    );
  }
  return buildEngineTemplate(
    params.template,
    params.name,
    params.slug,
    params.sdkSpecifier,
    params.protocolSpecifier
  );
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeJsTemplate(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$/g, "\\$");
}
