pnpm --filter @readest/readest-app exec dotenv -e .env.tauri -- tauri build --target x86_64-apple-darwin --bundles app || true
mkdir -p target/x86_64-apple-darwin/release/bundle/dmg
hdiutil create -volname "Readest" \
  -srcfolder target/x86_64-apple-darwin/release/bundle/macos/Readest.app \
  -ov -format UDZO \
  target/x86_64-apple-darwin/release/bundle/dmg/Readest_0.12.26_x64.dmg
