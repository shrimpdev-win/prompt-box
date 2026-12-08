# PromptBox architecture

## Windows and data flow

PromptBox is a Tauri 2 desktop app with a React and TypeScript frontend. All three WebViews load the same entry point. The window label selects the React component to load. [Frontend entry point](../src/main.tsx) · [Window configuration](../src-tauri/tauri.conf.json)

| Window | Role | Native integration |
| --- | --- | --- |
| Library (`main`) | Browse, fill, edit and organize prompts. Import or export a library. | Main window, tray and file dialogs |
| Quick (`quick`) | Search and fill a prompt while working in another app. | Global shortcut and paste to the previously focused app |
| Dock (`dock`) | Keep a compact list beside the current workspace. | Screen-edge positioning, pinning and text drag-and-drop |

Each WebView owns its UI state. Actions call the TypeScript API, which invokes Rust commands on desktop. After a library mutation succeeds, the backend emits `promptbox://library-changed` with the originating window label so other windows can reload. In browser development the same API uses a local mock backend. [API adapter](../src/lib/api.ts) · [Native commands](../src-tauri/src/commands.rs) · [Browser backend](../src/lib/mockBackend.ts)

## Persistence and recovery

Rust holds one `LibraryStore` behind a mutex. A mutation builds the candidate library, validates and saves it, then publishes the new in-memory state. Writes use a temporary file beside `library.json`, sync the contents and rename it into place. Normal saves rotate the previous valid library into `library.json.bak`. A full import replacement stages a backup and journals the transition so reopening can resolve an interrupted replacement. [Library store](../src-tauri/src/store.rs)

On startup the store tries the primary, then the backup. If both are missing or corrupt, it can initialize from the bundled catalog. It preserves corrupt files for inspection. A persistent I/O failure can leave the store in read-only mode. Users can also restore the latest automatic backup explicitly.

`revisions.json` holds up to ten snapshots per prompt. When the serialized history exceeds **5 MiB**, eviction first drops eligible orphaned histories, then older snapshots, favoring retention of the prompt being edited. The new snapshot is protected during eviction. [Revision storage](../src-tauri/src/revisions.rs)

The library’s `inputGeneration` identifies which library owns remembered inputs. A replacement or backup restore starts a new generation, even when prompt IDs are reused. Each WebView switches its remembered-input scope and checks pending operations against the current generation. Rust also checks the expected generation on delayed delete undo. The mutex serializes writes, while the generation check prevents stale UI work from applying to a replacement. [Store actions](../src/app/store/actions.ts) · [Input persistence](../src/app/store/persistence.ts)

## Frontend state and search

The TypeScript store publishes immutable snapshots through subscriptions. Selectors derive the visible prompt list, and the store repairs selection when filters change or a prompt disappears. The UI reads snapshots through React hooks and delegates mutations to actions. [Store core](../src/app/store/core.ts) · [Selectors](../src/app/store/selectors.ts) · [React hooks](../src/app/store/hooks.ts)

Search v2 applies structured filters before ranking text matches. For example, `fav:true -tag:draft` finds favorites without the draft tag. Free text supports Korean initial consonants and bounded fuzzy matching. Index entries are cached per prompt object. Lists with more than 100 rows render the visible range with overscan and keep the active row mounted for keyboard focus. Library, bulk grid, Quick and Dock share the virtualization hook. [Search](../src/lib/search.ts) · [Virtual rows](../src/ui/useVirtualRows.ts)

## Template syntax

A template uses `{{name}}` for a user field. Repeated names share an input. A backslash before the opening braces renders literal braces. Known names beginning with `@` resolve at use time, and unknown system names remain literal. [Template implementation](../src/lib/template.ts) · [Catalog and field examples](PROMPT_CATALOG.md)

## WebView permissions

The capability file names the three windows and grants core operations, window controls, events, text clipboard access and open/save dialogs. Production WebView connections are restricted to Tauri IPC. The Rust backend handles storage and native integration. [Capabilities](../src-tauri/capabilities/default.json) · [Security policy](../SECURITY.md)

## Test coverage

| Layer | What it exercises | Command |
| --- | --- | --- |
| Unit and component | Template parsing, search, state transitions and React interaction in Vitest | `npm test` |
| Rust store and commands | Persistence, backup recovery, revision limits and native command contracts | `npm run test:rust` |
| Browser workflows | Playwright drives the built frontend with the browser backend | `npm run test:e2e` |
| Windows integration | Real WebViews, dialogs, global shortcuts and paste on an interactive desktop | `npm run test:native` |

The aggregate check runs catalog, release metadata and locale checks, then Vitest, Rust and browser tests. Desktop integration runs separately on a signed-in Windows session. [Check sequence](../scripts/check.mjs) · [Release guide](RELEASE.md)
