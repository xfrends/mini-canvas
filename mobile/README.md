# Mini Canvas for Android and iOS

An Expo app (React Native, TypeScript) for tablets first, and phones. The sign-in screen asks for
**Server URL, username and password**; after that the app shows the editor of that server. The
agent, ffmpeg and your designs stay on the server, so the app needs a connection.

## What the server needs

- This version of Mini Canvas or newer (`GET /api/app` must answer), reachable over HTTPS, with
  `CANVAS_ALLOWED_HOSTS`, `CANVAS_LOGIN_USER` and `CANVAS_LOGIN_PASSWORD` set. See
  [DEPLOY.md](../DEPLOY.md).
- The username and password are those two settings. The app keeps the address and the username on
  the device, never the password.

## Try it against a server on this computer

The normal app accepts `https://` only. The development variant ("Mini Canvas Dev") also accepts
`http://`. With an Android device or emulator connected and the Android SDK installed:

```bash
npm install
APP_VARIANT=development npx expo prebuild --platform android --clean
APP_VARIANT=development npx expo run:android
adb reverse tcp:4321 tcp:4321      # then sign in to http://localhost:4321
```

## Build an APK or an iOS app

GitHub builds a signed APK whenever something in this folder changes on `main` or `android`
(`.github/workflows/android.yml`) and puts it in the pre-release
[`android-latest`](https://github.com/xfrends/mini-canvas/releases/tag/android-latest).

With [EAS](https://docs.expo.dev/build/introduction/), Expo's cloud build (it uploads this folder;
needs an Expo account):

```bash
npx eas-cli login
npx eas-cli init
npx eas-cli build --platform android --profile apk    # a link to the .apk
npx eas-cli build --platform ios --profile ios        # needs a paid Apple Developer account
npx eas-cli submit --platform ios                     # then test it through TestFlight
```

EAS creates and keeps the Android signing key. Download a copy (`npx eas-cli credentials`) and store
it safely: without that key an installed app cannot be updated.

To build the APK on your own computer instead (JDK 17 and the Android SDK), run
`npx expo prebuild --platform android --clean`, then `./gradlew assembleRelease` in `android/`. That
APK is signed with a public debug key: fine for trying it, not for handing out.

## How it fits together

- `src/SignIn.tsx`, `src/server.ts`: the sign-in screen. The password goes to `POST /api/app`, which
  answers with a ticket that works once; the web view trades it for its session cookie at `/app/enter`.
- `src/Editor.tsx`: the web view. It opens only pages of the server; other links go to the browser.
- `src/files.ts`: files made in the editor arrive in parts from `src/scripts/native-app.ts` in the web
  app; an exported MP4 is downloaded through a link that works for ten minutes.
