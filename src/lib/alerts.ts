import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import type { TriggeredAlert } from "./repo";

let checked = false;
let granted = false;

/** Ask the OS for notification permission once (desktop usually auto-grants). */
export async function ensureNotifyPermission(): Promise<boolean> {
  if (checked) return granted;
  try {
    granted = await isPermissionGranted();
    if (!granted) granted = (await requestPermission()) === "granted";
  } catch {
    granted = false;
  }
  checked = true;
  return granted;
}

const LABEL: Record<string, string> = {
  stop: "Stop-loss",
  tp1: "Take-profit 1",
  tp2: "Take-profit 2",
  custom: "Alert",
};

export function alertLabel(type: string): string {
  return LABEL[type] ?? "Alert";
}

/** Fire a native desktop notification per triggered alert. */
export async function fireAlertNotifications(triggered: TriggeredAlert[]): Promise<void> {
  if (!triggered.length) return;
  if (!(await ensureNotifyPermission())) return;
  for (const t of triggered) {
    sendNotification({
      title: `${t.symbol} — ${alertLabel(t.alertType)} hit`,
      body: `Price ${t.price} crossed ${t.threshold}`,
    });
  }
}
