/**
 * 覆盖随机脚本身份、源指纹、延迟保存与删除竞争，以及跨路径恢复所需证据。
 * 脚本在临时目录中调用编译后的 `BookmarkRepository`、`BookmarkSet`、`ScriptIdentity` 完成真实操作，检查落盘结果而不是内存假象。
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { installModuleMocks } = require('./test-support/module-mocks')
const { sourceFingerprint } = require('./test-support/bookmark-fixtures')
const { createRepositoryVscodeMock } = require('./test-support/repository-vscode-mock')
const os = require('node:os')
const path = require('node:path')

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'codebookmark-script-id-'))
const storageRoot = path.join(sandbox, 'storage')
const workspaceRoot = path.join(sandbox, 'workspace')
const sourceScript = path.join(workspaceRoot, 'source.ts')
const renamedScript = path.join(workspaceRoot, 'renamed.ts')
const changedScript = path.join(workspaceRoot, 'moved', 'changed-name.ts')
fs.mkdirSync(path.join(storageRoot, 'scripts'), { recursive: true })
fs.mkdirSync(workspaceRoot, { recursive: true })

let workspaceFolders = [{ uri: { scheme: 'file', fsPath: workspaceRoot } }]
const vscodeMock = createRepositoryVscodeMock({
  storageRoot,
  workspaceFolders: () => workspaceFolders,
  showWarningMessage: async (_message, _options, continueLabel) => continueLabel,
})

installModuleMocks({ vscode: vscodeMock })

const { bookmarkRepository } = require('../out/repository/BookmarkRepository')
const { BookmarkSet } = require('../out/models/BookmarkSet')
const { fingerprintSourceFile } = require('../out/util/ScriptIdentity')

async function main() {
	const sameSizePath = path.join(sandbox, 'same-size.ts')
	fs.writeFileSync(sameSizePath, 'aaaa')
	const firstSameSizeFingerprint = await fingerprintSourceFile(sameSizePath)
	fs.writeFileSync(sameSizePath, 'bbbb')
	const secondSameSizeFingerprint = await fingerprintSourceFile(sameSizePath)
	assert.notEqual(firstSameSizeFingerprint.sha256, secondSameSizeFingerprint.sha256)

	const content = 'const stableIdentity = true\n'
	fs.writeFileSync(sourceScript, content)
  const scriptId = '10000000-0000-9000-1000-000000000031'
  const configPath = path.join(storageRoot, 'scripts', scriptId + '.json')
  fs.writeFileSync(configPath, JSON.stringify({
		script: { id: scriptId, path: sourceScript, fingerprint: sourceFingerprint(content), lastSeenAt: Date.now() },
    bookmarks: [{
      id: 'bookmark', createdAt: Date.now(), label: 'Stable identity',
      path: sourceScript, collapsibleState: 0, pinned: false,
      content: 'const stableIdentity = true', iconName: '', isInvalid: false,
      params: '0,0,0,0', subs: [],
    }],
  }))

  const changedScriptId = '10000000-0000-9000-1000-000000000032'
  const changedConfigPath = path.join(storageRoot, 'scripts', changedScriptId + '.json')
  const previousChangedPath = path.join(sandbox, 'previous-device', 'original-name.ts')
  const previousChangedContent = 'const relocationHeader = true\nfunction preservedAnchor() {\n  return true\n}\n'
  const currentChangedContent = 'const relocationHeader = true\nconst insertedOnAnotherDevice = true\nfunction preservedAnchor() {\n  return insertedOnAnotherDevice\n}\n'
  fs.mkdirSync(path.dirname(changedScript), { recursive: true })
  fs.writeFileSync(changedScript, currentChangedContent)
  fs.writeFileSync(changedConfigPath, JSON.stringify({
    script: {
      id: changedScriptId,
      path: previousChangedPath,
      fingerprint: {
		...sourceFingerprint(previousChangedContent),
        device: 'previous-device',
        inode: 'previous-inode',
      },
      lastSeenAt: Date.now(),
    },
    bookmarks: [{
      id: 'changed-bookmark', createdAt: Date.now(), label: 'Cross-device edit',
      path: previousChangedPath, collapsibleState: 0, pinned: false,
      content: 'function preservedAnchor() {',
      contextBefore: 'const relocationHeader = true',
      contextAfter: 'return true',
      iconName: '', isInvalid: false, params: '1,0,1,0', subs: [],
    }],
  }))

  try {
	const misleadingIdentityPath = path.join(sandbox, 'misleading-inode.ts')
	fs.writeFileSync(misleadingIdentityPath, 'const differentCandidate = true\n')
	const misleadingStat = fs.statSync(misleadingIdentityPath)
	const expectedIdentityContent = 'const expectedIdentity = true\n'
	const misleadingData = {
	  script: {
		id: '10000000-0000-9000-1000-000000000033',
		path: path.join(sandbox, 'missing-identity.ts'),
		fingerprint: {
		  ...sourceFingerprint(expectedIdentityContent),
		  device: String(misleadingStat.dev),
		  inode: String(misleadingStat.ino),
		},
		lastSeenAt: Date.now(),
	  },
	  bookmarks: [{
		id: 'misleading-bookmark', createdAt: Date.now(), label: 'Expected identity',
		path: path.join(sandbox, 'missing-identity.ts'), collapsibleState: 0, pinned: false,
		content: expectedIdentityContent.trim(), iconName: '', isInvalid: false,
		params: '0,0,0,0', subs: [],
	  }],
	}
	const misleadingNode = bookmarkRepository.createFileNode(misleadingData, misleadingData.script.path, true)
	const misleadingCandidates = await bookmarkRepository.sourceCandidateIndex([misleadingIdentityPath])
	assert.equal(await bookmarkRepository.findRelocatedSource(
	  misleadingNode,
	  misleadingData,
	  misleadingCandidates,
	), undefined)

    const workspaceRead = await bookmarkRepository.readBookmarksFromFile([sourceScript])
    assert.equal(workspaceRead.length, 2)
    const sourceNode = workspaceRead.find(node => node.scriptId === scriptId)
    const changedNode = workspaceRead.find(node => node.scriptId === changedScriptId)
    assert.ok(sourceNode)
    assert.equal(sourceNode.path, 'source.ts')
    assert.ok(changedNode)
    assert.equal(changedNode.path, 'moved/changed-name.ts')
    const changedData = JSON.parse(fs.readFileSync(changedConfigPath, 'utf8'))
    assert.equal(path.resolve(changedData.script.path), path.resolve(changedScript))
    assert.equal(changedData.script.fingerprint.size, Buffer.byteLength(currentChangedContent))
    assert.notEqual(changedData.script.fingerprint.size, Buffer.byteLength(previousChangedContent))

    workspaceFolders = undefined
    const standaloneRead = await bookmarkRepository.readBookmarksFromFile([sourceScript])
    assert.equal(standaloneRead.length, 1)
    assert.equal(standaloneRead[0].scriptId, scriptId)
    assert.equal(path.resolve(standaloneRead[0].path), path.resolve(sourceScript))

    fs.renameSync(sourceScript, renamedScript)
    const rebound = await bookmarkRepository.readBookmarksFromFile([renamedScript])
    assert.equal(rebound.length, 1)
    assert.equal(rebound[0].scriptId, scriptId)
    const renamedData = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    assert.equal(path.resolve(renamedData.script.path), path.resolve(renamedScript))
    assert.equal(path.resolve(renamedData.bookmarks[0].path), path.resolve(renamedScript))

    fs.unlinkSync(renamedScript)
    await bookmarkRepository.handleFileDelete(renamedScript)
    let tombstone = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    assert.equal(typeof tombstone.script.missingSince, 'number')
    assert.equal(typeof tombstone.script.fingerprint.sha256, 'string')

    // 删除事件可能早于排队中的内存快照落盘。即便路径已经缺失，也要保留最后一次
    // 确认有效的源指纹，否则随后出现的新文件就没有证据可用于恢复原脚本身份。
    assert.equal(await bookmarkRepository.saveBookmarksToFile(new BookmarkSet(rebound), [renamedScript]), true)
    tombstone = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    assert.equal(typeof tombstone.script.fingerprint.sha256, 'string')

    fs.writeFileSync(renamedScript, 'const unrelatedReplacement = true\n')
    const unrelated = await bookmarkRepository.readBookmarksFromFile([renamedScript])
    assert.equal(unrelated.length, 0)
    assert.equal(fs.existsSync(configPath), true)

    fs.writeFileSync(renamedScript, content)
    const restored = await bookmarkRepository.readBookmarksFromFile([renamedScript])
    assert.equal(restored.length, 1)
    assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).script.missingSince, undefined)

    // 单文件外部原子替换后 inode 与 birthtimeMs 都会改变，只要锚点仍在当前文件中就应恢复并刷新指纹。
    const atomicStandaloneId = '10000000-0000-9000-1000-000000000034'
    const atomicStandalonePath = path.join(sandbox, 'standalone-atomic.css')
    const atomicOriginalContent = [
      '/* === 顶部导航栏样式 === */',
      '#nav-bar { display: flex; }',
      '/* === 侧边栏自适应规则 === */',
      '#sidebar-box { width: 280px; }',
      '',
    ].join('\n')
    fs.writeFileSync(atomicStandalonePath, atomicOriginalContent)
    const atomicConfigPath = path.join(storageRoot, 'scripts', `${atomicStandaloneId}.json`)
    fs.writeFileSync(atomicConfigPath, JSON.stringify({
      script: {
        id: atomicStandaloneId,
        path: atomicStandalonePath,
        fingerprint: {
          ...sourceFingerprint(atomicOriginalContent),
          device: 'previous-device',
          inode: 'previous-inode',
          birthtimeMs: 1_700_000_000_000,
        },
        lastSeenAt: Date.now(),
      },
      bookmarks: [
        {
          id: 'atomic-b1', createdAt: Date.now(), label: '顶部导航栏',
          path: atomicStandalonePath, collapsibleState: 0, pinned: false,
          content: '/* === 顶部导航栏样式 === */', contextAfter: '#nav-bar { display: flex; }',
          iconName: '', isInvalid: false, params: '0,0,0,22', subs: [],
        },
        {
          id: 'atomic-b2', createdAt: Date.now(), label: '侧边栏',
          path: atomicStandalonePath, collapsibleState: 0, pinned: false,
          content: '/* === 侧边栏自适应规则 === */', contextBefore: '#nav-bar { display: flex; }',
          contextAfter: '#sidebar-box { width: 280px; }',
          iconName: '', isInvalid: false, params: '2,0,2,23', subs: [],
        },
      ],
    }))
    const atomicUpdatedContent = `/* 外部新增的样式块 */\n.extra-rule { opacity: 0.9; }\n${atomicOriginalContent}`
    const atomicTempPath = `${atomicStandalonePath}.tmp`
    fs.writeFileSync(atomicTempPath, atomicUpdatedContent)
    fs.unlinkSync(atomicStandalonePath)
    fs.renameSync(atomicTempPath, atomicStandalonePath)
    const lookupPath = process.platform === 'win32'
      ? atomicStandalonePath.replace(/^([a-z]):/i, (_, drive) =>
        `${drive === drive.toLowerCase() ? drive.toUpperCase() : drive.toLowerCase()}:`)
      : atomicStandalonePath
    bookmarkRepository.invalidateIndex()
    const recoveredAtomic = await bookmarkRepository.readBookmarksFromFile([lookupPath])
    assert.equal(recoveredAtomic.length, 1)
    assert.equal(recoveredAtomic[0].scriptId, atomicStandaloneId)
    assert.equal(recoveredAtomic[0].subs.size, 2)
    const refreshedAtomicConfig = JSON.parse(fs.readFileSync(atomicConfigPath, 'utf8'))
    assert.equal(refreshedAtomicConfig.script.fingerprint.size, Buffer.byteLength(atomicUpdatedContent))

    // 单文件只有一条较短书签时，外部原子替换（无删除墓碑）只要保留该书签原文也应恢复。
    const singleStandaloneId = '10000000-0000-9000-1000-000000000035'
    const singleStandalonePath = path.join(sandbox, 'standalone-single.ts')
    const singleOriginal = 'const x = 1\n'
    fs.writeFileSync(singleStandalonePath, singleOriginal)
    const singleConfigPath = path.join(storageRoot, 'scripts', `${singleStandaloneId}.json`)
    fs.writeFileSync(singleConfigPath, JSON.stringify({
      script: {
        id: singleStandaloneId,
        path: singleStandalonePath,
        fingerprint: {
          ...sourceFingerprint(singleOriginal),
          device: 'previous-device',
          inode: 'previous-inode',
          birthtimeMs: 1_700_000_000_001,
        },
        lastSeenAt: Date.now(),
      },
      bookmarks: [{
        id: 'single-b1', createdAt: Date.now(), label: '单条书签',
        path: singleStandalonePath, collapsibleState: 0, pinned: false,
        content: 'const x = 1', iconName: '', isInvalid: false,
        params: '0,0,0,11', subs: [],
      }],
    }))
    fs.writeFileSync(singleStandalonePath, '// 外部补充注释\nconst x = 1\n')
    bookmarkRepository.invalidateIndex()
    const recoveredSingle = await bookmarkRepository.readBookmarksFromFile([singleStandalonePath])
    assert.equal(recoveredSingle.length, 1)
    assert.equal(recoveredSingle[0].scriptId, singleStandaloneId)

    // 单文件即使没有删除墓碑，被彻底替换成无关文件时也不能误绑并展示旧书签。
    const replacedStandaloneId = '10000000-0000-9000-1000-000000000036'
    const replacedStandalonePath = path.join(sandbox, 'standalone-replaced.ts')
    const replacedOriginal = 'const expectedStandaloneBody = true\n'
    const replacedConfigPath = path.join(storageRoot, 'scripts', `${replacedStandaloneId}.json`)
    fs.writeFileSync(replacedConfigPath, JSON.stringify({
      script: {
        id: replacedStandaloneId,
        path: replacedStandalonePath,
        fingerprint: {
          ...sourceFingerprint(replacedOriginal),
          device: 'previous-device',
          inode: 'previous-inode',
          birthtimeMs: 1_700_000_000_002,
        },
        lastSeenAt: Date.now(),
      },
      bookmarks: [{
        id: 'replaced-b1', createdAt: Date.now(), label: '原文件书签',
        path: replacedStandalonePath, collapsibleState: 0, pinned: false,
        content: 'const expectedStandaloneBody = true', iconName: '', isInvalid: false,
        params: '0,0,0,35', subs: [],
      }],
    }))
    fs.writeFileSync(replacedStandalonePath, 'const unrelatedReplacement = true\n')
    bookmarkRepository.invalidateIndex()
    const rejectedReplaced = await bookmarkRepository.readBookmarksFromFile([replacedStandalonePath])
    assert.equal(rejectedReplaced.length, 0)
    assert.equal(fs.existsSync(replacedConfigPath), true)

    // 带删除墓碑的单文件若在返回时包含多条长锚点与上下文，也应通过锚点校验恢复绑定。
    const editedTombstoneId = '10000000-0000-9000-1000-000000000037'
    const editedTombstonePath = path.join(sandbox, 'standalone-tombstone-edited.css')
    const editedTombstoneOriginal = [
      '/* userChromeHeaderSection */',
      ':root { --uc-accent-primary: #48364e; }',
      '/* sidebarContainerSection */',
      '#sidebar-box { min-width: 240px; }',
      '',
    ].join('\n')
    fs.writeFileSync(editedTombstonePath, editedTombstoneOriginal)
    const editedTombstoneConfigPath = path.join(storageRoot, 'scripts', `${editedTombstoneId}.json`)
    fs.writeFileSync(editedTombstoneConfigPath, JSON.stringify({
      script: {
        id: editedTombstoneId,
        path: editedTombstonePath,
        fingerprint: sourceFingerprint(editedTombstoneOriginal),
        missingSince: Date.now() - 10_000,
        lastSeenAt: Date.now() - 10_000,
      },
      bookmarks: [
        {
          id: 'tomb-b1', createdAt: Date.now(), label: 'Header',
          path: editedTombstonePath, collapsibleState: 0, pinned: false,
          content: '/* userChromeHeaderSection */', contextAfter: ':root { --uc-accent-primary: #48364e; }',
          iconName: '', isInvalid: false, params: '0,0,0,29', subs: [],
        },
        {
          id: 'tomb-b2', createdAt: Date.now(), label: 'Sidebar',
          path: editedTombstonePath, collapsibleState: 0, pinned: false,
          content: '/* sidebarContainerSection */', contextBefore: ':root { --uc-accent-primary: #48364e; }',
          contextAfter: '#sidebar-box { min-width: 240px; }',
          iconName: '', isInvalid: false, params: '2,0,2,30', subs: [],
        },
      ],
    }))
    fs.writeFileSync(editedTombstonePath, `/* 新加入前缀 */\n${editedTombstoneOriginal}`)
    bookmarkRepository.invalidateIndex()
    const recoveredEditedTombstone = await bookmarkRepository.readBookmarksFromFile([editedTombstonePath])
    assert.equal(recoveredEditedTombstone.length, 1)
    assert.equal(recoveredEditedTombstone[0].scriptId, editedTombstoneId)
    assert.equal(JSON.parse(fs.readFileSync(editedTombstoneConfigPath, 'utf8')).script.missingSince, undefined)
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})

const sourceCandidateIndex = fs.readFileSync('src/repository/SourceCandidateIndex.ts', 'utf8')
assert.match(sourceCandidateIndex, /MAX_SOURCE_CONTENT_CACHE_BYTES/)
assert.match(sourceCandidateIndex, /this\.contentBytes \+ bytes > MAX_SOURCE_CONTENT_CACHE_BYTES/)
const identitySource = fs.readFileSync('src/util/ScriptIdentity.ts', 'utf8')
assert.doesNotMatch(identitySource, /fingerprintCache|CachedSourceFingerprint/)
