<p align="center"><img src="src-tauri/icons/app-icon.svg" width="88" alt="PromptBox"></p>
<h1 align="center">PromptBox</h1>
<p align="center">A fast, local-first Windows desktop prompt library — organize prompts, fill <code>{{variables}}</code>, and paste anywhere.</p>

<p align="center">
  <a href="https://shrimpdev.win/en/programs/promptbox/"><img alt="Download on shrimpdev.win" src="https://img.shields.io/badge/Download-shrimpdev.win-0f6cbd"></a>
  <a href="https://github.com/shrimpdev-win/prompt-box/actions/workflows/check.yml"><img alt="Checks" src="https://github.com/shrimpdev-win/prompt-box/actions/workflows/check.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="GPL-3.0-only" src="https://img.shields.io/badge/License-GPL--3.0-blue"></a>
  <a href="https://shrimpdev.win/en/programs/promptbox/"><img alt="Version v0.3.0" src="https://img.shields.io/badge/Version-v0.3.0-326d54"></a>
  <img alt="Tauri 2 · Rust · React 19" src="https://img.shields.io/badge/Stack-Tauri%202%20%C2%B7%20Rust%20%C2%B7%20React%2019-43556c">
  <img alt="Windows x64" src="https://img.shields.io/badge/Platform-Windows%20x64-0078d4">
  <img alt="EN · KO · ZH · JA" src="https://img.shields.io/badge/Languages-EN%20%C2%B7%20KO%20%C2%B7%20ZH%20%C2%B7%20JA-654e88">
</p>

<p align="center">
  <strong><a href="https://shrimpdev.win/en/programs/promptbox/">Official Website &amp; Windows Download (shrimpdev.win)</a></strong> · <a href="https://shrimpdev.win/ko/programs/promptbox/">한국어 다운로드 페이지</a>
</p>

**English** | [한국어](README.ko.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/library-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/library-light.png">
  <img src="docs/screenshots/library-light.png" alt="Library showing the selected meeting notes template with the pilot decision, audience and output format filled in" width="100%">
</picture>

## Why PromptBox?

Keep one copy of a prompt and reuse it wherever you write. Your library lives on your Windows PC and works offline, with zero telemetry. You can start without a cloud account or an API key. Three windows share the same prompts, favorites and saved inputs. Virtualized lists handle libraries of 20,000 prompts. The interface and starter catalog each support English, Korean, Simplified Chinese and Japanese.

## Three-window workflow

1. **Library** — Open **Summaries** and select **Summary 01 · Meeting notes, decisions & actions**. In **Fill**, enter the meeting notes, audience and desired format. Click **Fill and copy**, then paste into your document with `Ctrl+V`.
2. **Quick Access** — Keep the cursor in the destination app and press `Ctrl+Shift+Space`. Search, fill the fields and check the live preview. With auto-paste enabled and a destination available, **Paste** sends the result back to that window. You can also copy it to the clipboard.
3. **Edge Dock** — Choose **View → Dock panel** to keep prompts beside your work. Pin the panel to either edge, browse by category or favorite, and press `Ctrl+Enter` to copy. You can also drag filled text into apps that accept text drops. For templates containing `{{@clipboard}}` or `{{@클립보드}}`, use **Copy** so the current clipboard text is included.

| Quick Access | Edge Dock |
| :--- | :--- |
| <img src="docs/screenshots/quick-popup.png" width="460" alt="Search results for meeting alongside a live follow-up prompt preview"> | <img src="docs/screenshots/dock-panel.png" width="190" alt="Dock with grouped results, filled variables and the Copy button"> |

- **Fill and copy / Copy template** — In the Library, **Fill and copy** substitutes your inputs. **Copy template** keeps the original text, including the variable names and braces. If you choose **Copy with empty fields**, the Library stays open and lists the missing variables.

### Quick Access shortcuts

| Shortcut | Action |
| --- | --- |
| `Enter` | In search or results, go to the first empty field. If all fields are filled, run the primary action. In a single-line field, request the action. In a multiline field, insert a line break. |
| `Ctrl+Enter` | Run the primary action with empty fields allowed. This pastes when auto-paste has a destination, or copies to the clipboard otherwise. |
| `Alt+1…9` | Select the numbered result. A prompt without variables runs immediately. A prompt with variables moves focus to an input field. |
| `Ctrl+L` | Open the selected prompt in the Library. |
| `Ctrl+C` | Copy the selected text. With no text selected, copy the filled prompt. A warning lists any missing fields. |
| `Esc` | From a variable field, return to the results. In the search box, clear a nonempty query. Otherwise, hide Quick Access. |

If you choose **Copy with empty fields**, Quick Access stays open and lists the missing variables so you can finish the prompt.

## Key features

| Task | How it works |
| --- | --- |
| Fill a template | A prompt with `{{variables}}` opens on the Fill tab. Repeated names share one input. Use `{{@clipboard}}` for clipboard text or `{{@today}}` for the date at copy time. |
| Find a prompt | Search v2 ranks title matches first and supports fuzzy matches and Korean initial consonants such as `ㅎㅇㄹ` for `회의록`. Combine terms with filters such as `cat:Summaries var:true` or `fav:true`. |
| Edit and organize | Use the bulk grid to move, tag, merge or export a selection. The editor can recover an interrupted draft as a new prompt for you to review. |
| Restore earlier work | Compare up to 10 revisions per prompt within a shared 5 MiB history limit. Restore a previous version, recover the library from its automatic backup, or move it to another PC using JSON export and import. |
| Start with examples | Each of the four catalogs contains 40 prompts across eight categories, from coding to translation. Change the example language separately from the UI language. |
| Keep data local | A scoped Tauri capability grants the three app windows the clipboard, dialog and window operations they need. The desktop content security policy restricts connections to local app IPC. |

## Download and install

Download the official Windows x64 installer from the PromptBox website:

- **English**: [**Download PromptBox on shrimpdev.win**](https://shrimpdev.win/en/programs/promptbox/)
- **한국어**: [**개발새우(shrimpdev.win)에서 내려받기**](https://shrimpdev.win/ko/programs/promptbox/)
- **简体中文**: [在 shrimpdev.win 下载](https://shrimpdev.win/zh/programs/promptbox/) · **日本語**: [shrimpdev.win でダウンロード](https://shrimpdev.win/ja/programs/promptbox/)

Run `PromptBox_0.3.0_x64-setup.exe`, follow the multilingual installer, and launch **PromptBox** from the Start menu.

If another app uses the default shortcut, open the PromptBox system tray menu and choose **Open library → File → Settings** to change it. From Quick Access, `Ctrl+L` also opens the Library.

## Build from source and verify

On Windows, install Node.js 24 LTS (24.15.0+), the stable Rust MSVC toolchain, Visual Studio Build Tools with **Desktop development with C++**, and the WebView2 Runtime. Run these commands from the repository root.

```powershell
npm ci
npm run tauri dev
```

Close the development app, then run the checks and build the Windows installers.

```powershell
npx playwright install chromium
npm run check
npm run tauri -- build
```

The v0.3.0 verification suite covers **916 Vitest tests, 189 Rust tests and 68 Playwright browser tests**. The combined check also validates the catalog, translations and release metadata.

## Documentation

| For | Read |
| --- | --- |
| The three windows, data model and persistence | [Architecture](docs/ARCHITECTURE.md) |
| Starter prompts and example-language changes | [Prompt catalog](docs/PROMPT_CATALOG.md) |
| Packaging and release verification | [Release guide](docs/RELEASE.md) |
| Changes by version | [Changelog](CHANGELOG.md) |
| Contributing a fix or feature | [Contributing](CONTRIBUTING.md) |
| Reporting a security issue | [Security policy](SECURITY.md) |

## License

Copyright © 2026 shrimpdev. PromptBox is distributed under the GNU General Public License v3.0 (`GPL-3.0-only`). [License text](LICENSE)
