import {
  isPermissionGranted,
  sendNotification,
} from "@tauri-apps/plugin-notification";

export const withoutMarkup = (text: string) =>
  text.replaceAll("<", "‹").replaceAll(">", "›");

export async function notify(
  title: string,
  body?: string,
  extra?: Record<string, unknown>
): Promise<boolean> {
  if (!(await isPermissionGranted())) {
    return false;
  }
  sendNotification({ title, body: body && withoutMarkup(body), extra });
  return true;
}
