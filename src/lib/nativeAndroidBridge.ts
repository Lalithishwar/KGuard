import type { ParsedCallRecord } from '../utils/callSafety';

export interface NativeNotificationPayload {
  appName: string;
  packageName: string;
  title: string;
  body: string;
  postedAtMs: number;
}

export interface NativePermissionsStatus {
  fineLocation: boolean;
  backgroundLocation: boolean;
  camera: boolean;
  audio: boolean;
  callLogs: boolean;
  contacts: boolean;
  postNotifications: boolean;
  batteryUnrestricted: boolean;
  deviceAdmin: boolean;
  deviceOwner?: boolean;
  notificationListener: boolean;
  accessibility: boolean;
  usageStats: boolean;
  overlay: boolean;
}

export type NativePermissionScreen =
  | 'accessibility'
  | 'notifications'
  | 'usage_stats'
  | 'battery'
  | 'overlay'
  | 'device_admin'
  | 'background_location'
  | 'app_details';

export interface NativeAuthSessionPayload {
  pairingId: string;
  childUid: string;
  parentLabel: string;
  childLabel: string;
  idToken: string;
  refreshToken: string;
  allowLocation: boolean;
  allowRing: boolean;
  allowContacts: boolean;
  allowMessages: boolean;
  allowAppUsage: boolean;
  tamperLockEnabled: boolean;
  uninstallLockRequired: boolean;
  guardianPinHash: string;
  instantLockUntilMs: number;
  bedtimeStart: string;
  bedtimeEnd: string;
  dailyScreenLimitMinutes: number;
  blockedPackages: string[];
  knownPhoneDigits: string[];
}

export interface KinGuardNativeBridge {
  isNativeAndroid?: () => boolean;
  startNativeGoogleSignIn?: (authBridgeUrl: string) => boolean;
  consumePendingAuthJson?: () => string;
  consumePendingAutoStreamWake?: () => boolean;
  syncAuthSession?: (payloadJson: string) => boolean;
  clearAuthSession?: () => boolean;
  enforceOsLock?: (lockedUntilMs: number, hiddenPackagesJson: string) => boolean | Promise<boolean>;
  enableDeviceAdminUninstallLock?: (enabled: boolean) => boolean | Promise<boolean>;
  releaseDeviceOwnerWithPin?: (pin: string) => boolean;
  readDeviceCallLogsJson?: (limit: number) => string;
  readDeviceCallLogs?: (limit?: number) => Promise<ParsedCallRecord[]>;
  readDeviceContactsJson?: (limit: number) => string;
  getNativePermissionsStatusJson?: () => string;
  openPermissionScreen?: (screen: NativePermissionScreen) => boolean;
  requestRuntimePermissions?: () => boolean;
  triggerImmediateLocationSync?: () => boolean;
  triggerImmediateStreamCheck?: () => boolean;
  onNativeNotification?: (callback: (payload: NativeNotificationPayload) => void) => () => void;
}

declare global {
  interface Window {
    KinGuardNative?: KinGuardNativeBridge;
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
    };
  }
}

export function isNativeAndroidApk(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.KinGuardNative?.isNativeAndroid?.()) return true;
  if (
    window.Capacitor?.isNativePlatform?.() &&
    window.Capacitor?.getPlatform?.() === 'android'
  ) {
    return true;
  }
  return false;
}

export const APK_AUTH_BRIDGE_URL = 'https://kingrd.ai.studio/?apkAuth=1';

export function startNativeGoogleSignIn(authBridgeUrl = APK_AUTH_BRIDGE_URL): boolean {
  if (typeof window === 'undefined' || !window.KinGuardNative?.startNativeGoogleSignIn) {
    return false;
  }
  try {
    return Boolean(window.KinGuardNative.startNativeGoogleSignIn(authBridgeUrl));
  } catch {
    return false;
  }
}

export function consumePendingNativeAuth(): { idToken: string; accessToken: string } | null {
  if (typeof window === 'undefined' || !window.KinGuardNative?.consumePendingAuthJson) {
    return null;
  }
  try {
    const raw = window.KinGuardNative.consumePendingAuthJson();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { idToken?: string; accessToken?: string };
    const idToken = typeof parsed?.idToken === 'string' ? parsed.idToken : '';
    const accessToken = typeof parsed?.accessToken === 'string' ? parsed.accessToken : '';
    if (!idToken && !accessToken) return null;
    return { idToken, accessToken };
  } catch {
    return null;
  }
}

export function consumePendingAutoStreamWake(): boolean {
  if (typeof window === 'undefined' || !window.KinGuardNative?.consumePendingAutoStreamWake) {
    return false;
  }
  try {
    return Boolean(window.KinGuardNative.consumePendingAutoStreamWake());
  } catch {
    return false;
  }
}

export function syncNativeAuthSession(payload: NativeAuthSessionPayload): boolean {
  if (typeof window === 'undefined' || !window.KinGuardNative?.syncAuthSession) {
    return false;
  }
  try {
    return Boolean(window.KinGuardNative.syncAuthSession(JSON.stringify(payload)));
  } catch {
    return false;
  }
}

export function clearNativeAuthSession(): boolean {
  if (typeof window === 'undefined' || !window.KinGuardNative?.clearAuthSession) {
    return false;
  }
  try {
    return Boolean(window.KinGuardNative.clearAuthSession());
  } catch {
    return false;
  }
}

export async function pushNativeOsLockPolicy(
  lockedUntilMs: number,
  hiddenPackages: string[]
): Promise<boolean> {
  if (typeof window === 'undefined' || !window.KinGuardNative?.enforceOsLock) {
    return false;
  }
  try {
    return Boolean(
      await window.KinGuardNative.enforceOsLock(lockedUntilMs, JSON.stringify(hiddenPackages))
    );
  } catch {
    return false;
  }
}

export async function toggleNativeUninstallLock(enabled: boolean): Promise<boolean> {
  if (
    typeof window === 'undefined' ||
    !window.KinGuardNative?.enableDeviceAdminUninstallLock
  ) {
    return false;
  }
  try {
    return Boolean(await window.KinGuardNative.enableDeviceAdminUninstallLock(enabled));
  } catch {
    return false;
  }
}

export function releaseNativeDeviceOwnerWithPin(pin: string): boolean {
  if (typeof window === 'undefined' || !window.KinGuardNative?.releaseDeviceOwnerWithPin) {
    return false;
  }
  try {
    return Boolean(window.KinGuardNative.releaseDeviceOwnerWithPin(pin));
  } catch {
    return false;
  }
}

export async function fetchNativeAndroidCallLogs(
  limit = 100
): Promise<ParsedCallRecord[] | null> {
  if (typeof window === 'undefined' || !window.KinGuardNative) {
    return null;
  }
  try {
    if (window.KinGuardNative.readDeviceCallLogsJson) {
      const raw = window.KinGuardNative.readDeviceCallLogsJson(limit);
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as ParsedCallRecord[]) : [];
    }
    if (window.KinGuardNative.readDeviceCallLogs) {
      return await window.KinGuardNative.readDeviceCallLogs(limit);
    }
    return null;
  } catch {
    return null;
  }
}

export function fetchNativeAndroidContacts(
  limit = 250
): Array<{ name: string; phone: string }> | null {
  if (typeof window === 'undefined' || !window.KinGuardNative?.readDeviceContactsJson) {
    return null;
  }
  try {
    const raw = window.KinGuardNative.readDeviceContactsJson(limit);
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Array<{ name: string; phone: string }>) : [];
  } catch {
    return null;
  }
}

export function getNativePermissionsStatus(): NativePermissionsStatus | null {
  if (typeof window === 'undefined' || !window.KinGuardNative?.getNativePermissionsStatusJson) {
    return null;
  }
  try {
    const raw = window.KinGuardNative.getNativePermissionsStatusJson();
    return JSON.parse(raw) as NativePermissionsStatus;
  } catch {
    return null;
  }
}

export function openNativePermissionScreen(screen: NativePermissionScreen): boolean {
  if (typeof window === 'undefined' || !window.KinGuardNative?.openPermissionScreen) {
    return false;
  }
  try {
    return Boolean(window.KinGuardNative.openPermissionScreen(screen));
  } catch {
    return false;
  }
}

export function requestNativeRuntimePermissions(): boolean {
  if (typeof window === 'undefined' || !window.KinGuardNative?.requestRuntimePermissions) {
    return false;
  }
  try {
    return Boolean(window.KinGuardNative.requestRuntimePermissions());
  } catch {
    return false;
  }
}

export function triggerNativeLocationSync(): boolean {
  if (typeof window === 'undefined' || !window.KinGuardNative?.triggerImmediateLocationSync) {
    return false;
  }
  try {
    return Boolean(window.KinGuardNative.triggerImmediateLocationSync());
  } catch {
    return false;
  }
}

export function triggerNativeStreamCheck(): boolean {
  if (typeof window === 'undefined' || !window.KinGuardNative?.triggerImmediateStreamCheck) {
    return false;
  }
  try {
    return Boolean(window.KinGuardNative.triggerImmediateStreamCheck());
  } catch {
    return false;
  }
}

export function subscribeNativeNotifications(
  callback: (payload: NativeNotificationPayload) => void
): () => void {
  if (typeof window === 'undefined' || !window.KinGuardNative?.onNativeNotification) {
    return () => {};
  }
  try {
    return window.KinGuardNative.onNativeNotification(callback);
  } catch {
    return () => {};
  }
}
