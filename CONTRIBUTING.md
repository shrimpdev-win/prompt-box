# Contributing to PromptBox

## Run the app

Use Node.js 24 LTS (24.15.0 or later in the 24.x series) and npm. To run the Windows desktop app, install stable Rust with the MSVC toolchain, Visual Studio C++ Build Tools with the Windows SDK, and the Microsoft Edge WebView2 Runtime.

From the repository root, install dependencies with `npm ci`. The two development modes use separate backends.

| Command | What opens |
| --- | --- |
| `npm run dev` | Vite serves the browser UI. The browser backend keeps its own local library. |
| `npm run tauri dev` | Tauri starts Vite and opens the native app. Use this mode for tray, shortcut, window and paste changes. |

## Check your change

Run these commands from the repository root. Playwright uses Chromium for browser tests. Rust's formatting and lint checks use the `rustfmt` and `clippy` components.

```powershell
npx playwright install chromium
npm run check
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --lib --tests -- -D warnings
```

If you edit catalog sources, regenerate the checked-in data with `npm run catalog:build` before running the checks. For desktop integration changes, run `npm run test:native` on a signed-in Windows desktop. See the [architecture](docs/ARCHITECTURE.md) and [release guide](docs/RELEASE.md).

## Open a pull request

Keep each pull request focused on one change. Describe the behavior before and after, how to reproduce a bug, and which checks you ran. Include a screenshot for visible changes and a regression test when it helps demonstrate a fix. For changes to storage or templates, explain the effect on existing libraries. Report vulnerabilities privately using the [security policy](SECURITY.md).

By submitting a contribution, you agree to license it under the GNU General Public License version 3 only (`GPL-3.0-only`). Include third-party material only when you have the right to contribute it under compatible terms, and retain required notices. [Project license](LICENSE)

## 한국어 요약

Node.js 24 LTS(24.x 계열의 24.15.0 이상)와 Rust stable, Windows C++ 빌드 도구, WebView2를 준비하고 `npm ci`를 실행하세요. 브라우저 개발은 `npm run dev`, 데스크톱 기능 확인은 `npm run tauri dev`를 사용합니다. PR에는 변경 이유와 재현 방법, 위 검사 결과를 적어 주세요. 기여물에는 프로젝트와 같은 GPL-3.0-only가 적용됩니다.
