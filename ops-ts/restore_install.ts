import { constants as fsConstants } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  rm,
} from "node:fs/promises";
import { join } from "node:path";
import { isMain } from "./common.ts";

async function clearDirectory(directory: string): Promise<void> {
  const info = await lstat(directory);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error(`Restore target is not a real directory: ${directory}`);
  }
  for (const entry of await readdir(directory)) {
    const path = join(directory, entry);
    const child = await lstat(path);
    await rm(path, { recursive: child.isDirectory() && !child.isSymbolicLink() });
  }
}

async function copyTree(source: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true, mode: 0o700 });
  for (const entry of await readdir(source)) {
    const from = join(source, entry);
    const to = join(destination, entry);
    const info = await lstat(from);
    if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) {
      throw new Error(`Unsupported upload entry in restore archive: ${entry}`);
    }
    if (info.isDirectory()) {
      await copyTree(from, to);
      await chmod(to, 0o700);
    } else {
      await copyFile(from, to, fsConstants.COPYFILE_EXCL);
      await chmod(to, 0o600);
    }
  }
}

async function replaceDatabase(source: string, destination: string): Promise<void> {
  const sourceInfo = await lstat(source);
  if (sourceInfo.isSymbolicLink() || !sourceInfo.isFile()) {
    throw new Error(`ntfy database snapshot is not a regular file: ${source}`);
  }
  for (const suffix of ["", "-wal", "-shm"]) {
    const target = destination + suffix;
    try {
      await rm(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  await copyFile(source, destination, fsConstants.COPYFILE_EXCL);
  await chmod(destination, 0o600);
}

export async function installRestoredData(
  sourceRoot = "/restore-source",
  uploadsDirectory = "/restore-uploads",
  ntfyDirectory = "/var/lib/ntfy",
): Promise<void> {
  await clearDirectory(uploadsDirectory);
  const uploadsSource = join(sourceRoot, "files", "uploads");
  try {
    const info = await lstat(uploadsSource);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("Restored uploads are not a regular directory.");
    await copyTree(uploadsSource, uploadsDirectory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const ntfyInfo = await lstat(ntfyDirectory);
  if (ntfyInfo.isSymbolicLink() || !ntfyInfo.isDirectory()) {
    throw new Error("ntfy restore target is not a real directory.");
  }
  const ntfySource = join(sourceRoot, "ntfy");
  for (const name of ["auth.db", "cache.db"]) {
    await replaceDatabase(join(ntfySource, name), join(ntfyDirectory, name));
  }
}

if (isMain(import.meta.url)) {
  installRestoredData().catch(error => {
    console.error("[restore] data install failed:", error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
