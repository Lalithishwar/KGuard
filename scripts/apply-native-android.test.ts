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
    assert.equal(result.kotlinFilesCopied, 11);
    assert.equal(result.resourceFilesCopied, 3);
    assert.equal(result.removedGeneratedMainJava, true);

    const pkgDir = path.join(androidDir, 'app', 'src', 'main', 'java', 'org', 'kinguard', 'familysafety');
    assert.equal(fs.existsSync(path.join(pkgDir, 'MainActivity.java')), false);
    for (const file of [
      'MainActivity.kt',
      'KinGuardPrefs.kt',
      'KinGuardFirestoreClient.kt',
      'KinGuardForegroundService.kt',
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
  } finally {
    fs.rmSync(androidDir, { recursive: true, force: true });
  }
});
