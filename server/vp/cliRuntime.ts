import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

export function runningInContainer(): boolean {
  return existsSync("/.dockerenv");
}

export function usesInternalMariaDb(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.APP_DATABASE_URL ?? "").trim().toLowerCase().includes("@mariadb")
    || (env.DB_HOST ?? "").trim().toLowerCase() === "mariadb";
}

export function maybeDelegateToAppContainer(
  argv = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
  cwd = resolve("."),
): never | void {
  if (runningInContainer() || !usesInternalMariaDb(env)
    || ["1", "true", "yes"].includes((env.VP_CLI_NO_DELEGATE ?? "false").toLowerCase())) return;
  const result = spawnSync("docker", ["compose", "exec", "app", "node", "dist/vp-main.mjs", ...argv], {
    cwd,
    stdio: "inherit",
    shell: false,
  });
  if (result.error) {
    if ((result.error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("Docker Compose wurde nicht gefunden. Nutze für Admin-Befehle `./start-all.sh docker` oder eine TypeScript-Laufzeit mit den Projektabhängigkeiten.");
    }
    throw result.error;
  }
  process.exit(result.status ?? 1);
}
