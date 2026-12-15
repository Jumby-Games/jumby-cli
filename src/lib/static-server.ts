import { readFile, realpath, stat } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { contentTypeForPath } from "./api-client.js";

export async function createStaticGameServer(params: {
  outputDir: string;
  entryPath: string;
  host: string;
  port: number;
}): Promise<{ url: string; close: () => Promise<void> }> {
  const root = await realpath(params.outputDir);
  const entry = path.relative(params.outputDir, params.entryPath);
  const server = http.createServer((req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }

    void (async () => {
      try {
        const pathname = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
        const asset = pathname === "/" ? entry : pathname.slice(1);
        if (asset.split(/[\\/]/).some((part) => part.startsWith("."))) {
          res.writeHead(404).end();
          return;
        }
        const file = await realpath(path.resolve(root, asset));
        const relative = path.relative(root, file);
        if (!relative || path.isAbsolute(relative) ||
          relative.split(path.sep).some((part) => part.startsWith("."))) {
          res.writeHead(404).end();
          return;
        }
        const info = await stat(file);
        if (!info.isFile()) {
          res.writeHead(404).end();
          return;
        }
        const body = req.method === "HEAD" ? undefined : await readFile(file);
        res.writeHead(200, {
          "Content-Type": contentTypeForPath(file),
          "Content-Length": info.size,
        }).end(body);
      } catch {
        res.writeHead(404).end();
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(params.port, params.host, resolve);
  });

  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${params.host}:${port}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((err) => err ? reject(err) : resolve());
      server.closeAllConnections();
    }),
  };
}
