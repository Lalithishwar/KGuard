# KinGuard — Native Android 24/7 APK Build Guide

KinGuard connects Parent and Child Android phones over **Firebase Cloud Firestore (HTTPS)** — both devices work across **separate networks** (4G/5G mobile data in different cities or separate Wi-Fi networks). Same Wi-Fi is **never** required.

All **11 real Android Kotlin native background services** are already written inside `android-native/kotlin/org/kinguard/familysafety/`, along with our automated Capacitor patcher (`scripts/apply-native-android.mjs`) and 1-Click GitHub Cloud APK compiler (`.github/workflows/build-kinguard-apk.yml`).

---

## Option 1 (Recommended): 1-Click Cloud APK Build via GitHub Actions (Zero Android Studio Needed!)

GitHub's free cloud Ubuntu servers will compile, zipalign, and sign your installable `KinGuard.apk` automatically in **~3 minutes**:

1. **Push this project to GitHub** (create a free repo on https://github.com and upload or push this folder).
2. Open your GitHub repository → click the **Actions** tab → select **Build KinGuard Native Android APK** (it starts automatically on push to `main`, or click **Run workflow**).
3. Wait ~3 minutes for the green checkmark → download **`KinGuard.apk`** from either:
   - **Artifacts → `KinGuard-Android-APK`** (at the bottom of the workflow run), or
   - **Releases → `KinGuard Native Android APK (Latest)`** (direct `.apk` download link you can share on your website!).
4. Transfer `KinGuard.apk` to the child's Android phone and tap to install.

### Optional: Custom Release Signing Key
If you want future APK updates to upgrade cleanly in-place with your own permanent keystore, add these optional GitHub Repository Secrets:
- `ANDROID_KEYSTORE_BASE64`
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`
- `VITE_GOOGLE_MAPS_API_KEY` (optional, if you bundle your own Google Maps API key)

If you don't add keystore secrets, the workflow automatically generates a valid 2048-bit release signing key so the `.apk` installs immediately on Android phones!

---

## What's Inside the Native Android Kotlin APK (`android-native/`)

| Kotlin Component | What It Does 24/7 (Even When App Is Closed or Screen Off) |
|---|---|
| `KinGuardForegroundService.kt` | Persistent `START_STICKY` service (`location\|dataSync`) pushing high-accuracy GPS + Route History every 3 min, polling Parent commands every 10s, ringing loud **ALARM stream at max volume** even on Silent/Locked screen, watching GPS-off tamper, and alerting on newly installed apps. |
| `KinGuardBootReceiver.kt` | Automatically restarts `KinGuardForegroundService` on device reboot (`BOOT_COMPLETED`, `LOCKED_BOOT_COMPLETED`) and app updates. |
| `KinGuardNotificationListener.kt` | Native Android `NotificationListenerService` capturing real-time WhatsApp, Instagram, Snapchat, Telegram, SMS & YouTube notifications, scanning for scams/bullying/threats/grooming, and uploading straight to Firestore. |
| `KinGuardCallLogObserver.kt` | Native `ContentObserver` on `CallLog.Calls.CONTENT_URI` that syncs incoming/outgoing/missed calls in real time and flags unknown/late-night callers in $O(1)$. |
| `KinGuardAppBlockerService.kt` | Native `AccessibilityService` enforcing parent-hidden apps, daily screen-time limits, Instant Study Lock, Bedtime Downtime, and blocking Android Settings / PackageInstaller uninstall attempts. |
| `KinGuardLockActivity.kt` | Full-screen native Kotlin Guardian Lock Screen with SHA-256 PIN verification (matching the Parent Dashboard PIN) and an always-working red **Send Emergency SOS** button. |
| `KinGuardDeviceAdminReceiver.kt` | Native Android Device Administrator (`DevicePolicyManager`) preventing direct uninstallation and firing instant `tamper` alerts to the parent if deactivation is requested. |
| `KinGuardFirestoreClient.kt` | Zero-dependency HTTPS client using Firebase SecureToken refresh + Firestore REST v1 `:commit` with `REQUEST_TIME` server timestamps (no `google-services.json` or SHA-1 mismatch errors!). |
| `KinGuardPrefs.kt` | Permanent `SharedPreferences` store surviving swipes, crashes, and full Android reboots. |
| `KinGuardNativeBridge.kt` & `MainActivity.kt` | Exposes `window.KinGuardNative` to the React UI and auto-grants WebView Camera/Mic requests once one-time Android runtime permissions are approved during setup. |

---

## Option 2: Build Locally on PC / Android Studio

```bash
npm install
npm run build
npm install --no-save @capacitor/core@6.2.0 @capacitor/cli@6.2.0 @capacitor/android@6.2.0
npx cap add android
node scripts/apply-native-android.mjs
npx cap sync android
npx cap open android
```

Then in Android Studio click **Build → Build Bundle(s) / APK(s) → Build APK(s)**.
