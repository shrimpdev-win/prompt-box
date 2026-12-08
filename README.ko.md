<p align="center"><img src="src-tauri/icons/app-icon.svg" width="88" alt="PromptBox"></p>
<h1 align="center">PromptBox</h1>
<p align="center">자주 쓰는 프롬프트를 내 PC에 정리하고, <code>{{변수}}</code>를 채워 원하는 앱에 바로 붙여넣는 Windows 데스크톱 라이브러리입니다.</p>

<p align="center">
  <a href="https://shrimpdev.win/ko/programs/promptbox/"><img alt="shrimpdev.win 다운로드" src="https://img.shields.io/badge/Download-shrimpdev.win-0f6cbd"></a>
  <a href="https://github.com/shrimpdev-win/prompt-box/actions/workflows/check.yml"><img alt="Checks" src="https://github.com/shrimpdev-win/prompt-box/actions/workflows/check.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="GPL-3.0-only" src="https://img.shields.io/badge/License-GPL--3.0-blue"></a>
  <a href="https://shrimpdev.win/ko/programs/promptbox/"><img alt="Version v0.3.0" src="https://img.shields.io/badge/Version-v0.3.0-326d54"></a>
  <img alt="Tauri 2 · Rust · React 19" src="https://img.shields.io/badge/Stack-Tauri%202%20%C2%B7%20Rust%20%C2%B7%20React%2019-43556c">
  <img alt="Windows x64" src="https://img.shields.io/badge/Platform-Windows%20x64-0078d4">
  <img alt="EN · KO · ZH · JA" src="https://img.shields.io/badge/Languages-EN%20%C2%B7%20KO%20%C2%B7%20ZH%20%C2%B7%20JA-654e88">
</p>

<p align="center">
  <strong><a href="https://shrimpdev.win/ko/programs/promptbox/">공식 사이트 및 Windows 다운로드 (shrimpdev.win)</a></strong> · <a href="https://shrimpdev.win/en/programs/promptbox/">English Download Page</a>
</p>

[English](README.md) | **한국어**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/library-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/library-ko.png">
  <img src="docs/screenshots/library-ko.png" alt="목록에서 회의록 예제를 선택하고 회의 메모, 독자, 출력 기준을 채운 라이브러리" width="100%">
</picture>

## 왜 PromptBox인가요?

회의록을 정리할 때마다 같은 지시문을 다시 쓸 필요가 없습니다. 프롬프트를 한 번 저장해 두고, 그날의 회의 메모만 바꿔 쓰세요. 라이브러리는 Windows PC에 저장되며 오프라인에서도 작동합니다. 사용 기록을 외부로 전송하지 않으며 클라우드 계정이나 API 키도 필요 없습니다. 세 창에서 프롬프트, 즐겨찾기, 입력값을 함께 사용합니다. 가상화 목록은 프롬프트 2만 건을 처리하며, 화면과 기본 예제는 각각 한국어·영어·중국어 간체·일본어를 지원합니다.

## 세 창으로 프롬프트 사용하기

1. **라이브러리** — **요약·정리 → 요약 01 · 회의록·결정·할 일**을 선택합니다. **채우기** 탭에 회의 메모, 읽을 사람, 원하는 출력 형식을 입력하세요. **채워서 복사**를 누르고 문서에 `Ctrl+V`로 붙여넣습니다.
2. **빠른 호출** — 작성 중인 앱에 커서를 두고 `Ctrl+Shift+Space`를 누릅니다. 검색 결과에서 변수를 채우면 미리보기가 바로 바뀝니다. 자동 붙여넣기가 켜져 있고 대상 창이 있으면 **붙여넣기**로 해당 창에 보냅니다. 클립보드에 복사할 수도 있습니다.
3. **도킹 패널** — **보기 → 도킹 패널**을 열어 화면 왼쪽이나 오른쪽에 고정합니다. 카테고리 또는 즐겨찾기에서 프롬프트를 골라 `Ctrl+Enter`로 복사하세요. 텍스트 드롭을 지원하는 앱으로는 완성본을 끌어다 놓을 수 있습니다. `{{@클립보드}}` 또는 `{{@clipboard}}`가 있는 템플릿은 **복사**를 눌러 현재 클립보드 내용을 채웁니다.

| 빠른 호출 | 도킹 패널 |
| :--- | :--- |
| <img src="docs/screenshots/quick-popup.png" width="460" alt="meeting 검색 결과와 입력값을 반영한 후속 메일 프롬프트"> | <img src="docs/screenshots/dock-panel.png" width="190" alt="카테고리별 결과, 변수 입력란, 복사 버튼이 보이는 도킹 패널"> |

- **채워서 복사 / 그대로 복사** — 라이브러리에서 **채워서 복사**를 누르면 입력한 값이 변수 자리에 들어갑니다. **그대로 복사**는 중괄호와 변수 이름을 포함한 원문을 복사합니다. **빈 값 그대로 복사**를 선택하면 창을 열어 두고 비어 있는 변수 이름을 표시합니다.

### 빠른 호출 창

| 단축키 | 동작 |
| --- | --- |
| `Enter` | 검색창이나 결과 목록에서는 첫 빈 입력란으로 이동합니다. 모두 채웠으면 기본 동작을 실행합니다. 한 줄 입력란에서는 실행을 요청하고, 여러 줄 입력란에서는 줄을 바꿉니다. |
| `Ctrl+Enter` | 빈 값을 허용하고 기본 동작을 실행합니다. 자동 붙여넣기가 켜져 있고 대상 창이 있으면 붙여넣고, 그 밖에는 클립보드에 복사합니다. |
| `Alt+1…9` | 해당 번호의 결과를 선택합니다. 입력 변수가 없으면 즉시 실행하고, 있으면 입력란으로 이동합니다. |
| `Ctrl+L` | 선택한 프롬프트를 라이브러리에서 엽니다. |
| `Ctrl+C` | 선택한 텍스트가 있으면 그 부분을 복사합니다. 선택한 텍스트가 없으면 완성본을 복사하며, 빈 변수가 있으면 먼저 알려 줍니다. |
| `Esc` | 변수 입력란에서는 결과 목록으로 돌아갑니다. 검색창에 검색어가 있으면 지우고, 그 밖에는 빠른 호출 창을 숨깁니다. |

**빈 값 그대로 복사**를 선택하면 빠른 호출 창을 열어 두고 비어 있는 변수 이름을 표시합니다. 빈칸을 마저 채운 뒤 다시 복사할 수 있습니다.

## 주요 기능

| 할 일 | 사용 방법 |
| --- | --- |
| 변수 채우기 | `{{변수}}`가 있는 프롬프트는 채우기 탭으로 열립니다. 같은 이름의 변수는 한 번만 입력합니다. 복사 시점의 클립보드 내용은 `{{@clipboard}}` 또는 `{{@클립보드}}`, 날짜는 `{{@today}}` 또는 `{{@오늘}}`로 넣으세요. |
| 프롬프트 찾기 | 검색 v2는 제목 일치를 우선하고 퍼지 검색과 초성 검색을 지원합니다. `ㅎㅇㄹ`으로 회의록을 찾거나 `cat:요약 var:true`로 변수가 있는 요약 프롬프트만 볼 수 있습니다. `fav:true`를 더하면 즐겨찾기로 좁힙니다. |
| 편집과 대량 정리 | 대량 정리 표에서 선택한 항목을 이동하거나 태그 추가, 합치기, 내보내기를 실행합니다. 편집 도중 창이 닫히면 다음 편집 때 초안을 새 프롬프트로 복구해 검토할 수 있습니다. |
| 이전 내용 복원 | 전체 기록 5 MiB 한도에서 프롬프트마다 최근 버전을 최대 10개까지 비교하고 복원합니다. 설정에서 직전 자동 백업을 복원하거나, JSON 내보내기와 가져오기로 다른 PC에 옮길 수 있습니다. |
| 기본 예제로 시작 | 4개 언어에 각각 코딩부터 번역까지 8개 분야의 프롬프트 40개가 들어 있습니다. 화면 언어와 기본 예제 언어는 따로 바꿀 수 있습니다. |
| 최소 권한으로 접근 | 세 창이 사용하는 클립보드·파일 대화상자·창 제어 권한을 Tauri에서 지정합니다. 데스크톱 콘텐츠 보안 정책은 연결 대상을 앱 내부 통신으로 제한합니다. |

## 다운로드 및 설치

공식 Windows x64 설치 파일은 개발새우 공식 웹사이트에서 내려받을 수 있습니다.

- **한국어**: [**개발새우(shrimpdev.win)에서 PromptBox 내려받기**](https://shrimpdev.win/ko/programs/promptbox/)
- **English**: [**Download on shrimpdev.win**](https://shrimpdev.win/en/programs/promptbox/) · **简体中文**: [下载页面](https://shrimpdev.win/zh/programs/promptbox/) · **日本語**: [ダウンロードページ](https://shrimpdev.win/ja/programs/promptbox/)

`PromptBox_0.3.0_x64-setup.exe`를 실행해 설치한 뒤 시작 메뉴에서 **PromptBox**를 여세요.

다른 앱과 단축키가 겹치면 **시스템 트레이 → 라이브러리 열기 → 파일 → 설정**에서 변경하세요. 빠른 호출 창이 열려 있으면 `Ctrl+L`로도 라이브러리로 이동할 수 있습니다.

## 소스 빌드 및 검증

Windows에 Node.js 24 LTS (24.15.0+), Rust 안정판 MSVC 도구 체인, **C++를 사용한 데스크톱 개발** 워크로드를 포함한 Visual Studio Build Tools, WebView2 런타임을 설치합니다. 저장소 루트에서 개발 앱을 실행합니다.

```powershell
npm ci
npm run tauri dev
```

개발 앱을 닫은 뒤 아래 명령으로 검사를 실행하고 Windows 설치 파일을 만듭니다.

```powershell
npx playwright install chromium
npm run check
npm run tauri -- build
```

v0.3.0 검증 범위는 **Vitest 916건, Rust 189건, Playwright 브라우저 검사 68건**입니다. 통합 검사에는 카탈로그, 번역, 릴리스 메타데이터 검증도 포함됩니다.

## 문서

| 알아볼 내용 | 문서 |
| --- | --- |
| 세 창의 구조, 데이터 모델, 저장 방식 | [아키텍처](docs/ARCHITECTURE.md) |
| 기본 프롬프트와 예제 언어 변경 | [프롬프트 카탈로그](docs/PROMPT_CATALOG.md) |
| 패키징과 릴리스 검증 | [릴리스 가이드](docs/RELEASE.md) |
| 버전별 변경 사항 | [변경 기록](CHANGELOG.md) |
| 버그 수정과 기능 기여 | [기여 안내](CONTRIBUTING.md) |
| 보안 문제 제보 | [보안 정책](SECURITY.md) |

## 라이선스

저작권 © 2026 shrimpdev. PromptBox는 GNU General Public License v3.0(`GPL-3.0-only`)으로 배포합니다. [라이선스 전문](LICENSE)
