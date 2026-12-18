#!/usr/bin/env bash
set -euo pipefail

pnpm --filter @readest/readest-app exec dotenv -e .env.tauri -- \
  tauri build --bundles app --config '{"bundle":{"createUpdaterArtifacts":false}}'

mkdir -p target/release/bundle/dmg
hdiutil create -volname "Readest" \
  -srcfolder target/release/bundle/macos/Readest.app \
  -ov -format UDZO \
  target/release/bundle/dmg/Readest_0.12.26_aarch64.dmg
