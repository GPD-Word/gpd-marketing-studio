import { getApps, initializeApp } from "firebase/app";
import { getMessaging, getToken, isSupported, onMessage, type MessagePayload } from "firebase/messaging";

export type PushConfig = {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  vapidKey: string;
};

let messaging: ReturnType<typeof getMessaging> | null = null;

function getFirebaseMessaging(config: PushConfig) {
  const app = getApps().find((item) => item.name === "[DEFAULT]") ?? initializeApp({
    apiKey: config.apiKey,
    authDomain: config.authDomain,
    projectId: config.projectId,
    storageBucket: config.storageBucket,
    messagingSenderId: config.messagingSenderId,
    appId: config.appId,
  });
  messaging ??= getMessaging(app);
  return messaging;
}

export async function loadPushConfig(): Promise<PushConfig | null> {
  const response = await fetch("/firebase-config.json", { cache: "no-store" });
  if (!response.ok) return null;
  const config = await response.json() as Partial<PushConfig>;
  if (!config.apiKey || !config.projectId || !config.appId || !config.messagingSenderId || !config.vapidKey) {
    return null;
  }
  return config as PushConfig;
}

export async function requestPushToken(): Promise<string> {
  const config = await loadPushConfig();
  if (!config) throw new Error("Firebase web push is not configured.");
  if (!(await isSupported())) throw new Error("Push notifications are not supported in this browser.");
  if ("Notification" in window === false) throw new Error("Notifications are not supported.");

  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notification permission was not granted.");

  const registration = await navigator.serviceWorker.register("/firebase-messaging-sw.js");
  await navigator.serviceWorker.ready;
  const client = getFirebaseMessaging(config);
  return getToken(client, {
    vapidKey: config.vapidKey,
    serviceWorkerRegistration: registration,
  });
}

export async function listenForForegroundPush(
  handler: (payload: MessagePayload, registration: ServiceWorkerRegistration) => void,
): Promise<() => void> {
  const config = await loadPushConfig();
  if (!config || !(await isSupported()) || Notification.permission !== "granted") return () => undefined;
  const registration = await navigator.serviceWorker.register("/firebase-messaging-sw.js");
  await navigator.serviceWorker.ready;
  const client = getFirebaseMessaging(config);
  return onMessage(client, (payload) => handler(payload, registration));
}
