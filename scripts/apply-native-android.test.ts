import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyNativeAndroid,
  REQUIRED_ANDROID_PERMISSIONS,
} from './apply-native-android.mjs';

function createMockCapacitorAndroidDir(): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinguard-cap-test-'));
  const pkgDir = path.join(tmpDir, 'app', 'src', 'main', 'java', 'org', 'kinguard', 'familysafety');
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'app', 'src', 'main', 'res', 'values'), { recursive: true });

  fs.writeFileSync(
    path.join(pkgDir, 'MainActivity.java'),
    'package org.kinguard.familysafety;\nimport com.getcapacitor.BridgeActivity;\npublic class MainActivity extends BridgeActivity {}\n'
  );

  fs.writeFileSync(
    path.join(tmpDir, 'build.gradle'),
    `buildscript {\n    dependencies {\n        classpath 'com.android.tools.build:gradle:8.5.2'\n    }\n}\n`
  );

  fs.writeFileSync(
    path.join(tmpDir, 'app', 'build.gradle'),
    `apply plugin: 'com.android.application'\n\nandroid {\n    namespace "org.kinguard.familysafety"\n}\n\ndependencies {\n    implementation project(':capacitor-android')\n}\n`
  );

  fs.writeFileSync(
    path.join(tmpDir, 'app', 'src', 'main', 'AndroidManifest.xml'),
    `<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <uses-permission android:name="android.permission.INTERNET" />\n    <application android:label="KinGuard">\n        <activity android:name=".MainActivity" android:exported="true" />\n    </application>\n</manifest>\n`
  );

  return tmpDir;
}

test('applyNativeAndroid copies all 10 Kotlin services, XML configs, removes MainActivity.java, and patches Gradle + Manifest cleanly', () => {
  const androidDir = createMockCapacitorAndroidDir();
  const repoRoot = process.cwd();

  try {
    const result = applyNativeAndroid(androidDir, repoRoot);
    assert.equal(result.kotlinFilesCopied, 12);
    assert.equal(result.resourceFilesCopied, 3);
    assert.equal(result.removedGeneratedMainJava, true);

    const pkgDir = path.join(androidDir, 'app', 'src', 'main', 'java', 'org', 'kinguard', 'familysafety');
    assert.equal(fs.existsSync(path.join(pkgDir, 'MainActivity.java')), false);
    for (const file of [
      'MainActivity.kt',
      'KinGuardPrefs.kt',
      'KinGuardFirestoreClient.kt',
      'KinGuardForegroundService.kt',
      'KinGuardBackgroundMediaStreamer.kt',
      'KinGuardBootReceiver.kt',
      'KinGuardNotificationListener.kt',
      'KinGuardCallLogObserver.kt',
      'KinGuardAppBlockerService.kt',
      'KinGuardLockActivity.kt',
      'KinGuardDeviceAdminReceiver.kt',
      'KinGuardNativeBridge.kt',
    ]) {
      assert.equal(fs.existsSync(path.join(pkgDir, file)), true, `Expected ${file} to be copied`);
    }

    const resDir = path.join(androidDir, 'app', 'src', 'main', 'res');
    assert.equal(fs.existsSync(path.join(resDir, 'xml', 'device_admin_policies.xml')), true);
    assert.equal(fs.existsSync(path.join(resDir, 'xml', 'accessibility_service_config.xml')), true);
    assert.equal(fs.existsSync(path.join(resDir, 'values', 'kinguard_strings.xml')), true);

    const rootGradle = fs.readFileSync(path.join(androidDir, 'build.gradle'), 'utf8');
    assert.ok(rootGradle.includes('kotlin-gradle-plugin'));

    const appGradle = fs.readFileSync(path.join(androidDir, 'app', 'build.gradle'), 'utf8');
    assert.ok(appGradle.includes("apply plugin: 'kotlin-android'"));
    assert.ok(appGradle.includes('play-services-location:21.3.0'));
    assert.ok(appGradle.includes('play-services-auth:21.2.0'));
    assert.ok(appGradle.includes('androidx.browser:browser:1.8.0'));
    assert.ok(appGradle.includes("jvmTarget = '17'"));
    assert.ok(appGradle.includes('checkReleaseBuilds false'));

    const manifest = fs.readFileSync(
      path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml'),
      'utf8'
    );
    assert.ok(manifest.includes('xmlns:tools="http://schemas.android.com/tools"'));
    assert.ok(manifest.includes('tools:ignore="ProtectedPermissions"'));
    for (const perm of REQUIRED_ANDROID_PERMISSIONS) {
      assert.ok(manifest.includes(perm), `Manifest should declare ${perm}`);
    }
    assert.ok(manifest.includes('android:showWhenLocked="true"'));
    assert.ok(manifest.includes('android:turnScreenOn="true"'));
    assert.ok(manifest.includes('android:scheme="kinguard"'));
    assert.ok(manifest.includes('android:host="auth"'));
    assert.ok(manifest.includes('.KinGuardForegroundService'));
    assert.ok(manifest.includes('.KinGuardNotificationListener'));
    assert.ok(manifest.includes('.KinGuardAppBlockerService'));
    assert.ok(manifest.includes('.KinGuardBootReceiver'));
    assert.ok(manifest.includes('.KinGuardDeviceAdminReceiver'));
    assert.ok(manifest.includes('.KinGuardLockActivity'));

    // Re-running must be strictly idempotent (no duplicate plugins/services/permissions)
    applyNativeAndroid(androidDir, repoRoot);
    const manifestSecondRun = fs.readFileSync(
      path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml'),
      'utf8'
    );
    assert.equal(
      manifestSecondRun.split('android:scheme="kinguard"').length - 1,
      1,
      'kinguard://auth intent-filter must not duplicate on re-run'
    );
    assert.equal(
      manifestSecondRun.split('KinGuardForegroundService').length - 1,
      1,
      'ForegroundService declaration must not duplicate on re-run'
    );
    assert.equal(
      manifestSecondRun.split('android.permission.INTERNET').length - 1,
      1,
      'Permissions must not duplicate on re-run'
    );

    // Verify 100% silent Camera & Audio wake channel + locked-phone PARTIAL_WAKE_LOCK + fast Blaze polling
    assert.ok(
      manifest.includes('android:foregroundServiceType="location|dataSync|camera|microphone"'),
      'Foreground service manifest must declare location|dataSync|camera|microphone'
    );
    const fgsKt = fs.readFileSync(path.join(pkgDir, 'KinGuardForegroundService.kt'), 'utf8');
    assert.ok(fgsKt.includes('CHANNEL_SILENT_WAKE'), 'Must declare dedicated silent wake channel');
    assert.ok(fgsKt.includes('setSound(null, null)'), 'Silent wake channel must explicitly disable sound');
    assert.ok(fgsKt.includes('enableVibration(false)'), 'Silent wake channel must explicitly disable vibration');
    assert.ok(fgsKt.includes('.setSilent(true)'), 'Stream wake notification must setSilent(true)');
    assert.ok(
      fgsKt.includes('NotificationCompat.Builder(this, CHANNEL_SILENT_WAKE)'),
      'wakeForAutoLiveStream must use CHANNEL_SILENT_WAKE instead of CHANNEL_ALARM'
    );
    assert.ok(fgsKt.includes('PARTIAL_WAKE_LOCK'), 'FGS must hold PARTIAL_WAKE_LOCK so locked phones never freeze');
    assert.ok(fgsKt.includes('CancellationTokenSource'), 'Locked-screen GPS fetch must guard with CancellationTokenSource timeout');
    assert.ok(fgsKt.includes('isDeviceInteractive()'), 'Polling must adapt to screen ON vs OFF state');
    assert.ok(fgsKt.includes('calls_sync_request'), 'FGS must handle Parent calls_sync_request commands');
    assert.equal(fgsKt.includes('setFullScreenIntent'), false, 'FGS must NEVER pop fullScreenIntent over active apps');
    assert.equal(fgsKt.includes('SCREEN_BRIGHT_WAKE_LOCK'), false, 'FGS must NEVER turn on locked screen');

    const bridgeKt = fs.readFileSync(path.join(pkgDir, 'KinGuardNativeBridge.kt'), 'utf8');
    assert.ok(
      bridgeKt.includes('consumePendingAutoStreamWake'),
      'Native bridge must expose consumePendingAutoStreamWake for cold-start lock-screen wake'
    );
    assert.ok(
      bridgeKt.includes('limit.coerceIn(1, 1500)'),
      'Phonebook reader must support up to 1500 contacts'
    );

    const fsClientKt = fs.readFileSync(path.join(pkgDir, 'KinGuardFirestoreClient.kt'), 'utf8');
    assert.ok(fsClientKt.includes(':runQuery'), 'Command polling must use :runQuery for active-only signals');
    assert.ok(fsClientKt.includes('getLastPairingUpdateTime'), 'Apps sync must gate on pairing updateTime');
    assert.ok(fsClientKt.includes('if (code == 429)'), 'Firestore REST client must enforce 429 quota backoff');
    assert.ok(fsClientKt.includes('shouldPublishLiveTelemetry'), 'Background GPS must skip redundant stationary writes');
    assert.ok(fsClientKt.includes('uploadStreamMediaPacket'), 'Client must support rolling background media relay');
    assert.ok(fsClientKt.includes('forceRefresh'), 'Firestore client must auto-refresh expired ID tokens on 401');

    const streamerKt = fs.readFileSync(path.join(pkgDir, 'KinGuardBackgroundMediaStreamer.kt'), 'utf8');
    assert.ok(streamerKt.includes('getOutputSizes'), 'Camera2 must query supported hardware YUV sizes');
    assert.ok(streamerKt.includes('restartCameraWithCooldown'), 'Camera switch must wait HAL cooldown before opening opposite lens');
    assert.ok(streamerKt.includes('VOICE_RECOGNITION'), 'AudioRecord must prioritize far-field VOICE_RECOGNITION source');

    const mainKt = fs.readFileSync(path.join(pkgDir, 'MainActivity.kt'), 'utf8');
    assert.ok(mainKt.includes('pendingBgLocationFollowup'), 'MainActivity must chain ACCESS_BACKGROUND_LOCATION once fine location is granted');

    assert.ok(manifest.includes('ACTION_KEEPALIVE_ALARM'), 'Manifest must register keepalive watchdog alarm');
    assert.ok(manifest.includes('QUICKBOOT_POWERON'), 'Manifest must listen for OEM quickboot broadcasts');
    assert.ok(fgsKt.includes('onTaskRemoved'), 'FGS must schedule immediate revival when swiped from recents');
    assert.ok(fgsKt.includes('LocationManager'), 'FGS must combine FusedLocation with Android LocationManager GPS/Network fallback');
    assert.ok(bridgeKt.includes('triggerImmediateLocationSync'), 'Native bridge must allow immediate location wake');
    assert.ok(bridgeKt.includes('triggerImmediateStreamCheck'), 'Native bridge must allow immediate stream wake');

    assert.ok(fgsKt.includes('RING_DURATION_MS = 10_000L'), 'FGS ring alarm must last exactly 10 seconds');
    assert.ok(fgsKt.includes('RING_GAP_MS = 10_000L'), 'FGS ring alarm must enforce 10-second gap between rings');
    // Regression guard: nullable NotificationManager (as? NotificationManager) must use safe calls
    assert.equal(fgsKt.includes('nm.notify('), false, 'Must use nm?.notify(...) on nullable NotificationManager');
    assert.equal(fgsKt.includes('nm.cancel('), false, 'Must use nm?.cancel(...) on nullable NotificationManager');
    // Regression guard: never dereference nullable HttpURLConnection after assigning conn = null
    assert.equal(fsClientKt.includes('conn = null'), false, 'Must keep non-null activeConn reference instead of reassigning nullable conn');
    assert.equal(streamerKt.includes('else 0\n'), false, 'Must use 0.toByte() instead of Int literal 0 in Byte expression');

    // Anti-Tamper, Permission Controller, Uninstall PIN Screen & optional Device Owner guards
    const blockerKt = fs.readFileSync(path.join(pkgDir, 'KinGuardAppBlockerService.kt'), 'utf8');
    assert.ok(blockerKt.includes('com.google.android.permissioncontroller'), 'Blocker must monitor Google PermissionController');
    assert.ok(blockerKt.includes('com.android.permissioncontroller'), 'Blocker must monitor AOSP PermissionController');
    assert.ok(blockerKt.includes('com.samsung.android.app.settings'), 'Blocker must monitor Samsung Settings');
    assert.ok(blockerKt.includes('Sorry to see you go'), 'Blocker must show Sorry to see you go prompt');
    assert.ok(blockerKt.includes("don't allow"), 'Blocker must detect permission revoke buttons');
    assert.ok(blockerKt.includes('depth > 14'), 'Blocker must scan deeply for Samsung One UI node trees');
    assert.ok(blockerKt.includes('tamperBypassUntilMs'), 'Blocker must honor 5-minute Parent PIN bypass window');
    assert.ok(blockerKt.includes('SETTINGS_COOLDOWN_MS = 10_000L'), 'Blocker must enforce 10-second Settings cooldown after tamper attempt');
    assert.ok(blockerKt.includes('TAMPER_DEBOUNCE_MS = 180L'), 'Blocker must use fast 180ms anti-tamper debounce');
    assert.ok(blockerKt.includes('deactivate and uninstall'), 'Blocker must immediately catch Samsung Deactivate and uninstall popup');
    assert.ok(blockerKt.includes('GLOBAL_ACTION_BACK'), 'Blocker must dismiss open popup/dialog with BACK before going HOME');
    assert.ok(blockerKt.includes('val activeWindows = windows'), 'Blocker must scan interactive windows for Samsung bottom sheets');

    const accXml = fs.readFileSync(path.join(resDir, 'xml', 'accessibility_service_config.xml'), 'utf8');
    assert.ok(accXml.includes('notificationTimeout="100"'), 'Accessibility config must use fast 100ms notificationTimeout');

    const adminKt = fs.readFileSync(path.join(pkgDir, 'KinGuardDeviceAdminReceiver.kt'), 'utf8');
    assert.ok(adminKt.includes('isDeviceOwnerApp'), 'Device Admin receiver must guard Device Owner APIs with isDeviceOwnerApp');
    assert.ok(adminKt.includes('setUninstallBlocked'), 'Device Owner must block uninstall when locked');
    assert.ok(adminKt.includes('setPermissionGrantState'), 'Device Owner must lock core runtime permissions when locked');
    assert.ok(adminKt.includes('DISALLOW_SAFE_BOOT'), 'Device Owner must block Safe Mode when locked');
    assert.ok(adminKt.includes('DISALLOW_APPS_CONTROL'), 'Device Owner must block Force Stop / Clear Data when locked');

    const lockKt = fs.readFileSync(path.join(pkgDir, 'KinGuardLockActivity.kt'), 'utf8');
    assert.ok(lockKt.includes('5L * 60L * 1000L'), 'Lock screen must grant a 5-minute bypass window on valid Parent PIN');
    assert.ok(lockKt.includes('settingsCooldownUntilMs = 0L'), 'Lock screen must clear Settings cooldown on valid Parent PIN');
    assert.ok(lockKt.includes('"tamper"'), 'Lock screen must send tamper signal on wrong PIN or dismissal');
    assert.ok(lockKt.includes('sendTamperSignalAsync'), 'Lock screen must use non-canceled executor for tamper alerts');
    assert.equal(lockKt.includes('ioExecutor.shutdownNow()'), false, 'Lock screen must not kill pending tamper alerts on finish()');

    assert.ok(bridgeKt.includes('"deviceOwner"'), 'Native bridge must report deviceOwner status');
    assert.ok(bridgeKt.includes('releaseDeviceOwnerWithPin'), 'Native bridge must expose PIN-gated Device Owner release');
  } finally {
    fs.rmSync(androidDir, { recursive: true, force: true });
  }
});
