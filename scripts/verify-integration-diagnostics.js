/**
 * 锁定真实 Extension Host 日志的已知外部诊断分类，项目错误不能被宽泛过滤。
 * 脚本围绕“锁定真实 Extension Host 日志的已知外部诊断分类”构造最小输入，同时覆盖正常路径和明确拒绝的边界。
 */
const assert = require('node:assert/strict')

const {
  assertNoUnexpectedExtensionHostDiagnostics,
  createLanguagePacksConfiguration,
  findProjectDiagnosticsInLog,
  stripKnownExternalDiagnostics,
} = require('./integration/run-integration-tests')

const knownDiagnostics = [
  "Warning: 'cached-data' is not in the list of known options, but still passed to Electron/Chromium.",
  '[main 2026-07-23T00:00:00.000Z] Error: Error mutex already exists\n    at Ls.installMutex (main.js:1:1\n)',
  "[vscode.mermaid-markdown-features]: Extension 'vscode.mermaid-markdown-features' CANNOT use 'legacyToolReferenceFullNames' without the 'chatParticipantPrivate' API proposal enabled",
  'SettingsEditor2: Settings not included in settingsLayout.ts: example.setting',
  '(node:123) [DEP0169] DeprecationWarning: `url.parse()` behavior is not standardized\n(Use `Code --trace-deprecation ...` to show where the warning was created)',
  '[main 2026-08-08T00:00:00.000Z] [AgentHost:stderr] (node:456) [DEP0169] DeprecationWarning: `url.parse()` behavior is not standardized\n(Use `Code --trace-deprecation ...` to show where the warning was created)',
  'Unknown channel: agentHostClientProxy',
  'Unknown channel: agentHostClientByokLm',
  "Via 'product.json#extensionEnabledApiProposals' extension 'ms-vscode.remote-repositories' wants API proposal 'timeline' but that proposal DOES NOT EXIST. Likely, the proposal has been finalized (check 'vscode.d.ts') or was abandoned.",
  "[AgentHostCustomizationMarketplace] Unable to load session-bound SDK installation receipts { name: 'Error' }",
  '[main 2026-12-03T15:24:53.944Z] AgentHostStarter: cannot create window connection: Agent Host process manager is shutting down.',
  "Creation of workbench contribution 'workbench.contrib.chat.clientToolSets' took 127ms.",
  "[CloudSandboxApi] No 'github' session with scopes [read:user, user:email, repo, workflow]",
  '[34240:0723/134735.530:ERROR:gpu\\ipc\\client\\command_buffer_proxy_impl.cc:488] GPU state invalid after WaitForGetOffsetInRange.',
  'Failed to create default profile extensions manifest in extensions installation folder. file:///c%3A/Temp/codebookmark/extensions 如果未设置覆盖标记，则无法创建文件“vscode-userdata:/c:/Temp/codebookmark/extensions/extensions.json”，因为它已存在',
  "Failed to create default profile extensions manifest in extensions installation folder. file:///c%3A/Temp/codebookmark/extensions Unable to create file 'vscode-userdata:/c:/Temp/codebookmark/extensions/extensions.json' that already exists when overwrite flag is not set",
  "[node.js fs] readdir with filetypes failed with error:  Error: EPERM: operation not permitted, scandir 'd:\\workspace\\.vscode-test\\debug-host\\User\\globalStorage\\vscode.git\\askpass\\7078'\n\tat async Object.readdir (node:internal/original-fs/promises:1668:18)\n\tat async Object.readDirectory (file:///d:/VSCode/resources/app/out/vs/workbench/api/node/extensionHostProcess.js:168:19341)\n\tat async Object.readDirectory (d:\\VSCode\\resources\\app\\extensions\\TypeScriptTeam.jsts-chat-features\\dist\\extension.js:19:25682)",
].join('\n')

const stripped = stripKnownExternalDiagnostics(knownDiagnostics)
assert.equal(stripped.count, 17)
assert.equal(stripped.remaining.trim(), '')
assert.equal(assertNoUnexpectedExtensionHostDiagnostics(knownDiagnostics, ''), 17)
assert.throws(
  () => assertNoUnexpectedExtensionHostDiagnostics('Error: CodeBookmark activation failed', ''),
  /Unexpected Extension Host diagnostics/,
)
assert.throws(
  () => assertNoUnexpectedExtensionHostDiagnostics('', 'unclassified stderr output'),
  /Unexpected Extension Host diagnostics/,
)
assert.throws(
  () => assertNoUnexpectedExtensionHostDiagnostics(
    'Failed to create default profile extensions manifest in extensions installation folder. CodeBookmark activation failed',
    '',
  ),
  /Unexpected Extension Host diagnostics/,
)

const path = require('node:path')
const root = path.resolve('workspace', 'CodeBookmark')
assert.deepEqual(findProjectDiagnosticsInLog(
  '2026-07-23 13:00:00.000 [error] Error: Channel closed\n'
    + `  at Logger.error (${path.join(root, 'out', 'extension.js')}:10:2)\n`
    + '2026-07-23 13:00:01.000 [info] Extension host stopped',
  root,
  'exthost.log',
).length, 1)

const languagePackRoot = path.resolve('language-pack')
const languagePacks = createLanguagePacksConfiguration({
  publisher: 'MS-CEINTL',
  name: 'vscode-language-pack-zh-hans',
  version: '1.130.0',
  contributes: {
    localizations: [{
      languageId: 'zh-cn',
      localizedLanguageName: '中文（简体）',
      translations: [
        { id: 'vscode', path: './translations/main.i18n.json' },
        { id: 'sample.extension', path: './translations/sample.i18n.json' },
      ],
    }],
  },
}, languagePackRoot)
assert.match(languagePacks['zh-cn'].hash, /^[a-f\d]{32}$/u)
assert.equal(languagePacks['zh-cn'].extensions[0].extensionIdentifier.id, 'ms-ceintl.vscode-language-pack-zh-hans')
assert.equal(languagePacks['zh-cn'].translations.vscode, path.join(languagePackRoot, 'translations', 'main.i18n.json'))
assert.equal(languagePacks['zh-cn'].label, '中文（简体）')
assert.throws(
  () => createLanguagePacksConfiguration({ publisher: 'example', name: 'other' }, languagePackRoot),
  /不是受支持的简体中文语言包/,
)
assert.deepEqual(findProjectDiagnosticsInLog(
  '2026-07-23 13:00:00.000 [warning] Built-in warning\n'
    + '  at vscode.git (extension.js:10:2)',
  root,
  'exthost.log',
), [])
const downloadedHostStack = path.join(
  root,
  '.vscode-test',
  'vscode-win32-x64-archive-1.130.0',
  'resources',
  'app',
  'out',
  'vs',
  'workbench',
  'api',
  'node',
  'extensionHostProcess.js',
)
assert.deepEqual(findProjectDiagnosticsInLog(
  '2026-07-23 13:00:00.000 [error] ProxyResolver#resolveProxy undefined Canceled: Canceled\n'
    + `  at terminate (${downloadedHostStack}:411:1546)`,
  root,
  'exthost.log',
), [])
const downloadedJsonExtensionStack = path.join(
  root,
  '.vscode-test',
  'vscode-win32-x64-archive-1.130.0',
  'resources',
  'app',
  'extensions',
  'json-language-features',
  'client',
  'dist',
  'node',
  'jsonClientMain.js',
)
assert.deepEqual(findProjectDiagnosticsInLog(
  '2026-07-23 13:00:00.000 [error] PendingMigrationError: navigator is now a global in nodejs\n'
    + `  at initialize (${downloadedJsonExtensionStack}:37:13533)`,
  root,
  'exthost.log',
), [])
const downloadedMergeConflictExtensionStack = path.join(
  root,
  '.vscode-test',
  'vscode-win32-x64-archive-1.130.0',
  '1b6a188127',
  'resources',
  'app',
  'extensions',
  'merge-conflict',
  'dist',
  'mergeConflictMain.js',
)
assert.deepEqual(findProjectDiagnosticsInLog(
  '2026-07-23 13:00:00.000 [error] PendingMigrationError: navigator is now a global in nodejs\n'
    + `  at initialize (${downloadedMergeConflictExtensionStack}:37:13533)`,
  root,
  'exthost.log',
), [])
const downloadedMainStack = path.join(
  root,
  '.vscode-test',
  'vscode-win32-x64-archive-1.130.0',
  'resources',
  'app',
  'out',
  'main.js',
)
assert.deepEqual(findProjectDiagnosticsInLog(
  '2026-07-23 13:00:00.000 [error] Error: Error mutex already exists\n'
    + `  at installMutex (${downloadedMainStack}:561:26599)`,
  root,
  'main.log',
), [])
assert.deepEqual(findProjectDiagnosticsInLog(
  `2026-07-23 13:00:00.000 [warning] [node.js fs] readdir with filetypes failed with error:  Error: EPERM: operation not permitted, scandir '${path.join(root, '.vscode-test', 'debug-host')}'\n`
    + '  at async Object.readDirectory (d:\\VSCode\\resources\\app\\extensions\\TypeScriptTeam.jsts-chat-features\\dist\\extension.js:19:25682)',
  root,
  'renderer.log',
), [])
assert.equal(findProjectDiagnosticsInLog(
  '2026-07-23 13:00:00.000 [error] ProxyResolver#resolveProxy undefined Canceled: Canceled\n'
    + `  at extension (${path.join(root, 'out', 'extension.js')}:10:2)`,
  root,
  'exthost.log',
).length, 1)
assert.equal(findProjectDiagnosticsInLog(
  '2026-07-23 13:00:00.000 [error] PendingMigrationError: navigator is now a global in nodejs\n'
    + `  at extension (${path.join(root, 'out', 'extension.js')}:10:2)`,
  root,
  'exthost.log',
).length, 1)
assert.deepEqual(findProjectDiagnosticsInLog(
  '[ERROR] Failed to initialize CodeBookmark',
  root,
  'CodeBookmark.log',
).length, 1)

console.log('Integration diagnostic classification contract verified.')
