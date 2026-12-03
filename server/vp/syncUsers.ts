import { emit } from "./diagnostics";
import { getNotificationRecipients, type NotificationRecipientStore } from "./types";
import type { NtfyService } from "./service";

export async function syncUsers(store: NotificationRecipientStore, service: Pick<NtfyService, "ensureServerPublisher" | "ensureReaderCredentials">): Promise<number> {
  await service.ensureServerPublisher();
  let count = 0;
  for (const recipient of await getNotificationRecipients(store)) {
    const user = recipient.user;
    await service.ensureReaderCredentials(user.ntfy_topic, user.ntfy_username, user.ntfy_password);
    count += 1;
  }
  emit("ntfy.users_synced", { users: count });
  return count;
}

export interface SyncUsersDependencies {
  buildStore(): NotificationRecipientStore;
  createService(): Pick<NtfyService, "ensureServerPublisher" | "ensureReaderCredentials">;
}

export async function runSyncUsers(dependencies: SyncUsersDependencies): Promise<number> {
  return syncUsers(dependencies.buildStore(), dependencies.createService());
}
