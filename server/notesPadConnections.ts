import type { Duplex } from 'node:stream';

const nonOwnerSockets = new Map<string, Set<Duplex>>();

export function registerNotesPadNonOwnerSocket(padID: string, socket: Duplex): void {
  let sockets = nonOwnerSockets.get(padID);
  if (!sockets) {
    sockets = new Set();
    nonOwnerSockets.set(padID, sockets);
  }
  sockets.add(socket);
  const cleanup = () => {
    const current = nonOwnerSockets.get(padID);
    if (!current) return;
    current.delete(socket);
    if (current.size === 0) nonOwnerSockets.delete(padID);
  };
  socket.once('close', cleanup);
  socket.once('error', cleanup);
}

export function closeNotesPadNonOwnerSockets(padID: string): void {
  const sockets = nonOwnerSockets.get(padID);
  if (!sockets) return;
  nonOwnerSockets.delete(padID);
  for (const socket of sockets) {
    try {
      socket.destroy();
    } catch {
      // Verbindung ist bereits geschlossen.
    }
  }
}
