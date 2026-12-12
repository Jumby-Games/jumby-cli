import {
  DEFAULT_SDK_VERSION,
  SDK_PACKAGE_NAME,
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

function buildMinimalTemplate(name: string, slug: string): TemplateBundle {
  const config = createDefaultConfig({
    name,
    slug,
    engine: "custom",
    buildCommand: "npm run build",
    buildOutput: "dist",
    entry: "dist/index.html",
  });

  const packageJson = {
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
      [SDK_PACKAGE_NAME]: DEFAULT_SDK_VERSION,
    },
    devDependencies: {
      typescript: "^5.7.2",
      vite: "^6.0.6",
    },
  };

  const tsconfig = {
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      lib: ["ES2022", "DOM", "DOM.Iterable"],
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

function resolveShellOrigin(): string | undefined {
  if (import.meta.env.DEV && typeof document !== "undefined" && document.referrer) {
    try {
      return new URL(document.referrer).origin;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

async function bootstrap(): Promise<void> {
  const root = document.getElementById("app");
  if (!root) {
    throw new Error("Missing #app mount element");
  }

  let paused = false;
  let muted = false;
  let started = false;

  const session = await jumby.initialize({
    gameId: "${slug}",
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

function buildEngineTemplate(
  template: Exclude<SupportedTemplate, "minimal">,
  name: string,
  slug: string
): TemplateBundle {
  const base = buildMinimalTemplate(name, slug);
  const engine = template;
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
    } else if (template === "react") {
      pkg.dependencies.react = "^19.0.0";
      pkg.dependencies["react-dom"] = "^19.0.0";
      pkg.devDependencies["@types/react"] = "^19.0.0";
      pkg.devDependencies["@types/react-dom"] = "^19.0.0";
    }
    pkgFile.content = `${JSON.stringify(pkg, null, 2)}\n`;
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
}): TemplateBundle {
  if (params.template === "minimal") {
    return buildMinimalTemplate(params.name, params.slug);
  }
  return buildEngineTemplate(params.template, params.name, params.slug);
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
