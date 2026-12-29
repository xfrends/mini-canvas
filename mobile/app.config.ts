import type { ExpoConfig } from 'expo/config';

/**
 * APP_VARIANT=development makes a separate "Mini Canvas Dev" app that also accepts http:// addresses,
 * for a server on your own computer. The normal app accepts https:// only.
 */
const dev = process.env.APP_VARIANT === 'development';
const id = dev ? 'id.web.frendi.minicanvas.dev' : 'id.web.frendi.minicanvas';

const config: ExpoConfig = {
  name: dev ? 'Mini Canvas Dev' : 'Mini Canvas',
  slug: 'mini-canvas',
  version: '1.0.0',
  orientation: 'default',
  icon: './assets/icon.png',
  userInterfaceStyle: 'automatic',
  ios: {
    bundleIdentifier: id,
    supportsTablet: true,
    infoPlist: {
      // The file picker of the web view offers the camera; without these texts iOS closes the app.
      NSCameraUsageDescription: 'Take a photo or video to use in your design.',
      NSMicrophoneUsageDescription: 'Record sound with a video you take for your design.',
      // Only the standard HTTPS encryption of the system is used.
      ITSAppUsesNonExemptEncryption: false,
      NSAppTransportSecurity: dev ? { NSAllowsArbitraryLoads: true } : { NSAllowsArbitraryLoads: false },
    },
  },
  android: {
    package: id,
    adaptiveIcon: {
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundColor: '#2f5fd0',
    },
    // Signed-in state stays on the device.
    allowBackup: false,
    // Added by libraries, not needed: files are saved through the system's folder picker.
    blockedPermissions: [
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
      ...(dev ? [] : ['android.permission.SYSTEM_ALERT_WINDOW']),
    ],
    predictiveBackGestureEnabled: false,
  },
  plugins: [
    'expo-secure-store',
    'expo-sharing',
    ['expo-splash-screen', { image: './assets/splash-icon.png', imageWidth: 140, backgroundColor: '#f4f4f1', dark: { backgroundColor: '#17181a' } }],
    ['expo-build-properties', { android: { usesCleartextTraffic: dev } }],
  ],
  extra: { allowHttp: dev },
};

export default config;
