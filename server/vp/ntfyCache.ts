import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface NtfyCacheCleaner {
  removeOriginal(topic: string, sequenceId: string): number;
  close(): void;
}

export function resolveNtfyCacheFile(env: NodeJS.ProcessEnv = process.env, root = process.cwd()): string | null {
  const configured = env.NTFY_CACHE_FILE?.trim();
  if (configured) return configured;
  for (const candidate of ["/var/lib/ntfy/cache.db", join(root, "data", "ntfy", "cache.db")]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function openNtfyCacheCleaner(cacheFile: string | null | undefined): NtfyCacheCleaner | null {
  const file = cacheFile?.trim();
  if (!file || !existsSync(file)) return null;
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    const table = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type='table' AND name='messages'").get();
    if (!table) {
      db.close();
      return null;
    }
    const remove = db.prepare("DELETE FROM messages WHERE topic=? AND sequence_id=? AND event<>'message_delete'");
    let closed = false;
    return {
      removeOriginal(topic: string, sequenceId: string): number {
        if (closed) return 0;
        const result = remove.run(topic, sequenceId);
        return Number(result.changes);
      },
      close(): void {
        if (closed) return;
        closed = true;
        db.close();
      },
    };
  } catch (error) {
    try { db.close(); } catch { /* Ignore close errors. */ }
    throw error;
  }
}
