; PromptBox branded NSIS installer hooks (Korean, English, Simplified Chinese, Japanese).
!define MUI_HEADERIMAGE_RIGHT
!define MUI_WELCOMEPAGE_TITLE_3LINES
!define MUI_FINISHPAGE_TITLE_3LINES

LangString PromptBoxDescription 1042 "자주 쓰는 프롬프트를 저장하고 변수를 채워 바로 복사·붙여넣기하는 데스크톱 앱입니다."
LangString PromptBoxDescription 1033 "Desktop prompt library for organizing templates, filling variables, and copying or pasting anywhere."
LangString PromptBoxDescription 2052 "用于整理模板、填写变量并随时复制或粘贴的桌面提示词管理工具。"
LangString PromptBoxDescription 1041 "テンプレートを整理し、変数を入力してすぐにコピー・貼り付けできるデスクトップアプリです。"

LangString PromptBoxWelcomeTitle 1042 "PromptBox 설치에 오신 것을 환영합니다"
LangString PromptBoxWelcomeTitle 1033 "Welcome to PromptBox Setup"
LangString PromptBoxWelcomeTitle 2052 "欢迎安装 PromptBox"
LangString PromptBoxWelcomeTitle 1041 "PromptBox のセットアップへようこそ"

LangString PromptBoxWelcome 1042 "자주 쓰는 프롬프트를 카테고리별로 보관하고, {{변수}}만 채워 원하는 앱에 바로 복사하거나 붙여넣을 수 있습니다.$\r$\n$\r$\n• 빠른 호출 (Ctrl+Shift+Space) 및 자동 붙여넣기$\r$\n• 화면 가장자리 도킹 패널 · 대량 정리 · 버전 기록$\r$\n• 한국어·영어·중국어·일본어 화면 지원$\r$\n$\r$\n[다음]을 눌러 PromptBox 설치를 시작하세요."
LangString PromptBoxWelcome 1033 "Keep reusable prompts organized by category, fill {{variables}}, and copy or paste into any app in seconds.$\r$\n$\r$\n• Quick Access (Ctrl+Shift+Space) with optional auto-paste$\r$\n• Edge Dock panel, bulk grid, and local revision history$\r$\n• Korean, English, Chinese, and Japanese interfaces$\r$\n$\r$\nClick Next to install PromptBox."
LangString PromptBoxWelcome 2052 "按分类保存常用提示词，填写 {{变量}} 后即可快速复制或粘贴到任意应用。$\r$\n$\r$\n• 快速调用 (Ctrl+Shift+Space) 与自动粘贴$\r$\n• 边缘停靠面板、批量整理与本地版本记录$\r$\n• 支持韩语、英语、简体中文与日语界面$\r$\n$\r$\n点击“下一步”开始安装 PromptBox。"
LangString PromptBoxWelcome 1041 "よく使うプロンプトをカテゴリ別に整理し、{{変数}} を入力して任意のアプリへすぐにコピー・貼り付けできます。$\r$\n$\r$\n• クイックアクセス (Ctrl+Shift+Space) と自動貼り付け$\r$\n• ドックパネル、一括整理、ローカルバージョン履歴$\r$\n• 日本語・韓国語・英語・中国語に対応$\r$\n$\r$\n「次へ」をクリックしてインストールを開始してください。"

LangString PromptBoxFinishTitle 1042 "PromptBox 설치가 완료되었습니다"
LangString PromptBoxFinishTitle 1033 "PromptBox is ready to use"
LangString PromptBoxFinishTitle 2052 "PromptBox 安装完成"
LangString PromptBoxFinishTitle 1041 "PromptBox のインストールが完了しました"

LangString PromptBoxFinishText 1042 "PromptBox가 성공적으로 설치되었습니다.$\r$\n$\r$\n앱을 실행한 뒤 어디서든 Ctrl+Shift+Space로 빠른 호출을 열거나, 라이브러리에서 프롬프트를 정리해 보세요."
LangString PromptBoxFinishText 1033 "PromptBox has been installed on your computer.$\r$\n$\r$\nLaunch the app to organize your prompts or press Ctrl+Shift+Space anywhere to open Quick Access."
LangString PromptBoxFinishText 2052 "PromptBox 已成功安装到您的计算机。$\r$\n$\r$\n启动应用即可整理提示词，或随时按 Ctrl+Shift+Space 打开快速调用。"
LangString PromptBoxFinishText 1041 "PromptBox のインストールが完了しました。$\r$\n$\r$\nアプリを起動してプロンプトを整理したり、どこからでも Ctrl+Shift+Space でクイックアクセスを開いたりできます。"

!define MUI_WELCOMEPAGE_TITLE "$(PromptBoxWelcomeTitle)"
!define MUI_WELCOMEPAGE_TEXT "$(PromptBoxWelcome)"
!define MUI_FINISHPAGE_TITLE "$(PromptBoxFinishTitle)"
!define MUI_FINISHPAGE_TEXT "$(PromptBoxFinishText)"

VIAddVersionKey "CompanyName" "PromptBox"
VIAddVersionKey "Comments" "PromptBox — 프롬프트 저장·변수 채우기·빠른 복사 데스크톱 앱"

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "${UNINSTKEY}" "Comments" "$(PromptBoxDescription)"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "PromptBox"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Tauri removes the current-user Run value on uninstall. The autostart plugin
  ; can also register at machine scope when PromptBox runs elevated.
  ${If} $UpdateMode <> 1
    Push $R0
    ReadRegStr $R0 HKLM "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
    ${If} $R0 == "$INSTDIR\${MAINBINARYNAME}.exe --start-in-tray"
      DeleteRegValue HKLM "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
    ${EndIf}
    Pop $R0
  ${EndIf}
!macroend
