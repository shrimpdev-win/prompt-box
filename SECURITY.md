# Security policy

## Report a vulnerability

Email **shrimpdev001@gmail.com** privately. Include the PromptBox version, Windows version, affected feature, steps to reproduce using sample data, and the impact you observed. Replace personal prompts, clipboard contents, paths and credentials with placeholders before sharing logs or screenshots. Please coordinate public disclosure with the maintainer.

## Data and permissions in v0.3.0

- **Local storage.** The desktop app stores the library, revisions and automatic backup as JSON in its app data directory. PromptBox sends no external telemetry. Exporting a library creates a copy at the path you select. Treat backups and exports as sensitive whenever they contain private prompts.
- **Remembered inputs.** A field with `rememberLastInput: false` can be filled and copied for the current task. The UI excludes its value from remembered-input storage and removes previously remembered values for that field when applying the policy. Prompt text and configured defaults are part of the library, so leave secrets out of both. [Input persistence](src/app/store/persistence.ts)
- **Clipboard.** Copying or pasting makes the rendered text available on the system clipboard. A template containing `{{@clipboard}}` or `{{@클립보드}}` can include current clipboard text when used. The preview displays a placeholder for that content. [Template implementation](src/lib/template.ts)
- **WebView permissions.** The three local windows have Tauri capabilities for core events and window controls, text clipboard access, and open/save dialogs. File operations run through Rust commands. The production content security policy restricts WebView connections to the IPC endpoints. [Capability list](src-tauri/capabilities/default.json) · [Content security policy](src-tauri/tauri.conf.json)
