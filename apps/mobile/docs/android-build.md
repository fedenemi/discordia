# Android builds on Windows

Use the root lockfile and Node 22.22.3/npm 11.19.0. Install Android Studio's SDK
and select JDK 17 explicitly for this Gradle build. Android Studio's bundled JBR
can change independently of this repository; do not assume it is the required
build JDK. See [Android's JDK guidance](https://developer.android.com/build/jdks).

DIS-184's local build failed in Worklets/Screens CMake configuration under JBR
25.0.2 with a restricted `java.lang.System` warning. The same targeted tasks
passed with the installed Temurin 17.0.15. Native builds can retain existing
Gradle/Kotlin deprecation and SDK XML version warnings; do not suppress them.

Generate Android files through Expo when absent, preserving any existing local
generated configuration. `apps/mobile/android` is ignored. From `apps/mobile`:

```powershell
$env:JAVA_HOME = '<installed JDK 17 directory>'
$env:ANDROID_HOME = '<Android SDK directory>'
$env:PATH = '<Node 22.22.3 directory>;' + $env:JAVA_HOME + '\bin;' + $env:PATH
npx expo prebuild --platform android --no-install
```

For push notifications, set `GOOGLE_SERVICES_JSON` to the path of the Firebase
`google-services.json` for `com.anonymous.discordiamobile` before prebuild and the
Gradle build. Keep that file outside the repository; without it the APK builds but
hides push. See [push notifications](../../../docs/push-notifications.md).

The Docker testing build (`Dockerfile.local`, started by Infra's `local-up.sh`)
receives the same file only as the optional BuildKit secret `google_services`,
with its SHA-256 in the `GOOGLE_SERVICES_SHA256` build argument. Secrets are not
part of BuildKit's cache key, so that digest makes a changed or removed file
rebuild the APK. `scripts/build-local-android.mjs` checks the digest, exports
`GOOGLE_SERVICES_JSON` to the mounted path for prebuild and Gradle, verifies the
APK contains `google_app_id` and `extra.pushNotifications`, and records
`push_notifications` in `build-info.json`. Without the secret it builds as
before. A direct build from the App root:

```bash
docker buildx build --file apps/mobile/Dockerfile.local \
  --secret id=google_services,src=/path/outside/repo/google-services.json \
  --build-arg GOOGLE_SERVICES_SHA256="$(sha256sum /path/outside/repo/google-services.json | cut -d ' ' -f 1)" \
  --build-arg EXPO_PUBLIC_API_BASE_URL=http://<PC IPv4>:18006/ \
  --output type=local,dest=<output directory> .
```

`.dockerignore` excludes any `google-services.json`, so a copy left in the
checkout never enters the build context.

Build through the generated Gradle wrapper. Release builds include JavaScript;
the normal debug development client requires Expo's development server. Set the
existing public `EXPO_PUBLIC_API_BASE_URL` to the appropriate Gateway origin
before bundling. Never put credentials in this value. Local HTTP is allowed by
the generated debug manifest; production release networking requires HTTPS.

## Long workspace paths

Ninja can reject object filenames longer than 260 characters under deep Windows
worktrees. A `subst` drive can shorten native paths but make Metro fail to resolve
the `@discordia/shared` workspace junction. Build from the original checkout
and use the opt-in [native staging script](../../../scripts/android-native-build.init.gradle)
to place CMake artifacts in a short directory:

```powershell
# Run from apps/mobile/android; use a dedicated staging directory per worktree.
.\gradlew.bat --init-script ..\..\..\scripts\android-native-build.init.gradle `
  -PdiscordiaNativeBuildDirectory=D:/Temp/dis184-native/app `
  app:assembleRelease -PreactNativeArchitectures=x86_64 --max-workers=2
```

`discordiaNativeBuildDirectory` is a local Gradle property, not an application
environment variable. The script changes only the app's external native build
directory, using Android's supported
[CMake staging configuration](https://developer.android.com/reference/tools/gradle-api/8.3/null/com/android/build/api/dsl/Cmake).
It adds no dependency, ABI, service contract, or runtime permission. Omitting
the init script restores generated defaults; cached files may remain in the
dedicated directory. Use the normal ABI set for distribution builds; `x86_64`
above is limited to the emulator. Do not publish the generated debug-signed
local acceptance APK as a production artifact.

Device evidence is recorded separately in
[DIS-184 runtime acceptance](../../../docs/dis184-runtime-acceptance.md).
Successful compilation or Expo export does not establish emulator, physical
device, or TalkBack behavior.

## Isolated emulator and ADB recovery

Give each issue a dedicated AVD, emulator console port, ADB server port and
artifact directory. Specify the ADB port and device serial on every command;
never use a shared `adb kill-server` or terminate all emulator processes.
The DIS-184 walkthrough used `emulator-5584` and ADB port 5184. Process-only
settings disabled automatic scanning so that server could not claim other
agents' devices:

```powershell
$env:ANDROID_ADB_SERVER_PORT = '5184'
$env:ADB_SERVER_SOCKET = 'tcp:127.0.0.1:5184'
$env:ADB_LOCAL_TRANSPORT_MAX_PORT = '5553'
$env:ANDROID_AVD_HOME = 'D:\Temp\dis184-avds'
# Start as an owned hidden process when a background server is needed.
adb -P 5184 nodaemon server
```

An emulator can select SwiftShader yet load incompatible EGL/GLES DLLs from
Windows System32. For DIS-184, Windows crash events and process-module paths
identified that conflict. The recovery copied emulator 37.2.12 into the owned
`D:\Temp\dis184-emulator-runtime-37.2.12` directory and copied its bundled
`lib64\gles_swiftshader\libEGL.dll`, `libGLESv2.dll` and `libGLES_CM.dll`
beside its own `qemu\windows-x86_64\qemu-system-x86_64-headless.exe`.
Module inspection confirmed EGL/GLES then loaded from the owned runtime.
Do this only when those local paths and the loader conflict are established;
leave Windows DLLs and the shared SDK untouched.

```powershell
# Run in a separate owned process, with the process-only settings above.
& 'D:\Temp\dis184-emulator-runtime-37.2.12\emulator.exe' `
  -avd DIS184_Corrective_API36 -port 5584 -cores 2 -memory 2048 `
  -no-window -no-boot-anim -no-snapshot-load -no-snapshot-save `
  -gpu swiftshader -feature -Vulkan
adb -P 5184 connect 127.0.0.1:5585
adb -P 5184 -s emulator-5584 shell getprop ro.boot.qemu.avd_name
adb -P 5184 -s emulator-5584 shell getprop sys.boot_completed
adb -P 5184 -s emulator-5584 reverse tcp:18106 tcp:18106
```

Verify the exact owned AVD identity before installation or input. A command
timeout should terminate only its own ADB client, not the shared server.
Use the owned serial for scrcpy and confirm its process environment uses the
isolated ADB socket. DIS-184 used scrcpy 5.0.1 for device-local screen/audio
capture and a UHID keyboard for TalkBack's supported default shortcuts;
ordinary injected touch input can bypass TalkBack exploration and does not
prove its gestures. For DIS-184, the owned emulator console's `event send`
hardware route delivered slot/tracking/position/pressure events and SYN reports.
Verify `avd name` first and inspect `getevent -lp` on the owned serial for the
touchscreen's coordinate range; do not reuse another device's dimensions.
Single hardware contacts exercised exploration and double tap; simultaneous
contacts in two slots exercised modal scrolling. Default down-then-left Back
and Close restored focus when the panel was opened through TalkBack touch.
Use TCP_NODELAY when driving console events over TCP to preserve double-tap
timing. This is emulator evidence, not physical-device acceptance. See
[TalkBack keyboard shortcuts](https://support.google.com/accessibility/android/answer/6110948)
and [TalkBack gestures](https://support.google.com/accessibility/android/answer/6151827),
the [Android emulator console](https://developer.android.com/studio/run/emulator-console),
and [scrcpy keyboard documentation](https://github.com/Genymobile/scrcpy/blob/v5.0.1/doc/keyboard.md).
Close only helpers created for the issue, then stop the owned emulator through
its explicit serial and terminate only the verified owned ADB server PID.
