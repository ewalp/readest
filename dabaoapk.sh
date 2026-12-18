export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export NDK_HOME="${NDK_HOME:-$(ls -d "$ANDROID_HOME/ndk/"* | sort -V | tail -n 1)}"
pnpm --filter @readest/readest-app exec dotenv -e .env.tauri -- \
  tauri android build --apk -t aarch64 --config '{"identifier":"com.bilingify.readest"}'
