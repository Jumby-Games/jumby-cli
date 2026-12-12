import pc from "picocolors";

export class CliError extends Error {
  readonly exitCode: number;
  readonly hint?: string;

  constructor(message: string, options?: { exitCode?: number; hint?: string }) {
    super(message);
    this.name = "CliError";
    this.exitCode = options?.exitCode ?? 1;
    this.hint = options?.hint;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb.toFixed(1)} KB`;
  }
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

export function printJson(data: unknown): void {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

export function logInfo(message: string): void {
  console.log(`${pc.cyan("info")} ${message}`);
}

export function logSuccess(message: string): void {
  console.log(`${pc.green("ok")} ${message}`);
}

export function logWarn(message: string): void {
  console.warn(`${pc.yellow("warn")} ${message}`);
}

export function logError(message: string): void {
  console.error(`${pc.red("error")} ${message}`);
}
