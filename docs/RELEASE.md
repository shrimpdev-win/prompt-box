# Windows release guide

PromptBox v0.3.0 ships as one multilingual NSIS installer and four localized x64 MSI packages. Run the commands below in PowerShell from the repository root on x64 Windows. See the [release notes](../CHANGELOG.md) and [development prerequisites](../CONTRIBUTING.md).

## Verify the source tree

```powershell
npm ci
npx playwright install chromium
npm run check
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --lib --tests -- -D warnings
```

The aggregate check includes `npm run check:release`, which checks package versions and installer configuration. Maintainers who have the external Tauri packager preflight on their PATH can also run `check-tauri-release.ps1 -RepoRoot .` to check version synchronization, icon assets and installer metadata before building. [Repository release checks](../scripts/release-check.mjs)

For desktop integration, run `npm run test:native` on a signed-in Windows desktop. The native runner uses a separate quality app identity for real dialog, focus, shortcut and paste checks. [Native workflow](../.github/workflows/native.yml)

## Build and verify the installers

```powershell
npm run tauri -- build --bundles nsis,msi
powershell -NoProfile -File scripts/verify-installer.ps1
npm run release:manifest -- --with-msi
```

| Format | Output under `src-tauri/target/release/bundle/` | Languages |
| --- | --- | --- |
| NSIS | `nsis/PromptBox_0.3.0_x64-setup.exe` | Korean, English, Simplified Chinese and Japanese in one installer |
| MSI | `msi/PromptBox_0.3.0_x64_<locale>.msi` | One each for `ko-KR`, `en-US`, `zh-CN` and `ja-JP` |

The verification script inspects the native app executable and NSIS installer for product metadata and embedded icons. It writes its findings to `qa-artifacts/`. Keep the Windows publisher set to `PromptBox` for compatibility with existing installation records. [Verifier](../scripts/verify-installer.ps1) · [Bundle configuration](../src-tauri/tauri.conf.json)

With `--with-msi`, the manifest command writes a SHA-256 sidecar and a JSON manifest beside each of the five installers. Each manifest records the version, artifact path, byte length, SHA-256 and file modification time. Plain `npm run release:manifest` processes the NSIS installer alone. [Manifest generator](../scripts/release-manifest.mjs)

The Windows release workflow runs on a version tag matching `v*` or a manual dispatch and uploads the installers, checksums and manifests as a workflow artifact. [Release workflow](../.github/workflows/release.yml)
