import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";

export interface CollectedFile {
  relativePath: string;
  absolutePath: string;
  sizeBytes: number;
}

export interface CollectFilesResult {
  files: CollectedFile[];
  totalBytes: number;
  symlinkEscapes: string[];
}

export async function collectDirectoryFiles(
  rootDir: string
): Promise<CollectFilesResult> {
  const resolvedRoot = await realpath(rootDir);
  const files: CollectedFile[] = [];
  const symlinkEscapes: string[] = [];
  let totalBytes = 0;

  async function walk(currentDir: string, relPrefix: string): Promise<void> {
    const entries = await readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const absPath = path.join(currentDir, entry.name);
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const stats = await lstat(absPath);

      if (stats.isSymbolicLink()) {
        try {
          const target = await realpath(absPath);
          const relToRoot = path.relative(resolvedRoot, target);
          if (relToRoot.startsWith("..") || path.isAbsolute(relToRoot)) {
            symlinkEscapes.push(relPath);
            continue;
          }
          const targetStats = await lstat(target);
          if (targetStats.isDirectory()) {
            await walk(target, relPath);
          } else if (targetStats.isFile()) {
            files.push({
              relativePath: relPath,
              absolutePath: target,
              sizeBytes: targetStats.size,
            });
            totalBytes += targetStats.size;
          }
        } catch {
          symlinkEscapes.push(relPath);
        }
      } else if (stats.isDirectory()) {
        await walk(absPath, relPath);
      } else if (stats.isFile()) {
        files.push({
          relativePath: relPath,
          absolutePath: absPath,
          sizeBytes: stats.size,
        });
        totalBytes += stats.size;
      }
    }
  }

  await walk(resolvedRoot, "");
  return { files, totalBytes, symlinkEscapes };
}

export interface PackagedArtifact {
  buffer: Buffer;
  checksumSha256: string;
  compressedBytes: number;
  uncompressedBytes: number;
  fileCount: number;
  files: string[];
}

const FIXED_ZIP_DATE = new Date("2026-01-01T00:00:00.000Z");

export async function createZipArchive(
  outputDir: string
): Promise<PackagedArtifact> {
  const collected = await collectDirectoryFiles(outputDir);
  const zip = new JSZip();

  for (const file of collected.files) {
    const content = await readFile(file.absolutePath);
    zip.file(file.relativePath, content, {
      date: FIXED_ZIP_DATE,
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });
  }

  const buffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });

  const checksumSha256 = createHash("sha256").update(buffer).digest("hex");

  return {
    buffer,
    checksumSha256,
    compressedBytes: buffer.byteLength,
    uncompressedBytes: collected.totalBytes,
    fileCount: collected.files.length,
    files: collected.files.map((f) => f.relativePath),
  };
}
