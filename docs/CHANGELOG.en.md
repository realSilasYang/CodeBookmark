# 📋 Changelog

[简体中文](https://github.com/realSilasYang/CodeBookmark/blob/main/CHANGELOG.md) · [English](https://github.com/realSilasYang/CodeBookmark/blob/main/docs/CHANGELOG.en.md)

## 🎉 Version 3.2.10 - 2026-12-05

### 🚀 Improvements

- **Marker scanning and loading performance:** Optimized automatic code marker pre-screening and syntax-aware scanning, parallelized bookmark index loading while skipping redundant full-file hashing when file metadata is unchanged, and trimmed unused workspace file-watcher traffic and transient allocations during active editing.
- **Portable package efficiency:** Switched portable bookmark package validation to linear traversal without repeated deep cloning on nested trees, and skipped candidate-file hashing when importing packages that have no source digest.
- **Development dependency security:** Updated transitive `cross-spawn` and `minimatch` dependencies in the build and packaging toolchain to patched versions, passing dependency security audits with zero known vulnerabilities.

---

### 🐛 Fixed

- **File container state and custom style consistency:** Fixed pinned or custom-styled file nodes losing their container identity, resolving nested indent and level color glitches, lost cross-file pinned container associations on reload, downgraded pinned states after undo, and cleared custom styles reverting to older metadata.
- **Invalid bookmark labels, editing races, and recent icons:** Fixed invalid bookmarks displaying `[object Object]` during in-file search, update-position rename, batch rename, and inline decorations; prevented same-line edits from dropping pinned or automatic-marker attributes, excluded protected nested markers from deletion counts, and fixed re-adding removed recent custom icons.
- **Windows path consistency and persistence robustness:** Unified Windows drive-letter casing and workspace-scope normalization to prevent spurious external reloads during atomic saves and watcher updates; hardened bookmark metadata validation, fixed double-escaped backslashes in Markdown exports with pre-export queue flushing, and safely skipped restricted folders, test caches, and pre-canceled AI requests.

## 🎉 Version 3.2.9 - 2026-11-21

### ✨ Added

- **Active bookmark indicator:** Marks the bookmark corresponding to the current cursor position in the active editor within the bookmark tree (decorating item descriptions with a `🏲` pennant symbol), updating in real time across editor switches, selection changes, visible scroll ranges, and fold state without manual lookup or disrupting selection and scrolling.
- **Persistent sort preferences and position-ascending default:** Bookmarks now display in code position (top to bottom) ascending order by default on initial open; sorting preferences are remembered separately per workspace and standalone script, and dragging nodes automatically reverts to Custom Order while keeping preference state synchronized.

---

### 🚀 Improvements

- **Tree action icons:** Redesigned sidebar bookmark tree action buttons (delete bookmark, set as/remove container, edit bookmark submenu) with high-definition native icons adapted for light and dark themes.
- **Sort mode picker:** Streamlined sort selection prompts and reorganized option order to prioritize position- and time-based sorting.

## 🎉 Version 3.2.8 - 2026-11-19

### 🐛 Fixed

- **CSS section bookmarks** stay valid when code is inserted earlier in files such as `userChrome.css`. When a file is reopened, CodeBookmark can locate a unique full-line heading using its surrounding separator lines or blank lines. An invalid bookmark can recover through this check when the original text is reinserted.

## 🎉 Version 3.2.7 - 2026-11-19

### 🚀 Improvements

- **Bookmark position tracking** follows the editor's actual edit ranges and checks the bookmarked text and its context when opening a file or navigating to a bookmark.
- **Script path recovery** uses file identity, content hashes, and source anchors after file renames, directory moves, or workspace path changes. When inferring a workspace move, CodeBookmark verifies each target script before migrating the layout and order together.
- **Development dependency security** updates linting and publishing dependencies flagged by the dependency audit.

---

### 🐛 Fixed

- **Nested bookmarks after block deletion** retain their original text, selection, and hierarchy. Navigation is disabled for invalid bookmarks. Undoing the deletion or reinserting the code can restore bookmarks whose positions can be verified.

## 🎉 Version 3.2.6 - 2026-10-06

### ✨ Added

- **AI icon categories:** Expanded the available categories from 100 to 106 with synchronization, download, upload, browser, bookmark, and navigation icons, including common technology-name aliases.

---

### 🚀 Improvements

- **Icon selection across all AI features:** Generation, append generation, single-file optimization, folder batch optimization, and selected-bookmark optimization now combine labels, verified source anchors, nearby code, and structural comments to improve short-label and multilingual cases while reducing interference from adjacent modules.
- **AI icon improvements:** Icons can be added without changing labels, and manually assigned icons remain protected; prompts and READMEs are updated in all 13 supported languages.
- **Appending to existing bookmark structure:** Append analysis considers existing bookmark hierarchy and attaches new children to their original parents, preserving parent relationships across large-source segments without duplicating parents or promoting children to the top level.

---

### 🐛 Fixed

- **Selection after navigation:** Clicking a bookmark keeps the item selected after navigating to code while preserving the bookmark tree's scroll position.

## 🎉 Version 3.2.5 - 2026-10-05

### ⚠️ Important Notes

- **AI timeout setting:** Removed `codebookmark.AI.timeoutS`; existing values are no longer used. The extension no longer imposes connection idle or total request timeouts, and tasks remain cancellable while waiting. AI service timeout policies are unaffected.

---

### ✨ Added

- **Greasy Fork icon:** Added a brand icon with Chinese and English search keywords, available for AI selection when a bookmark explicitly refers to Greasy Fork or its Chinese platform name.

---

### 🚀 Improvements

- **AI bookmarks for large scripts:** Large source files are analyzed in segments with adjacent context and original file line numbers; results are sorted and deduplicated by line to improve structural coverage across long scripts.
- **Structural comment priority:** Comments that clearly describe modules, sections, phases, or responsibility boundaries are prioritized as bookmark candidates, with instructions to scan the entire source and avoid stopping after the first few functions; prompts are updated in all 13 supported languages.
- **GitHub icon resource:** Replaced the GitHub brand artwork while preserving the icon identifier used by existing bookmarks.
- **Publishing dependency security:** Updated affected development dependencies and pinned the publishing tool to a secure version so CI dependency audits and release validation continue to pass.

---

### 🐛 Fixed

- **Hover action buttons:** Fixed buttons staying visible after bookmark navigation and appearing only while the mouse button was held down; normal hover behavior and multi-selection actions are preserved.
- **Bookmark navigation position:** Clicking a bookmark preserves the navigation tree's scroll position instead of moving the item to the middle of the view, while still navigating to the target code.

## 🎉 Version 3.2.4 - 2026-09-06

### 🚀 Improvements

- **Dependency security updates:** Updated indirect dependencies in the build and release toolchain to remove low-severity audit findings and keep installation and publishing workflows secure.
- **Synchronized multilingual documentation:** Simplified the main README title and aligned the donation copy and image layout across all 13 language versions for a more consistent public presentation.

---

### 🐛 Fixed

- **Stable external configuration reloads:** Fixed Windows atomic file replacement windows that could briefly produce an empty configuration index and overwrite existing bookmarks; external edits now reliably settle on the latest bookmark state.

## 🎉 Version 3.2.3 - 2026-08-08

### 🚀 Improvements

- **Explicit menu targets across languages:** Entries without a parent that already names bookmarks now use explicit labels such as “Generate Bookmarks” and “Delete Bookmark”. “AI Settings” is now “CodeBookmark AI Parameters”, with the same target-aware wording across all 13 manifest languages so standalone menu items remain unambiguous.
- **Development dependency security:** Transitive `brace-expansion`, `fast-uri`, `js-yaml`, and `undici` dependencies in the build and release toolchain have been updated to patched versions; the current dependency audit reports no known vulnerabilities.

---

### 🐛 Fixed

- **Automatic startup activation:** The extension now activates after VS Code finishes starting instead of waiting for the bookmark view or a command to be opened first, ensuring bookmark state and background capabilities initialize at startup.
- **Startup state consistency:** When startup loading, configuration-file watchers, and undo or redo overlap, disk reloads now wait for bookmark and workspace metadata persistence to settle and cancel stale loads, preventing newly added or restored bookmarks from being replaced by an older empty snapshot.

## 🎉 Version 3.2.2 - 2026-08-01

### 🚀 Improvements

- **Interface overview screenshot:** The README overview image now uses the latest dark-theme screenshot as the single interface preview, showing the bookmark tree, hover actions, and script positioning in one place.
- **Dropdown symbol polish:** Native dropdown menu symbols continue to be refined, with adjusted glyphs for bookmark toggling, add, and delete actions so menu entries stay visually balanced.
- **Remote-only release path:** VSIX packaging, Marketplace publication, and GitHub Release creation now run only in GitHub Actions runner temp. Local release preparation verifies and cleans generated files, while the Release carries a single VSIX.

---

### 🐛 Fixed

- **Welcome page and non-text tab navigation:** In a folder window where the only open editor is the VS Code Welcome page, bookmark navigation replaces it with the target script. Background tab inputs are now read defensively so Welcome, Settings, and other non-text tabs do not trigger uri access errors.

## 🎉 Version 3.2.1 - 2026-07-30

### 🚀 Improvements

- **Native menu symbol system:** Dropdown menus that VS Code renders as plain text now receive consistent, semantic Unicode symbols across 41 commands and 11 submenus. Add and remove, sorting, import and export, configuration management, settings, and help use glyphs with closer visual proportions, separated from their labels by a full-width space. Title bars, inline tree actions, and other surfaces that support Codicons continue to use native icons.
- **Menu organization and localized documentation:** The More menu now lists Sort Mode, Import/Export Bookmarks, and Bookmark Configuration Manager in order, followed after a separator by CodeBookmark Settings and the User Guide. The donation section wording is also aligned across all 13 README languages.

---

### 🐛 Fixed

- **Missing dropdown-menu icons:** Titles rendered through VS Code surfaces that strip icon syntax no longer contain ineffective `$(...)` placeholders. Symbols are applied centrally while building the extension manifest, preventing dropdowns from losing their icons or exposing placeholder text.
- **Real-host regression timing:** The cross-file bookmark movement test now waits for file-watcher refreshes and persisted workspace layout updates to converge before asserting the final tree, avoiding intermediate-state failures on slower hosts while still checking source-file nodes and bookmark ownership.

## 🎉 Version 3.2.0 - 2026-07-26

### ⚠️ Important Notes

- **Bookmark exchange format upgrade:** Manual migration and resharing now use the new `.codebookmark` portable bookmark configuration exclusively. Legacy JSON configurations, configuration directories, and internal source-configuration files are no longer accepted as import formats. This change only consolidates the manual exchange surface; it does not delete or reset bookmarks already stored on the current machine.

---

### ✨ Added

- **Cross-device portable bookmark configurations:** Export one script or an entire workspace as a single package without machine-specific absolute paths, then repeatedly import, edit, and share it across Windows, macOS, and Linux while retaining labels, icons, hierarchy, code anchors, file-node appearance, and cross-file layout.
- **Intelligent target matching and safe merging:** Import resolves a unique target through workspace-relative paths, source digests, line-ending-independent digests, and bookmark anchors, while reporting ambiguous results as conflicts. Existing targets offer append or overwrite modes. Exchange records preserve identity, make repeated imports idempotent, support three-way merging, and roll back multi-file writes in reverse order after failure.
- **Exchange-record management:** The bookmark configuration manager now lists portable exchange records with their exchange series, bound scope, latest revision, script and bookmark identity mappings, and merge bases, and can remove them after explaining the effect.

---

### 🚀 Improvements

- **Import and export menus:** The menu is now organized under “Import/Export Bookmarks”, with “Export Current Script…” and “Export Current Folder…” presented side by side in folders and workspaces. Every package entry uses the “Portable Bookmark Configuration” name, and parents with no available children are hidden according to the active script and folder bookmark state.
- **Workspace automatic-marker performance:** Candidate discovery, open-document reuse, source reads, prefiltering, and exact scans now run as measured stages and cache unchanged results. Large-workspace startup is faster without reducing language eligibility, comment lexing, or exact-scan accuracy. Performance logs distinguish real wall-clock time from concurrent cumulative I/O time.
- **Shared infrastructure:** File access, atomic writes, error text, hashing, document lookup, replaceable resources, timers, and test scheduling now use shared implementations instead of parallel copies. Save, refresh, file-change, relocation, undo and redo, and AI workflow behavior remain within their established boundaries.
- **Verification and packaging boundaries:** Zero-warning development verification is separated from finalized release-material guards, so an unreleased development version does not require a fabricated changelog while a real release still validates its version, notes, and supply chain. VSIX output requires an explicit path outside the repository, and CI and Release jobs use temporary directories so local artifacts cannot remain at the repository root.

---

### 🐛 Fixed

- **Package integrity and cross-platform paths:** Archive entries, counts, and expanded sizes are bounded, while SHA-256 digests, recursive bookmark identities, and relative paths are verified. Path traversal, unknown entries, damaged files, future formats, and partially valid packages are rejected. Path casing, Unicode composition, and CRLF/LF differences no longer prevent reliable matching.
- **Storage-root transfer:** Moving the bookmark storage root now migrates, merges, and cleans portable exchange records as managed data. Source data is removed only after every target write succeeds; failures continue using the original storage root.

## 🎉 Version 3.1.1 - 2026-07-25

### ✨ Added

- **Complete documentation in 13 languages:** The user and developer guides are now fully available in Simplified Chinese, Hong Kong Traditional Chinese, Taiwan Traditional Chinese, English, Japanese, Vietnamese, Korean, Spanish, French, Portuguese, Russian, German, and Italian. The in-extension Help command opens the guide matching the current interface language, with English as the fallback for unsupported non-Chinese locales.
- **Donation section:** The README now includes a concise, optional donation section for readers whose bookmark navigation and AI assistance have saved them time, with WeChat Pay and Alipay QR codes for buying the author a milk tea.

---

### 🚀 Improved

- **Marketplace copy:** Store descriptions for all 13 languages now express the same core value in natural native wording, highlighting the in-house anchoring engine, local storage, AI assistance, rich icons, and customization. Multilingual discovery terms remain in keywords instead of being inserted into the visible description.
- **Real Extension Host coverage:** Integration tests now validate every contributed command and setting, then exercise bookmark toggling, forced deletion, undo, and redo to catch manifest or command-registration drift.
- **Development dependency security:** The transitive development dependency `brace-expansion` has been updated to `5.0.8`; the current dependency audit reports no known vulnerabilities.

## 🎉 Version 3.1.0 - 2026-07-24

### ✨ Added

- **Cross-file bookmark layouts:** File nodes and ordinary bookmarks can now be reordered, nested across files, and used as bookmark containers within a workspace. File nodes also support renaming, custom icons, restoring the default icon, and deletion. Cross-file relationships, hidden state, containers, and expansion state are stored only in the workspace `_workspace_layout.json`; each script's bookmark content remains in its own independent configuration file.
- **Multilingual interface:** The extension now fully supports Simplified Chinese, Hong Kong Traditional Chinese, Taiwan Traditional Chinese, English, Japanese, Vietnamese, Korean, Spanish, French, Portuguese, Russian, German, and Italian, following the VS Code display language. `zh-Hans` and `zh-Hant` provide Simplified and Traditional Chinese fallbacks, while other unsupported non-Chinese locales fall back to English.
- **Multilingual Marketplace discovery:** The Marketplace description now uses Chinese-first multilingual content, and 30 curated keywords cover the core “code bookmark” search terms across every supported language while installed extensions retain complete native manifests.

---

### 🚀 Improved

- **Cross-file navigation:** Newly generated AI bookmarks are expanded by default, and bookmarks nested beneath another file node display their source context. Navigation switches to an already open target file when possible; otherwise it opens a non-preview tab instead of replacing the current tab.
- **Configuration management:** The management view now describes script configurations, workspace layouts, legacy order records, storage-transfer journals, conflict copies, and temporary artifacts. Script, workspace, and record fields expose their complete details on hover, and recognized files can be removed through a controlled allowlist.
- **Localization architecture:** Runtime text and extension manifests now use stable-key catalogs. Command IDs, menu conditions, Webview messages, setting keys, and persistence fields remain independent of translations, while validation covers catalog completeness, placeholders, technical tokens, language identity, and user-visible literals for all 13 languages.
- **Extension Host test isolation:** Integration tests reuse the locally installed VS Code executable while giving every locale an isolated user-data directory and empty extension directory, disabling unrelated Git behavior, and retrying cleanup after all hosts exit so user extensions, automatic updates, and Windows permission artifacts cannot distort the result.
- **Developer documentation and comments:** The developer guide now reflects the current dependency direction, and maintained script comments have been rewritten as natural Chinese explanations of their actual responsibilities, boundaries, and maintenance constraints.

---

### 🐛 Fixed

- **Workspace-layout classification:** Fixed current `_workspace_layout.json` files being misclassified as historical metadata, the configuration manager remaining indefinitely in its loading state, and confusion between current layouts and legacy order records.
- **Deletion and persistence semantics:** Deleting a file node never deletes a source file. After confirmation, ordinary bookmarks in the visible subtree are removed from their owning per-script configurations rather than merely disappearing from the layout. Cross-file dragging, undo, redo, import, and workspace relocation preserve node ownership and per-script storage boundaries.
- **Scope-folder cleanup:** When bookmark configurations and workspace records are gone, an empty scope folder is removed automatically once undo or redo history no longer protects it, preventing meaningless empty directories under `scopes`.
- **Batch-rename artifacts:** Confirmed batch renames are applied directly instead of retaining unnecessary label drafts indefinitely, and existing temporary artifacts can be recognized and cleaned from the configuration manager.

## 🎉 Version 3.0.2 - 2026-07-23

### 🚀 Improvements

- **Project script documentation:** Added detailed Chinese documentation to 279 first-party TypeScript, JavaScript, MJS, and YAML scripts, plus an automated guard that prevents future scripts from omitting their module responsibility, implementation notes, core boundaries, or maintenance constraints.

---

### 🐛 Fixed

- **Automatic marker false positives:** `TODO`, `FIXME`, and `BUG` now create bookmarks only when they appear as explicit comment directives in languages for which VS Code registers both syntax highlighting and formal comment rules. SVG icon descriptions, asset metadata, incidental prose, Plain Text, and files without syntax highlighting no longer create automatic bookmarks.

## 🎉 Version 3.0.1 - 2026-07-23

### 🚀 Improvements

- **Localization regression protection:** Real Chinese and English VS Code Extension Host tests now assert the loaded view title, command title, and setting description, while complete-catalog consistency checks prevent localization fallback errors from returning.
- **Release asset guidance:** GitHub Release notes now automatically list the VSIX, software bill of materials, and SHA-256 checksum file with a concise explanation of each asset.

---

### 🐛 Fixed

- **Chinese interface fallback:** Fixed an issue that could display extension views, commands, and settings entirely in English in a Chinese VS Code environment. The default localization catalog is now complete Chinese, while non-Chinese locale catalogs are complete English.

## 🎉 Version 3.0.0 - 2026-07-23

### ⚠️ Important Notes

- **Persisted-format upgrade:** Script configurations, workspace order, relocation recovery, storage transfer, undo sessions, and recent-icon records now carry explicit format identities and schema versions. Existing data with no version header is migrated once with the necessary type-specific backup; partial headers, foreign identities, and future versions are rejected safely instead of being guessed.

---

### ✨ Added

- **Workspace capability declaration:** Local, remote, and multi-root workspaces are explicitly supported, while virtual workspaces are not. Local bookmarks remain available in untrusted workspaces, but AI features and related sensitive settings are disabled.
- **Standard tests and coverage gates:** Added the Node.js standard test runner with separate unit and contract suites, plus line, branch, and function coverage thresholds for persistence, workspace capabilities, and core models.
- **Verifiable release artifacts:** Formal releases now include a CycloneDX SBOM, SHA-256 checksums, build-provenance attestation, and SBOM attestation so GitHub Release assets can be independently verified.

---

### 🚀 Improvements

- **Real Extension Host coverage:** Chinese and English VS Code Extension Host tests now cover activation, commands and settings, bookmark creation, undo and redo, persistence reload, VS Code file moves, and identity tracking after external file moves.
- **Decoupled core modules:** AI workflows, code markers, configuration management and import, script codecs, relocation candidate indexing, the icon catalog, and recent-icon state were extracted from oversized modules while preserving their existing behavioral boundaries.
- **Architecture regression protection:** Added guards for production-module reachability, runtime dependency cycles, and core-file size so responsibilities cannot silently collapse back into monoliths.
- **Hardened release supply chain:** The VSIX publisher and third-party GitHub Actions are pinned exactly, release tags must be annotated tags on `main` history, and checkout credential persistence is disabled.

## 🎉 Version 2.0.1 - 2026-07-23

### 🚀 Improvements

- **Repository structure:** Build configuration, bilingual documentation, third-party licenses, maintenance scripts, and integration tests are grouped by responsibility, leaving only essential entry files at the repository root.
- **Build and package boundaries:** Manifest generation, runtime bundling, integration tests, and the Release workflow now use the organized paths. Localization catalogs are generated during compilation and remain fully included in the VSIX.
- **Documentation entry points:** Installation instructions now link directly to Marketplace, GitHub Releases, Node.js, VS Code, and the source repository. Chinese and English documentation, changelog, and release-guide links are aligned with the new layout.
- **Structure regression protection:** A dedicated repository-structure contract and shared VS Code file-nesting rules prevent obsolete paths, machine-specific settings, and miscellaneous root files from returning.

---

### 🐛 Fixed

- **Configuration path resolution:** Fixed TypeScript source inputs and module-graph verification resolving relative paths from the wrong base after the configuration move, keeping local, CI, and release builds on the same input set.

## 🎉 Version 2.0.0 - 2026-07-23

### ⚠️ Important Notes

- **AI setting-key upgrade:** Version 2.0.0 no longer reads the old `codebookmark.AI.endpoint` and `codebookmark.AI.apiKey` keys. Re-enter the values under `codebookmark.AI.address` and `codebookmark.AI.APIKey` after upgrading. The API key remains stored as plain text at the selected VS Code configuration scope.

---

### ✨ Added

- **Complete Chinese and English localization:** Commands, menus, settings, notifications, logs, webviews, the extension manifest, and maintenance documentation now have Chinese and English versions. Chinese VS Code environments use Chinese; every other language environment uses English.
- **Multi-protocol AI address engine:** AI addresses may be resource endpoints, API base URLs, or complete request URLs, with automatic recognition for OpenAI Responses, Chat Completions, Azure OpenAI, Anthropic Messages, native or compatible Gemini APIs, and Ollama.
- **Semantic AI icon system:** 99 high-signal concepts are curated from 1,499 icon assets, each with explicit evidence, conflict, and priority rules. A specialized icon is used only when the bookmark meaning clearly supports it.
- **Recent-icon synchronization:** Recently used icons now participate in VS Code Settings Sync, preserving icon-selection habits across devices signed in to the same account.

---

### 🚀 Improvements

- **Context-aware AI menus:** Generation and optimization actions now reflect whether a folder is open, whether a current script exists, and whether the script or folder already contains bookmarks. A submenu is removed automatically when only one action remains.
- **AI configuration experience:** Incomplete AI configuration opens the relevant settings automatically. A successful connection test writes the working complete address back to the same configuration scope, while failure or cancellation keeps the original value.
- **Reliable AI requests:** Explicit protocol choices are preserved, compatible same-origin routes may be retried, remote HTTP transmission requires confirmation, requests have an absolute timeout and classified response failures, and stale results are rejected after workspace or source changes.
- **Operation summaries:** Completion messages for generation, optimization, deletion, and import now report total and per-level bookmark counts, with batch results also identifying successful, skipped, and failed scopes.
- **Runtime and package:** 113 runtime modules are bundled into one JavaScript entry point while all 1,499 icons and four localization catalogs remain available in the VSIX.
- **Release and maintenance documentation:** Changelogs, release guides, contribution, security, support, and pull-request documentation now use structured Chinese and English editions. GitHub Releases are generated from the matching Chinese changelog entry.

---

### 🐛 Fixed

- **AI address completion:** Fixed Azure `/openai/v1/` bases receiving an incorrect fixed route, Gemini OpenAI-compatible addresses receiving a duplicate `/chat`, and partially complete request paths being normalized incorrectly.
- **Irrelevant AI icons:** Fixed broad keywords forcing unrelated icons. Equal-priority ambiguity or insufficient semantic evidence now consistently falls back to the default icon.
- **Deactivation persistence:** Fixed unchanged undo state being written again during deactivation and prevented a secondary failure when VS Code had already closed the output channel.
- **Localization behavior boundaries:** Command IDs, setting keys, persisted fields, webview messages, and AI protocols remain language-neutral so translated text cannot alter behavior or data compatibility.

## 🎉 Version 1.1.1 - 2026-07-23

### 🚀 Improvements

- **Extension search terms:** Expanded English and Chinese Marketplace keywords so users can find the extension through terms such as bookmark, 书签, 代码书签, 标签, and 代码标签.
- **Marketplace summary:** Reworked the extension summary to state the CodeBookmark and bookmark-label use cases more clearly.

## 🎉 Version 1.1.0 - 2026-07-22

### ✨ Added

- **Bookmark configuration manager:** Added one interface for inspecting script configurations, workspace order records, and storage transfer journals.
- **Configuration statistics:** Shows total and per-level bookmark counts, automatic or abnormal counts, transfer source and target, times, and file totals.
- **Safe configuration cleanup:** Supports removal of configurations and historical metadata while preventing path traversal, stale-revision deletion, and same-name record collisions.

---

### 🚀 Improvements

- **Configuration record identity:** The manager now identifies records by storage-relative path, so workspace order records with identical file names no longer overwrite one another in the interface.
- **Deletion confirmation:** Replaced the confirmation with an in-page dialog supporting VS Code light, dark, and high-contrast themes, impact details, focus management, and explicit confirmation.
- **Storage-folder transfer:** After a successful transfer, CodeBookmark data is removed from the source folder while the result journal remains visible in the manager.

---

### 🐛 Fixed

- **Historical record management:** Fixed workspace order records and storage transfer journals being unavailable for inspection or cleanup.
- **Bookmark totals:** Fixed historical metadata being incorrectly included in total bookmark counts in the manager.

## 🎉 Version 1.0.1 - 2026-07-22

### 🚀 Improvements

- **Project documentation:** Added an interface overview screenshot to README and expanded installation, project, issue-template, and maintenance documentation.
- **Development toolchain:** Upgraded development dependencies and the TypeScript type baseline for stricter static checking.
- **Automated publication:** Marketplace publication now uses short-lived GitHub OIDC and Microsoft Entra ID credentials, with Marketplace and GitHub Release sharing the exact same hash-verified VSIX.

---

### 🐛 Fixed

- **Manifest generation:** Fixed regeneration potentially dropping `dependencies` and `devDependencies` from the extension manifest.
- **Import errors:** Configuration import now preserves the underlying file-system error when reading fails.

## 🎉 Version 1.0.0 - 2026-07-21

### ✨ Added

- **Hierarchical bookmark tree:** Hierarchical code bookmarks with dragging, nesting, and sorting.
- **Global script identity:** Workspaces and standalone scripts share one global script identity and persistence structure.
- **Automatic move following:** Bookmark bindings recover after file, folder, and workspace-root moves.
- **Automatic comment bookmarks:** TODO, FIXME, and BUG comments become automatic bookmarks using discovered language configurations.
- **Multiple export formats:** Markdown, HTML, CSV, Plain Text, configuration-source export, and per-source-file batch export.
- **Complete bookmark workflow:** Single-file or workspace import, undo/redo, icon selection, and inline labels.
- **AI assistance:** Configure an address, model, and API key for AI generation, label improvement, and semantic icon selection.
- **Reliable persistence:** Atomic saves, external configuration merge, storage-root transfer, and recovery journals.
- **Quality assurance:** TypeScript, ESLint, focused contract tests, and VS Code Extension Host integration tests.
- **Open-source release infrastructure:** GitHub issue and pull-request templates, dependency updates, CI package checks, and tag-driven VSIX releases.
