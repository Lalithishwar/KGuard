// Pre-configured Capacitor configuration for building a native Android APK
// See ANDROID_APK_GUIDE.md for step-by-step Android Studio & PWABuilder APK instructions.
const config = {
  appId: 'org.kinguard.familysafety',
  appName: 'KinGuard',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;
