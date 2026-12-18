pnpm --filter @readest/readest-app exec dotenv -e .env.tauri -- tauri build --bundles app || true
mkdir -p target/release/bundle/dmg
hdiutil create -volname "Readest" \
  -srcfolder target/release/bundle/macos/Readest.app \
  -ov -format UDZO \
  target/release/bundle/dmg/Readest_0.12.26_aarch64.dmg
