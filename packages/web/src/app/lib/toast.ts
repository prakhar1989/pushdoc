import { createToaster } from "@ui-sdk/solid/toast";

export const toaster = createToaster();

export function notify(title: string, description?: string) {
  toaster(title, description ? { description } : undefined);
}
