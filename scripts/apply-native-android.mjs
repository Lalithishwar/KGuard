import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_PATH = path.join('org', 'kinguard', 'familysafety');

export const REQUIRED_ANDROID_PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.ACCESS_FINE_LOCATION',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.ACCESS_BACKGROUND_LOCATION',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_LOCATION',
  'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
  'android.permission.FOREGROUND_SERVICE_CAMERA',
  'android.permission.FOREGROUND_SERVICE_MICROPHONE',
  'android.permission.USE_FULL_SCREEN_INTENT',
  'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.WAKE_LOCK',
  'android.permission.VIBRATE',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
  'android.permission.CAMERA',
  'android.permission.RECORD_AUDIO',
  'android.permission.READ_CALL_LOG',
  'android.permission.READ_CONTACTS',
  'android.permission.SYSTEM_ALERT_WINDOW',
  'android.permission.PACKAGE_USAGE_STATS',
  'android.permission.QUERY_ALL_PACKAGES',
];

const MANIFEST_COMPONENTS_BLOCK = `
        <!-- KinGuard Native 24/7 Background Safety Components -->
        <activity
            android:name=".KinGuardLockActivity"
            android:exported="false"
            android:launchMode="singleTask"
            android:excludeFromRecents="true"
            android:screenOrientation="portrait" />

        <service
            android:name=".KinGuardForegroundService"
            android:enabled="true"
            android:exported="false"
            android:foregroundServiceType="location|dataSync|camera|microphone" />

        <service
            android:name=".KinGuardNotificationListener"
            android:label="KinGuard Safety Notification Sync"
            android:exported="true"
            android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE">
            <intent-filter>
                <action android:name="android.service.notification.NotificationListenerService" />
            </intent-filter>
        </service>

        <service
            android:name=".KinGuardAppBlockerService"
            android:label="KinGuard App Blocker &amp; Study Lock"
            android:exported="true"
            android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE">
            <intent-filter>
                <action android:name="android.accessibilityservice.AccessibilityService" />
            </intent-filter>
            <meta-data
                android:name="android.accessibilityservice"
                android:resource="@xml/accessibility_service_config" />
        </service>

        <receiver
            android:name=".KinGuardBootReceiver"
            android:enabled="true"
            android:exported="true"
            android:directBootAware="true">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.LOCKED_BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
                <action android:name="android.intent.action.QUICKBOOT_POWERON" />
                <action android:name="com.htc.intent.action.QUICKBOOT_POWERON" />
                <action android:name="org.kinguard.familysafety.ACTION_KEEPALIVE_ALARM" />
            </intent-filter>
        </receiver>

        <receiver
            android:name=".KinGuardDeviceAdminReceiver"
            android:label="KinGuard Uninstall Lock"
            android:description="@string/kinguard_device_admin_description"
            android:exported="true"
            android:permission="android.permission.BIND_DEVICE_ADMIN">
            <meta-data
                android:name="android.app.device_admin"
                android:resource="@xml/device_admin_policies" />
            <intent-filter>
                <action android:name="android.app.action.DEVICE_ADMIN_ENABLED" />
            </intent-filter>
        </receiver>
`;

function copyDirRecursive(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) return [];
  fs.mkdirSync(destDir, { recursive: true });
  const copied = [];
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copied.push(...copyDirRecursive(srcPath, destPath));
    } else {
      fs.copyFileSync(srcPath, destPath);
      copied.push(destPath);
    }
  }
  return copied;
}

export function patchRootBuildGradle(content) {
  let updated = content;
  if (!updated.includes('kotlin-gradle-plugin')) {
    const depNeedle = 'dependencies {';
    const idx = updated.indexOf(depNeedle);
    if (idx !== -1) {
      const insertPos = idx + depNeedle.length;
      updated =
        updated.slice(0, insertPos) +
        `\n        classpath "org.jetbrains.kotlin:kotlin-gradle-plugin:1.9.25"` +
        updated.slice(insertPos);
    }
  }
  return updated;
}

export function patchAppBuildGradle(content) {
  let updated = content;

  // 1. Apply kotlin-android plugin
  if (!updated.includes('kotlin-android')) {
    const appPluginMatch = updated.match(/apply plugin:\s*['"]com\.android\.application['"]/);
    if (appPluginMatch && appPluginMatch.index !== undefined) {
      const endPos = appPluginMatch.index + appPluginMatch[0].length;
      updated =
        updated.slice(0, endPos) +
        `\napply plugin: 'kotlin-android'` +
        updated.slice(endPos);
    } else {
      updated = `apply plugin: 'kotlin-android'\n` + updated;
    }
  }

  // 2. Ensure Java 17 / Kotlin JVM 17 compatibility & release lint safety inside android { ... }
  if (!updated.includes('kotlinOptions')) {
    const androidIdx = updated.indexOf('android {');
    if (androidIdx !== -1) {
      const insertPos = androidIdx + 'android {'.length;
      updated =
        updated.slice(0, insertPos) +
        `\n    compileOptions {\n        sourceCompatibility JavaVersion.VERSION_17\n        targetCompatibility JavaVersion.VERSION_17\n    }\n    kotlinOptions {\n        jvmTarget = '17'\n    }\n    lint {\n        checkReleaseBuilds false\n        abortOnError false\n    }` +
        updated.slice(insertPos);
    }
  }

  // 3. Add Google Play Services Location, Native Google Sign-In, Chrome Custom Tabs & AndroidX Core KTX
  if (!updated.includes('play-services-location')) {
    const depsIdx = updated.lastIndexOf('dependencies {');
    if (depsIdx !== -1) {
      const insertPos = depsIdx + 'dependencies {'.length;
      updated =
        updated.slice(0, insertPos) +
        `\n    implementation 'androidx.core:core-ktx:1.13.1'\n    implementation 'androidx.browser:browser:1.8.0'\n    implementation 'com.google.android.gms:play-services-location:21.3.0'\n    implementation 'com.google.android.gms:play-services-auth:21.2.0'` +
        updated.slice(insertPos);
    }
  }

  return updated;
}

export function patchAndroidManifest(content) {
  let updated = content;

  // 1. Ensure xmlns:tools is declared on <manifest> so tools:ignore="ProtectedPermissions" is valid XML
  if (!updated.includes('xmlns:tools=')) {
    updated = updated.replace(
      '<manifest ',
      '<manifest xmlns:tools="http://schemas.android.com/tools" '
    );
  }

  // 2. Insert missing <uses-permission> tags before <application
  const appStartIdx = updated.indexOf('<application');
  if (appStartIdx === -1) {
    throw new Error('AndroidManifest.xml does not contain <application> tag.');
  }

  const missingPerms = REQUIRED_ANDROID_PERMISSIONS.filter(
    (perm) => !updated.includes(`android:name="${perm}"`)
  );
  if (missingPerms.length > 0) {
    const permsXml =
      missingPerms
        .map((p) =>
          p === 'android.permission.PACKAGE_USAGE_STATS'
            ? `    <uses-permission android:name="${p}" tools:ignore="ProtectedPermissions" />`
            : `    <uses-permission android:name="${p}" />`
        )
        .join('\n') + '\n\n';
    updated = updated.slice(0, appStartIdx) + permsXml + updated.slice(appStartIdx);
  }

  // 3. Enable lock-screen wake flags & kinguard://auth deep-link intent-filter inside MainActivity
  if (!updated.includes('android:showWhenLocked=')) {
    updated = updated.replace(
      /(<activity\b[^>]*android:name="[^"]*MainActivity"[^>]*?)(\/?>)/,
      '$1 android:showWhenLocked="true" android:turnScreenOn="true"$2'
    );
  }
  if (!updated.includes('android:scheme="kinguard"')) {
    const deepLinkFilter = `\n            <intent-filter>\n                <action android:name="android.intent.action.VIEW" />\n                <category android:name="android.intent.category.DEFAULT" />\n                <category android:name="android.intent.category.BROWSABLE" />\n                <data android:scheme="kinguard" android:host="auth" />\n            </intent-filter>\n`;
    const mainActRegex = /(<activity\b[^>]*android:name="[^"]*MainActivity"[^>]*>)([\s\S]*?)(<\/activity>)/;
    const selfClosingMainRegex = /<activity\b([^>]*android:name="[^"]*MainActivity"[^>]*)\/>/;
    if (mainActRegex.test(updated)) {
      updated = updated.replace(mainActRegex, `$1$2${deepLinkFilter}        $3`);
    } else if (selfClosingMainRegex.test(updated)) {
      updated = updated.replace(
        selfClosingMainRegex,
        `<activity$1>${deepLinkFilter}        </activity>`
      );
    }
  }

  // 4. Insert KinGuard native components idempotently right before </application>
  if (!updated.includes('KinGuardForegroundService')) {
    const appEndIdx = updated.lastIndexOf('</application>');
    if (appEndIdx === -1) {
      throw new Error('AndroidManifest.xml does not contain </application> closing tag.');
    }
    updated = updated.slice(0, appEndIdx) + MANIFEST_COMPONENTS_BLOCK + '\n    ' + updated.slice(appEndIdx);
  }

  return updated;
}

/**
 * Patches a Capacitor-generated `android/` project with all KinGuard native Kotlin
 * background services, Accessibility app blocker, Device Admin uninstall lock,
 * Notification Listener, Call Log observer, and WebView bridge.
 */
export function applyNativeAndroid(androidDir, repoRoot) {
  const nativeRoot = path.join(repoRoot, 'android-native');
  const kotlinSrcDir = path.join(nativeRoot, 'kotlin', PACKAGE_PATH);
  const resSrcDir = path.join(nativeRoot, 'res');

  if (!fs.existsSync(androidDir)) {
    throw new Error(`Android directory not found at ${androidDir}. Run "npx cap add android" first.`);
  }
  if (!fs.existsSync(kotlinSrcDir)) {
    throw new Error(`Native Kotlin source directory not found at ${kotlinSrcDir}.`);
  }

  const javaTargetDir = path.join(androidDir, 'app', 'src', 'main', 'java', PACKAGE_PATH);
  fs.mkdirSync(javaTargetDir, { recursive: true });

  // Remove Capacitor's generated MainActivity.java so MainActivity.kt owns the entry class cleanly
  const generatedMainJava = path.join(javaTargetDir, 'MainActivity.java');
  if (fs.existsSync(generatedMainJava)) {
    fs.unlinkSync(generatedMainJava);
  }

  // Copy all Kotlin files & XML resources
  const copiedKotlin = copyDirRecursive(kotlinSrcDir, javaTargetDir);
  const resTargetDir = path.join(androidDir, 'app', 'src', 'main', 'res');
  const copiedRes = copyDirRecursive(resSrcDir, resTargetDir);

  // Patch root android/build.gradle
  const rootGradlePath = path.join(androidDir, 'build.gradle');
  if (fs.existsSync(rootGradlePath)) {
    const raw = fs.readFileSync(rootGradlePath, 'utf8');
    fs.writeFileSync(rootGradlePath, patchRootBuildGradle(raw), 'utf8');
  }

  // Patch android/app/build.gradle
  const appGradlePath = path.join(androidDir, 'app', 'build.gradle');
  if (fs.existsSync(appGradlePath)) {
    const raw = fs.readFileSync(appGradlePath, 'utf8');
    fs.writeFileSync(appGradlePath, patchAppBuildGradle(raw), 'utf8');
  }

  // Patch android/app/src/main/AndroidManifest.xml
  const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  if (fs.existsSync(manifestPath)) {
    const raw = fs.readFileSync(manifestPath, 'utf8');
    fs.writeFileSync(manifestPath, patchAndroidManifest(raw), 'utf8');
  }

  return {
    kotlinFilesCopied: copiedKotlin.length,
    resourceFilesCopied: copiedRes.length,
    removedGeneratedMainJava: !fs.existsSync(generatedMainJava),
  };
}

// CLI entry point
const __filename = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  const repoRoot = path.resolve(path.dirname(__filename), '..');
  const androidDir = path.join(repoRoot, 'android');
  const summary = applyNativeAndroid(androidDir, repoRoot);
  console.log(
    `[KinGuard Native Android] Successfully patched ${androidDir}: ` +
      `${summary.kotlinFilesCopied} Kotlin files, ${summary.resourceFilesCopied} XML resources.`
  );
}
