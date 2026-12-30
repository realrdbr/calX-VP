import { constants as fsConstants } from "node:fs";
import { DatabaseSync, backup } from "node:sqlite";
import {
  chmod,
  lstat,
  mkdtemp,
  open,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { archiveEntries, createTar } from "./archive.ts";
import { isMain } from "./common.ts";

export async function writeNtfySnapshot(
  sourceDirectory = "/var/lib/ntfy",
  output: Writable = process.stdout,
): Promise<void> {
  const temporary = await mkdtemp(join(tmpdir(), "calle-ntfy-snapshot-"));
  await chmod(temporary, 0o700);
  try {
    for (const name of ["auth.db", "cache.db"]) {
      const source = join(sourceDirectory, name);
      const info = await lstat(source);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new Error(`ntfy database is not a regular file: ${name}`);
      }
      const database = new DatabaseSync(source, { readOnly: true });
      try {
        await backup(database, join(temporary, name));
      } finally {
        database.close();
      }
    }
    const tarPath = join(temporary, "ntfy.tar");
    await createTar(archiveEntries(temporary, [
      { source: join(temporary, "auth.db"), name: "auth.db" },
      { source: join(temporary, "cache.db"), name: "cache.db" },
    ]), tarPath);
    const tarHandle = await open(tarPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    await pipeline(tarHandle.createReadStream(), output);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  writeNtfySnapshot().catch(error => {
    console.error("[backup] ntfy snapshot failed:", error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
