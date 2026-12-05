/**
 * 书签磁盘状态的权威入口，负责读取、原子保存、索引、迁移、导入和源路径重绑定。
 * 所有写入按脚本身份串行；删除＋创建、目录移动和迟到保存都必须服从仓库当前绑定，不能复活旧路径。
 */
import * as vscode from 'vscode'
import * as fs from 'fs'
import * as path from 'path'
import { localize } from '../i18n/Localization'
import { fileUtils } from '../util/FileUtils'
import { logger } from '../util/Logger'
import { Bookmark } from '../models/Bookmark'
import { BookmarkSet } from '../models/BookmarkSet'
import { allBookmarks, projectBookmarksByOwner } from '../models/BookmarkOwnership'
import { fileChangeFingerprints } from '../util/FileChangeFingerprint'
import { canonicalBookmarkPath } from '../util/BookmarkPath'
import { createScriptId, fingerprintSourceFile, isScriptId } from '../util/ScriptIdentity'
import {
	executeScriptRelocation,
	type ScriptRelocationRecord,
} from './ScriptRelocationJournal'
import { isExcludedSourceRelativePath } from '../util/SourceFilePolicy'
import {
	absolutePathKey,
	isSameOrDescendantAbsolutePath,
	normalizedAbsolutePath,
} from '../util/AbsolutePath'
import {
	mergeSerializedBookmarks,
	setSerializedBookmarkPaths,
} from '../models/SerializedBookmarkTree'
import { SerialTaskQueue } from '../util/SerialTaskQueue'
import { persistLegacyJsonMigration } from '../util/PersistenceMigration'
import {
	persistenceHeader,
	PersistenceFormats,
} from '../util/PersistenceSchema'
import { ScriptIndex, type ScriptIndexEntry } from './ScriptIndex'
import { inferDirectoryRelocation, planScriptRelocation } from './ScriptRelocationPlan'
import { recoverScriptRelocations } from './ScriptRelocationRecovery'
import { WorkspaceOrderStore } from './WorkspaceOrderStore'
import { SourceCandidateIndex } from './SourceCandidateIndex'
import { findRelocatedSource, verifySamePathSource } from './SourceRelocationMatcher'
import {
	bookmarkItems,
	createScriptEnvelope,
	decodeScriptConfiguration,
	scriptMetadata,
	type BookmarkFileEnvelope,
} from './ScriptEnvelopeCodec'
import {
	absoluteBookmarkFileNodePath,
	createBookmarkFileEnvelope,
	createBookmarkFileEnvelopeFromProjection,
	createBookmarkFileNode,
	updateBookmarkFileNodePath,
} from './BookmarkFileNodeCodec'
import { relocateWorkspaceLayoutFile } from './WorkspaceLayoutRepository'
import {
	removeBookmarkConfigurationFiles,
	type BookmarkConfigurationDeleteRequest,
	type BookmarkConfigurationDeletionResult,
} from './BookmarkConfigurationCatalog'
import {
	formatBookmarkLevelSummary,
	mergeBookmarkLevelSummaries,
	summarizeBookmarkTrees,
	type BookmarkLevelSummary,
} from '../util/BookmarkStatistics'
import type { PortableScript } from '../portable/PortablePackage'
import { mergePortableBookmarks, type PortableImportMode } from '../portable/PortableMerge'
import { atomicWriteFile } from '../util/AtomicFile'
import { pathExists, readFileIfExists } from '../util/FileSystem'

interface MissingReconciliation {
	ambiguousTargets: Set<string>
	candidates?: SourceCandidateIndex
}
interface RelocatedBookmarkSummary {
	scriptCount: number
	bookmarkSummary: BookmarkLevelSummary
}
export interface ScriptRelocationChange {
	oldAbsolutePath: string
	newAbsolutePath: string
	scriptId: string
}
interface PortableScriptImportResult {
	fileNode: Bookmark
	localScriptId: string
	bookmarkMappings: Record<string, string>
	added: number
	updated: number
	removed: number
	conflicts: number
	rollback(): Promise<void>
}
class BookmarkReadCancelledError extends Error {
	constructor() {
		super('Bookmark read cancelled')
		this.name = 'BookmarkReadCancelledError'
	}
}

function throwIfReadCancelled(signal?: AbortSignal): void {
	if (signal?.aborted) throw new BookmarkReadCancelledError()
}

function isBookmarkReadCancelled(error: unknown): boolean {
	return error instanceof BookmarkReadCancelledError
}

class CodeBookmarksRepository {
	private readonly scriptIndex = new ScriptIndex()
	private readonly relocationQueue = new SerialTaskQueue()
	private readonly workspaceOrders = new WorkspaceOrderStore({
		exists: filePath => pathExists(filePath),
		readJson: filePath => fileUtils.readJsonFileAsync(filePath),
		writeJson: (filePath, value) => fileUtils.writeJsonFileAsync(filePath, value),
		// 工作区顺序可以从脚本配置重新拼回，无需长期保留旧格式副本。更重要的是，
		// 备份若留在根目录，发现逻辑可能把它当成另一份仍有效的工作区顺序。
		migrateJson: (filePath, value) => fileUtils.writeJsonFileAsync(filePath, value),
		deleteFile: filePath => this.deleteFile(filePath),
	})

	private get indexReady(): boolean {
		return this.scriptIndex.isReady
	}

	private set indexReady(value: boolean) {
		this.scriptIndex.isReady = value
	}

	private removeIndexEntry(id: string): void {
		this.scriptIndex.remove(id)
	}

	/**
	 * 使下一次读取重新枚举脚本配置目录。文件监听可能在 Windows 原子替换的短暂窗口内到达，
	 * 不能让那一刻得到的空索引继续被后续重载复用。
	 */
	invalidateIndex(): void {
		this.scriptIndex.invalidate()
	}

	private indexEntry(entry: ScriptIndexEntry): void {
		this.scriptIndex.set(entry)
	}

	private pathsReferToSameFile(first: string, second: string): boolean {
		return absolutePathKey(first) === absolutePathKey(second)
	}

	private storageRoot(storageRootOverride?: string): string | undefined {
		return fileUtils.getGlobalBookmarkFolder(false, undefined, storageRootOverride) ?? undefined
	}

	private scriptFolder(storageRoot: string): string {
		const folder = fileUtils.getScriptStoreFolder(storageRoot)
		if (!folder) throw new Error(localize("repository.BookmarkRepository.unableToDetermineTheGlobalScriptBookmarkFolder"))
		return folder
	}

	private async readBookmarkFile(filePath: string): Promise<{ data: BookmarkFileEnvelope, filePath: string }> {
		const decoded = decodeScriptConfiguration(await fileUtils.readJsonFileAsync(filePath))
		if (decoded.migrated) {
			const migration = await persistLegacyJsonMigration(
				filePath,
				decoded.data,
				(target, value) => fileUtils.writeJsonFileAsync(target, value),
			)
			logger.info(localize("repository.BookmarkRepository.migratedTheBookmarkConfigurationToPersistenceFormatV1And", { backupPath: migration.backupPath }))
		}
		const data = decoded.data
		const metadata = scriptMetadata(data)
		if (!metadata || !bookmarkItems(data)
			|| path.basename(filePath).toLowerCase() !== `${metadata.id}.json`.toLowerCase()) {
			throw new Error(localize("repository.BookmarkRepository.unsupportedBookmarkConfiguration", { filePath }))
		}
		return { data: data as BookmarkFileEnvelope, filePath }
	}

	private async computeOriginalPathAvailable(entry: ScriptIndexEntry): Promise<boolean> {
		let stat: fs.Stats
		try {
			stat = await fs.promises.stat(entry.metadata.path)
		} catch {
			return false
		}
		if (!stat.isFile()) return false
		const expected = entry.metadata.fingerprint
		if (!expected) return entry.metadata.missingSince === undefined
		if (stat.size > 32 * 1024 * 1024) return false
		// 非墓碑条目只要设备号、inode 与创建时间一致，说明仍是同一物理文件（含原地编辑），无需重复流式计算 SHA-256。
		if (entry.metadata.missingSince === undefined
			&& expected.device !== undefined && expected.inode !== undefined && expected.inode !== '0'
			&& String(stat.dev) === expected.device && String(stat.ino) === expected.inode
			&& (expected.birthtimeMs === undefined || expected.birthtimeMs === Math.trunc(stat.birthtimeMs))) {
			return true
		}
		if (stat.size !== expected.size) return false
		const current = await fingerprintSourceFile(entry.metadata.path)
		return current?.sha256 === expected.sha256
	}

	private originalPathIsAvailable(
		entry: ScriptIndexEntry,
		cache?: Map<string, Promise<boolean>>,
	): Promise<boolean> {
		if (!cache) return this.computeOriginalPathAvailable(entry)
		const cacheKey = `${entry.id}\0${entry.metadata.path}\0${entry.metadata.missingSince ?? ''}\0${entry.metadata.fingerprint?.sha256 ?? ''}`
		let pending = cache.get(cacheKey)
		if (!pending) {
			pending = this.computeOriginalPathAvailable(entry)
			cache.set(cacheKey, pending)
		}
		return pending
	}

	private async rebuildIndex(storageRoot: string, signal?: AbortSignal): Promise<void> {
		throwIfReadCancelled(signal)
		const rootKey = absolutePathKey(storageRoot)
		this.scriptIndex.reset(rootKey)
		const folder = this.scriptFolder(storageRoot)
		const files = await fs.promises.readdir(folder)
		throwIfReadCancelled(signal)
		const validFiles: string[] = []
		for (const file of files) {
			const id = path.basename(file, path.extname(file))
			if (path.extname(file).toLowerCase() === '.json' && isScriptId(id)) validFiles.push(file)
		}
		const loadedEntries = new Array<ScriptIndexEntry | undefined>(validFiles.length)
		let cursor = 0
		const worker = async (): Promise<void> => {
			while (cursor < validFiles.length) {
				const index = cursor++
				throwIfReadCancelled(signal)
				const filePath = path.join(folder, validFiles[index])
				try {
					const { data } = await this.readBookmarkFile(filePath)
					throwIfReadCancelled(signal)
					const metadata = scriptMetadata(data)
					if (metadata) loadedEntries[index] = { id: metadata.id, filePath, metadata }
				} catch (error) {
					if (isBookmarkReadCancelled(error)) throw error
					logger.error(localize("repository.BookmarkRepository.skippedADamagedGlobalScriptBookmarkConfiguration", { filePath, error }))
				}
			}
		}
		await Promise.all(Array.from({ length: Math.min(16, validFiles.length) }, () => worker()))
		throwIfReadCancelled(signal)
		for (const entry of loadedEntries) {
			if (entry) this.indexEntry(entry)
		}
		this.scriptIndex.markReady()
		const checkedPaths = new Set<string>()
		for (const entry of this.scriptIndex.values()) {
			throwIfReadCancelled(signal)
			const pathKey = absolutePathKey(entry.metadata.path)
			if (checkedPaths.has(pathKey)) continue
			checkedPaths.add(pathKey)
			if (this.entriesAtAbsolutePath(entry.metadata.path).length > 1) {
				await this.reconcileDuplicatePath(entry.metadata.path, undefined, signal)
			}
		}
	}

	private async ensureIndex(storageRoot: string, signal?: AbortSignal): Promise<void> {
		throwIfReadCancelled(signal)
		if (!this.indexReady || this.scriptIndex.storageRootKey !== absolutePathKey(storageRoot)) {
			await this.rebuildIndex(storageRoot, signal)
		}
		throwIfReadCancelled(signal)
	}

	private async refreshIndexFiles(storageRoot: string, fileNames: readonly string[], signal?: AbortSignal): Promise<void> {
		await this.ensureIndex(storageRoot, signal)
		const folder = this.scriptFolder(storageRoot)
		for (const name of fileNames) {
			throwIfReadCancelled(signal)
			const id = path.basename(name, path.extname(name))
			if (!isScriptId(id)) continue
			this.removeIndexEntry(id)
			const filePath = path.join(folder, `${id}.json`)
			if (!await pathExists(filePath)) continue
			throwIfReadCancelled(signal)
			try {
				const { data } = await this.readBookmarkFile(filePath)
				throwIfReadCancelled(signal)
				const metadata = scriptMetadata(data)
				if (metadata) this.indexEntry({ id, filePath, metadata })
			} catch (error) {
				if (isBookmarkReadCancelled(error)) throw error
				logger.error(localize("repository.BookmarkRepository.anExternalScriptBookmarkConfigurationIsInvalid", { filePath, error }))
			}
		}
	}

	private updateIndex(filePath: string, data: BookmarkFileEnvelope): void {
		const metadata = scriptMetadata(data)
		if (!metadata) throw new Error(localize("repository.BookmarkRepository.unableToIndexTheScriptBookmarkConfiguration", { filePath }))
		this.indexEntry({ id: metadata.id, filePath, metadata })
	}

	private entriesAtAbsolutePath(absolutePath: string): ScriptIndexEntry[] {
		return this.scriptIndex.byPath(absolutePath)
	}

	private displayPath(absolutePath: string, scopeUri?: vscode.Uri): string {
		const workspaceFolder = scopeUri ? vscode.workspace.getWorkspaceFolder(scopeUri) : undefined
		if (workspaceFolder && isSameOrDescendantAbsolutePath(absolutePath, workspaceFolder.uri.fsPath)) {
			return canonicalBookmarkPath(path.relative(workspaceFolder.uri.fsPath, absolutePath))
		}
		return canonicalBookmarkPath(normalizedAbsolutePath(absolutePath))
	}

	private createFileNode(data: unknown, displayPath?: string, strict = false): Bookmark | undefined {
		return createBookmarkFileNode(data, displayPath, strict)
	}

	private absolutePathForFileNode(fileNode: Bookmark, scopeUri?: vscode.Uri): string {
		return absoluteBookmarkFileNodePath(fileNode, fileUtils.workspaceRoot(scopeUri))
	}

	private async envelopeForFileNode(
		fileNode: Bookmark,
		scopeUri?: vscode.Uri,
		absolutePathOverride?: string,
	): Promise<BookmarkFileEnvelope> {
		const absolutePath = absolutePathOverride ?? this.absolutePathForFileNode(fileNode, scopeUri)
		const previousMetadata = fileNode.scriptId ? this.scriptIndex.get(fileNode.scriptId)?.metadata : undefined
		return createBookmarkFileEnvelope(fileNode, absolutePath, previousMetadata)
	}

	private async writeEnvelope(filePath: string, data: BookmarkFileEnvelope): Promise<void> {
		if (!await fileUtils.writeJsonFileAsync(filePath, data)) throw new Error(localize("repository.BookmarkRepository.unableToWriteTheBookmarkConfiguration", { filePath }))
		this.updateIndex(filePath, data)
	}

	private async deleteFile(filePath: string): Promise<void> {
		await fileUtils.deleteJsonFileAsync(filePath)
	}

	private async archiveSupersededConfig(filePath: string): Promise<void> {
		const backup = `${filePath}.backup`
		if (!await pathExists(backup)) await fs.promises.copyFile(filePath, backup, fs.constants.COPYFILE_EXCL)
		let preserved = `${filePath}.superseded`
		let suffix = 1
		while (await pathExists(preserved)) preserved = `${filePath}.superseded_${suffix++}`
		await fileChangeFingerprints.trackDeletion(filePath, () => fs.promises.rename(filePath, preserved))
	}

	private async reconcileDuplicatePath(
		absolutePath: string,
		preferredId?: string,
		signal?: AbortSignal,
	): Promise<ScriptIndexEntry | undefined> {
		throwIfReadCancelled(signal)
		const duplicates = this.entriesAtAbsolutePath(absolutePath)
		if (duplicates.length === 0) return undefined
		if (duplicates.length === 1) return duplicates[0]
		const primary = duplicates.find(entry => entry.id === preferredId)
			?? [...duplicates].sort((a, b) => b.metadata.lastSeenAt - a.metadata.lastSeenAt)[0]
		const data = (await this.readBookmarkFile(primary.filePath)).data
		throwIfReadCancelled(signal)
		for (const duplicate of duplicates) {
			if (duplicate.id === primary.id) continue
			const duplicateData = (await this.readBookmarkFile(duplicate.filePath)).data
			throwIfReadCancelled(signal)
			data.bookmarks = mergeSerializedBookmarks(data.bookmarks, duplicateData.bookmarks, primary.metadata.path)
		}
		// 目标配置一旦开始写入，后续重复项清理就是同一笔完整性操作的一部分；
		// 此时即使上层取消，也要收尾完成，不能留下两个都声称绑定同一脚本的配置。
		throwIfReadCancelled(signal)
		await this.writeEnvelope(primary.filePath, data)
		for (const duplicate of duplicates) {
			if (duplicate.id === primary.id) continue
			await this.archiveSupersededConfig(duplicate.filePath)
			this.removeIndexEntry(duplicate.id)
		}
		return this.scriptIndex.get(primary.id)
	}

	private sourceCandidateIndex(paths: readonly string[], signal?: AbortSignal): Promise<SourceCandidateIndex> {
		return SourceCandidateIndex.fromPaths(paths, () => throwIfReadCancelled(signal))
	}

	private sourceCandidates(root: string, signal?: AbortSignal): Promise<SourceCandidateIndex> {
		return SourceCandidateIndex.scan(root, () => throwIfReadCancelled(signal))
	}

	private findRelocatedSource(
		fileNode: Bookmark,
		data: BookmarkFileEnvelope,
		candidates: SourceCandidateIndex,
		signal?: AbortSignal,
	): Promise<string | undefined> {
		return findRelocatedSource(fileNode, scriptMetadata(data)?.fingerprint, candidates, () => throwIfReadCancelled(signal))
	}

	private async reconcileMissingEntriesInWorkspace(
		workspaceRoot: string,
		signal?: AbortSignal,
		availabilityCache?: Map<string, Promise<boolean>>,
	): Promise<MissingReconciliation> {
		throwIfReadCancelled(signal)
		const allEntries = this.scriptIndex.values()
		const missingFlags = new Array<boolean>(allEntries.length)
		let checkCursor = 0
		const checkWorker = async (): Promise<void> => {
			while (checkCursor < allEntries.length) {
				const index = checkCursor++
				throwIfReadCancelled(signal)
				missingFlags[index] = !await this.originalPathIsAvailable(allEntries[index], availabilityCache)
			}
		}
		await Promise.all(Array.from({ length: Math.min(16, allEntries.length) }, () => checkWorker()))
		throwIfReadCancelled(signal)
		const missingEntries = allEntries.filter((_, index) => missingFlags[index])
		if (missingEntries.length === 0) return { ambiguousTargets: new Set() }
		const candidates = await this.sourceCandidates(workspaceRoot, signal)
		const matchesByTarget = new Map<string, Array<{
			entry: ScriptIndexEntry
			data: BookmarkFileEnvelope
			target: string
		}>>()
		for (const entry of missingEntries) {
			throwIfReadCancelled(signal)
			try {
				const data = (await this.readBookmarkFile(entry.filePath)).data
				const fileNode = this.createFileNode(data, entry.metadata.path)
				if (!fileNode) continue
				const target = await this.findRelocatedSource(fileNode, data, candidates, signal)
				if (!target) continue
				if (this.entriesAtAbsolutePath(target).some(existing => existing.id !== entry.id)) continue
				const key = absolutePathKey(target)
				const matches = matchesByTarget.get(key) ?? []
				matches.push({ entry, data, target })
				matchesByTarget.set(key, matches)
			} catch (error) {
				if (isBookmarkReadCancelled(error)) throw error
				logger.error(localize("repository.BookmarkRepository.failedToInspectAWorkspaceMoveRecoveryCandidate", { filePath: entry.filePath, error }))
			}
		}

		const ambiguousTargets = new Set<string>()
		for (const [targetKey, matches] of matchesByTarget) {
			throwIfReadCancelled(signal)
			if (matches.length > 1) {
				ambiguousTargets.add(targetKey)
				continue
			}
			const match = matches[0]
			try {
				await this.rebindConfiguration(match.entry, match.data, match.target)
			} catch (error) {
				logger.error(localize("repository.BookmarkRepository.workspaceMoveRecoveryFailed", { target: match.target, error }))
			}
		}
		return { ambiguousTargets, candidates }
	}

	private updateFileNodePath(fileNode: Bookmark, nextPath: string): void {
		updateBookmarkFileNodePath(fileNode, nextPath)
	}

	private scopeOrderInfo(absolutePath: string): { folder: string, bookmarkPath: string } | undefined {
		const uri = vscode.Uri.file(absolutePath)
		const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri)
		if (!workspaceFolder) return undefined
		const folder = fileUtils.getGlobalBookmarkFolder(true, uri)
		if (!folder) return undefined
		return {
			folder,
			bookmarkPath: canonicalBookmarkPath(path.relative(workspaceFolder.uri.fsPath, absolutePath)),
		}
	}

	private async updateOrderForPathChange(
		oldAbsolutePath: string,
		newAbsolutePath: string,
		directory: boolean,
		preferredIndex?: number,
	): Promise<void> {
		const oldInfo = this.scopeOrderInfo(oldAbsolutePath)
		const newInfo = this.scopeOrderInfo(newAbsolutePath)
		if (!oldInfo && !newInfo) return
		if (oldInfo && !newInfo) {
			await this.workspaceOrders.removeTree(oldInfo.folder, oldInfo.bookmarkPath)
			return
		}
		if (!oldInfo && newInfo) {
			await this.workspaceOrders.append(newInfo.folder, newInfo.bookmarkPath)
			return
		}
		const record: ScriptRelocationRecord = {
			...persistenceHeader(PersistenceFormats.scriptRelocation),
			id: 'order-update',
			oldAbsolutePath: normalizedAbsolutePath(oldAbsolutePath),
			newAbsolutePath: normalizedAbsolutePath(newAbsolutePath),
			oldBookmarkFolder: oldInfo!.folder,
			newBookmarkFolder: newInfo!.folder,
			oldBookmarkPath: oldInfo!.bookmarkPath,
			newBookmarkPath: newInfo!.bookmarkPath,
			createdAt: new Date().toISOString(),
		}
		if (directory) await this.workspaceOrders.renameDirectory(record)
		else await this.workspaceOrders.renameFile(record, preferredIndex)
	}

	private async orderIndexForPath(absolutePath: string): Promise<number | undefined> {
		const info = this.scopeOrderInfo(absolutePath)
		if (!info) return undefined
		return this.workspaceOrders.indexOf(info.folder, info.bookmarkPath)
	}

	private async rebindConfiguration(
		entry: ScriptIndexEntry,
		data: BookmarkFileEnvelope,
		newAbsolutePath: string,
		updateOrder = true,
	): Promise<BookmarkFileEnvelope> {
		const oldAbsolutePath = entry.metadata.path
		const normalizedTarget = normalizedAbsolutePath(newAbsolutePath)
		const fileNode = this.createFileNode(data, oldAbsolutePath, true)
		if (!fileNode) throw new Error(localize("repository.BookmarkRepository.theScriptBookmarkConfigurationContainsNoValidBookmarks", { filePath: entry.filePath }))
		this.updateFileNodePath(fileNode, normalizedTarget)
		const output = await this.envelopeForFileNode(fileNode, vscode.Uri.file(normalizedTarget), normalizedTarget)

		const collisions = this.entriesAtAbsolutePath(normalizedTarget).filter(collision => collision.id !== entry.id)
		for (const collision of collisions) {
			const targetData = (await this.readBookmarkFile(collision.filePath)).data
			output.bookmarks = mergeSerializedBookmarks(output.bookmarks, targetData.bookmarks, normalizedTarget)
		}
		await this.writeEnvelope(entry.filePath, output)
		for (const collision of collisions) {
			await this.archiveSupersededConfig(collision.filePath)
			this.removeIndexEntry(collision.id)
		}
		if (updateOrder) await this.updateOrderForPathChange(oldAbsolutePath, normalizedTarget, false, entry.metadata.orderIndex)
		return output
	}

	private enqueueRelocation<T>(operation: () => Promise<T>): Promise<T> {
		return this.relocationQueue.run(operation)
	}

	private async recoverPendingRelocations(storageRoot: string, signal?: AbortSignal): Promise<void> {
		throwIfReadCancelled(signal)
		await this.enqueueRelocation(() => recoverScriptRelocations(storageRoot, {
			checkCancelled: () => throwIfReadCancelled(signal),
			pathExists,
			perform: record => this.performFileRename(record, storageRoot),
			reportFailure: (record, error) => {
				logger.error(localize("repository.BookmarkRepository.failedToRecoverAnUnfinishedScriptTransfer", { oldAbsolutePath: record.oldAbsolutePath, error }))
			},
		}))
	}

	private async resolveActiveFileRelocation(
		storageRoot: string,
		activeAbsolutePath: string,
		signal?: AbortSignal,
		availabilityCache?: Map<string, Promise<boolean>>,
	): Promise<void> {
		throwIfReadCancelled(signal)
		if (this.entriesAtAbsolutePath(activeAbsolutePath).length > 0) return
		const activeCandidate = await this.sourceCandidateIndex([activeAbsolutePath], signal)
		if (activeCandidate.all.length === 0) return
		const workspace = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(activeAbsolutePath))
		let scopeCandidates: SourceCandidateIndex | undefined
		const matches: Array<{ entry: ScriptIndexEntry, data: BookmarkFileEnvelope }> = []
		for (const entry of this.scriptIndex.values()) {
			throwIfReadCancelled(signal)
			// missingSince 只说明旧路径暂时找不到，不等于用户删除了这份书签配置。
			// 外部移动常被拆成删除和创建，所以这些墓碑仍要用 inode、指纹和内容参与新文件匹配。
			if (await this.originalPathIsAvailable(entry, availabilityCache)) continue
			throwIfReadCancelled(signal)
			try {
				const data = (await this.readBookmarkFile(entry.filePath)).data
				throwIfReadCancelled(signal)
				const fileNode = this.createFileNode(data, entry.metadata.path)
				if (!fileNode) continue
				if (!await this.findRelocatedSource(fileNode, data, activeCandidate, signal)) continue
				scopeCandidates ??= await this.sourceCandidates(workspace?.uri.fsPath ?? path.dirname(activeAbsolutePath), signal)
				const target = await this.findRelocatedSource(fileNode, data, scopeCandidates, signal)
				if (target && this.pathsReferToSameFile(target, activeAbsolutePath)) {
					matches.push({ entry, data })
				}
			} catch (error) {
				if (isBookmarkReadCancelled(error)) throw error
				logger.error(localize("repository.BookmarkRepository.failedToInspectAScriptBindingAcrossStorageModes", { filePath: entry.filePath, error }))
			}
		}
		if (matches.length === 0) return
		const selected = matches[0]
		if (matches.length > 1) {
			void vscode.window.showWarningMessage(localize("repository.BookmarkRepository.foundBookmarkConfigurationsThatMayBelongToAutomaticRecovery", { matchesCount: matches.length, fileName: path.basename(activeAbsolutePath) }))
			return
		}
		throwIfReadCancelled(signal)
		const workspaceRelocation = await this.tryRelocateWorkspaceRoot(
			storageRoot,
			selected.entry,
			activeAbsolutePath,
			signal,
		)
		if (workspaceRelocation) {
			throwIfReadCancelled(signal)
			vscode.window.showInformationMessage(localize("repository.BookmarkRepository.automaticallyRestoredBookmarkBindingsForScriptsInTheRenamed", { scriptCount: workspaceRelocation.scriptCount, formatBookmarkLevelSummary: formatBookmarkLevelSummary(workspaceRelocation.bookmarkSummary), fileName: path.basename(activeAbsolutePath) }))
			return
		}
		const standaloneRelocated = await this.tryRelocateStandaloneDirectory(
			selected.entry,
			activeAbsolutePath,
			signal,
		)
		if (standaloneRelocated) {
			throwIfReadCancelled(signal)
			vscode.window.showInformationMessage(localize("repository.BookmarkRepository.automaticallyRestoredBookmarkBindingsForScriptsInTheMoved", { scriptCount: standaloneRelocated.scriptCount, formatBookmarkLevelSummary: formatBookmarkLevelSummary(standaloneRelocated.bookmarkSummary) }))
			return
		}
		await this.enqueueRelocation(() => {
			throwIfReadCancelled(signal)
			return this.rebindConfiguration(selected.entry, selected.data, activeAbsolutePath)
		})
		throwIfReadCancelled(signal)
		const fileNode = this.createFileNode(selected.data, activeAbsolutePath)
		const summary = summarizeBookmarkTrees(fileNode?.subs ?? [])
		vscode.window.showInformationMessage(localize("repository.BookmarkRepository.automaticallyRestoredTheScriptBookmarkBindingForRestored", { fileName: path.basename(activeAbsolutePath), formatBookmarkLevelSummary: formatBookmarkLevelSummary(summary) }))
		await this.ensureIndex(storageRoot, signal)
	}

	private async tryRelocateStandaloneDirectory(
		matchedEntry: ScriptIndexEntry,
		activeAbsolutePath: string,
		signal?: AbortSignal,
	): Promise<RelocatedBookmarkSummary | undefined> {
		throwIfReadCancelled(signal)
		if (vscode.workspace.getWorkspaceFolder(vscode.Uri.file(activeAbsolutePath))) return undefined
		const oldRoot = path.dirname(matchedEntry.metadata.path)
		const newRoot = path.dirname(activeAbsolutePath)
		if (absolutePathKey(oldRoot) === absolutePathKey(newRoot) || await pathExists(oldRoot)) return undefined

		const mapped: Array<{
			entry: ScriptIndexEntry
			data: BookmarkFileEnvelope
			target: string
		}> = []
		for (const entry of this.scriptIndex.values()) {
			throwIfReadCancelled(signal)
			if (!isSameOrDescendantAbsolutePath(entry.metadata.path, oldRoot)
				|| await this.originalPathIsAvailable(entry)) continue
			const relative = path.relative(oldRoot, entry.metadata.path)
			if (relative.startsWith('..') || path.isAbsolute(relative)) continue
			const target = normalizedAbsolutePath(path.join(newRoot, relative))
			if (this.entriesAtAbsolutePath(target).some(existing => existing.id !== entry.id)) continue
			try {
				const data = (await this.readBookmarkFile(entry.filePath)).data
				const fileNode = this.createFileNode(data, entry.metadata.path)
				if (!fileNode) continue
				const candidate = await this.sourceCandidateIndex([target], signal)
				const relocated = await this.findRelocatedSource(fileNode, data, candidate, signal)
				if (relocated && absolutePathKey(relocated) === absolutePathKey(target)) {
					mapped.push({ entry, data, target })
				}
			} catch (error) {
				if (isBookmarkReadCancelled(error)) throw error
				logger.error(localize("repository.BookmarkRepository.failedToInspectStandaloneFolderMoveRecovery", { path: entry.metadata.path, error }))
			}
		}
		if (!mapped.some(item => item.entry.id === matchedEntry.id)) return undefined
		const bookmarkSummary = mergeBookmarkLevelSummaries(...mapped.map(item => {
			const fileNode = this.createFileNode(item.data, item.entry.metadata.path)
			return summarizeBookmarkTrees(fileNode?.subs ?? [])
		}))
		await this.enqueueRelocation(async () => {
			for (const item of mapped) await this.rebindConfiguration(item.entry, item.data, item.target)
		})
		return { scriptCount: mapped.length, bookmarkSummary }
	}

	private async tryRelocateWorkspaceRoot(
		storageRoot: string,
		matchedEntry: ScriptIndexEntry,
		activeAbsolutePath: string,
		signal?: AbortSignal,
	): Promise<RelocatedBookmarkSummary | undefined> {
		throwIfReadCancelled(signal)
		const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(activeAbsolutePath))
		if (!workspaceFolder) return undefined
		const newRoot = normalizedAbsolutePath(workspaceFolder.uri.fsPath)
		const relativePath = path.relative(newRoot, activeAbsolutePath)
		if (relativePath === '' || relativePath.startsWith('..') || path.isAbsolute(relativePath)) return undefined
		const segments = relativePath.split(path.sep).filter(Boolean)
		let oldRoot = normalizedAbsolutePath(matchedEntry.metadata.path)
		for (let index = 0; index < segments.length; index++) oldRoot = path.dirname(oldRoot)
		if (absolutePathKey(path.resolve(oldRoot, relativePath)) !== absolutePathKey(matchedEntry.metadata.path)
			|| absolutePathKey(oldRoot) === absolutePathKey(newRoot)
			|| await pathExists(oldRoot)) return undefined
		throwIfReadCancelled(signal)
		const affected = this.scriptIndex.values().filter(entry =>
			isSameOrDescendantAbsolutePath(entry.metadata.path, oldRoot))
		if (affected.length === 0) return undefined
		const oldScope = fileUtils.getWorkspaceBookmarkFolder(oldRoot, storageRoot)
		const newScope = fileUtils.getWorkspaceBookmarkFolder(newRoot, storageRoot)
		if (!oldScope || !newScope) return undefined
		const summaries: BookmarkLevelSummary[] = []
		const plan = planScriptRelocation(affected, oldRoot, newRoot, true)
		const candidates = await this.sourceCandidateIndex(plan.map(item => item.targetPath), signal)
		for (const { entry, targetPath } of plan) {
			throwIfReadCancelled(signal)
			const data = (await this.readBookmarkFile(entry.filePath)).data
			const fileNode = this.createFileNode(data, entry.metadata.path)
			if (!fileNode || this.entriesAtAbsolutePath(targetPath).some(existing => existing.id !== entry.id)) return undefined
			const target = await this.findRelocatedSource(fileNode, data, candidates, signal)
			if (!target || !this.pathsReferToSameFile(target, targetPath)) return undefined
			summaries.push(summarizeBookmarkTrees(fileNode.subs))
		}

		await this.enqueueRelocation(async () => {
			throwIfReadCancelled(signal)
			await executeScriptRelocation(storageRoot, {
				oldAbsolutePath: oldRoot,
				newAbsolutePath: newRoot,
				oldBookmarkFolder: oldScope,
				newBookmarkFolder: newScope,
				oldBookmarkPath: '',
				newBookmarkPath: '',
			}, record => this.performFileRename(record, storageRoot))
		})
		return {
			scriptCount: affected.length,
			bookmarkSummary: mergeBookmarkLevelSummaries(...summaries),
		}
	}

	async readBookmarksFromFile(
		activePaths: string[] = [],
		configFileNames?: readonly string[],
		signal?: AbortSignal,
	): Promise<Bookmark[]> {
		try {
			throwIfReadCancelled(signal)
			const storageRoot = this.storageRoot()
			if (!storageRoot) return []
			await this.recoverPendingRelocations(storageRoot, signal)
			if (configFileNames) await this.refreshIndexFiles(storageRoot, configFileNames, signal)
			else await this.ensureIndex(storageRoot, signal)

			const activeAbsolutePath = activePaths[0] ? normalizedAbsolutePath(activePaths[0]) : undefined
			const activeUri = activeAbsolutePath ? vscode.Uri.file(activeAbsolutePath) : undefined
			const workspaceFolder = activeUri
				? vscode.workspace.getWorkspaceFolder(activeUri)
				: vscode.workspace.workspaceFolders?.[0]
			const availabilityCache = new Map<string, Promise<boolean>>()
			// 根目录整体移动时，旧顺序表一次携带了全部子项关系。先恢复这项聚合信息，
			// 再做逐文件指纹匹配；反过来会按扫描先后追加脚本，打乱用户保存的排列。
			if (activeAbsolutePath) await this.resolveActiveFileRelocation(storageRoot, activeAbsolutePath, signal, availabilityCache)
			let ambiguousRelocationTargets = new Set<string>()
			let workspaceCandidates: SourceCandidateIndex | undefined
			if (!configFileNames && workspaceFolder) {
				const reconciliation = await this.reconcileMissingEntriesInWorkspace(workspaceFolder.uri.fsPath, signal, availabilityCache)
				ambiguousRelocationTargets = reconciliation.ambiguousTargets
				workspaceCandidates = reconciliation.candidates
			}
			throwIfReadCancelled(signal)
			const requestedIds = configFileNames
				? new Set(configFileNames.map(name => path.basename(name, path.extname(name))).filter(isScriptId))
				: undefined
			const bookmarks: Bookmark[] = []

			for (const entry of this.scriptIndex.values()) {
				throwIfReadCancelled(signal)
				if (requestedIds && !requestedIds.has(entry.id)) continue
				if (workspaceFolder) {
					if (!isSameOrDescendantAbsolutePath(entry.metadata.path, workspaceFolder.uri.fsPath)) continue
				} else if (!activeAbsolutePath || absolutePathKey(entry.metadata.path) !== absolutePathKey(activeAbsolutePath)) {
					continue
				}

				try {
					let data = (await this.readBookmarkFile(entry.filePath)).data
					throwIfReadCancelled(signal)
					let currentEntry = entry
					let tombstonePathMismatch = false
					let relocatedPath: string | undefined
					let relocationApplied = false
					if (entry.metadata.missingSince !== undefined && await pathExists(entry.metadata.path)) {
						const currentFingerprint = await fingerprintSourceFile(entry.metadata.path)
						throwIfReadCancelled(signal)
						if (!entry.metadata.fingerprint || currentFingerprint?.sha256 !== entry.metadata.fingerprint.sha256) {
							tombstonePathMismatch = true
						} else {
							data = await this.enqueueRelocation(() => {
								throwIfReadCancelled(signal)
								return this.rebindConfiguration(entry, data, entry.metadata.path)
							})
							throwIfReadCancelled(signal)
							currentEntry = this.scriptIndex.get(entry.id) ?? entry
							relocationApplied = true
						}
					}
					const originalAvailable = relocationApplied
						? true
						: await this.originalPathIsAvailable(entry, availabilityCache)
					let skippedAmbiguousRelocation = false
					if ((!originalAvailable || tombstonePathMismatch) && workspaceFolder) {
						workspaceCandidates ??= await this.sourceCandidates(workspaceFolder.uri.fsPath, signal)
						const storageNode = this.createFileNode(data, entry.metadata.path)
						const possible = storageNode
							? await this.findRelocatedSource(storageNode, data, workspaceCandidates, signal)
							: undefined
						if (possible && ambiguousRelocationTargets.has(absolutePathKey(possible))) {
							skippedAmbiguousRelocation = true
						} else {
							relocatedPath = possible
							if (relocatedPath && !this.entriesAtAbsolutePath(relocatedPath).some(existing => existing.id !== entry.id)) {
								data = await this.enqueueRelocation(() => {
									throwIfReadCancelled(signal)
									return this.rebindConfiguration(entry, data, relocatedPath!)
								})
								throwIfReadCancelled(signal)
								currentEntry = this.scriptIndex.get(entry.id) ?? entry
								relocationApplied = true
							}
						}
					}
					if (skippedAmbiguousRelocation) continue
					if (relocatedPath && this.entriesAtAbsolutePath(relocatedPath).some(existing => existing.id !== entry.id)) continue
					const samePathTarget = !workspaceFolder && activeAbsolutePath
						? activeAbsolutePath
						: entry.metadata.path
					if (!relocationApplied && (!originalAvailable || tombstonePathMismatch) && await pathExists(samePathTarget)) {
						const storageNode = this.createFileNode(data, entry.metadata.path)
						if (storageNode) {
							const samePathCandidates = workspaceCandidates ?? await this.sourceCandidateIndex([samePathTarget], signal)
							const verified = await verifySamePathSource(
								storageNode,
								scriptMetadata(data)?.fingerprint,
								samePathTarget,
								samePathCandidates,
								entry.metadata.missingSince === undefined,
								() => throwIfReadCancelled(signal),
							)
							if (verified) {
								data = await this.enqueueRelocation(() => {
									throwIfReadCancelled(signal)
									return this.rebindConfiguration(entry, data, samePathTarget)
								})
								throwIfReadCancelled(signal)
								currentEntry = this.scriptIndex.get(entry.id) ?? entry
								relocationApplied = true
							}
						}
					}
					if (!relocationApplied && (tombstonePathMismatch
						|| (!originalAvailable && await pathExists(samePathTarget)))) continue
					const displayPathSource = !workspaceFolder && activeAbsolutePath
						? activeAbsolutePath
						: currentEntry.metadata.path
					const display = this.displayPath(displayPathSource, activeUri ?? workspaceFolder?.uri)
					const fileNode = this.createFileNode(data, display)
					if (fileNode) {
						bookmarks.push(fileNode)
						if (relocatedPath && relocationApplied) {
							const summary = summarizeBookmarkTrees(fileNode.subs)
							vscode.window.showInformationMessage(localize("repository.BookmarkRepository.automaticallyReconnectedScriptBookmarksForRestored", { fileName: path.basename(relocatedPath), formatBookmarkLevelSummary: formatBookmarkLevelSummary(summary) }))
						}
					}
				} catch (error) {
					if (isBookmarkReadCancelled(error)) throw error
					logger.error(localize("repository.BookmarkRepository.skippedAnUnreadableScriptBookmarkConfiguration", { filePath: entry.filePath, error }))
				}
			}
			return bookmarks
		} catch (error) {
			if (isBookmarkReadCancelled(error)) {
				// 取消发生时，共享索引可能已经写入了一部分增量结果。把缓存标成需要重建，
				// 下一次有效读取就会从磁盘重做完整快照，而不是沿用半更新状态。
				this.indexReady = false
				return []
			}
			logger.error(localize("repository.BookmarkRepository.unableToReadTheBookmarkConfigurationFile"))
			logger.error(error)
			return []
		}
	}

	async saveBookmarksToFile(
		bookmarks: BookmarkSet,
		activePaths: string[] = [],
		storageRootOverride?: string,
		dirtyPaths?: readonly string[],
	): Promise<boolean> {
		return this.enqueueRelocation(() => this.saveBookmarksSnapshot(bookmarks, activePaths, storageRootOverride, dirtyPaths))
	}

	async deleteBookmarkConfigurationFiles(
		requests: readonly BookmarkConfigurationDeleteRequest[],
	): Promise<BookmarkConfigurationDeletionResult> {
		return this.enqueueRelocation(async () => {
			const storageRoot = this.storageRoot()
			if (!storageRoot) throw new Error(localize("repository.BookmarkRepository.theBookmarkStorageFolderIsNotConfigured"))
			const result = await removeBookmarkConfigurationFiles(storageRoot, requests, {
				deleteFile: filePath => this.deleteFile(filePath),
			})
			for (const entry of result.deletedEntries) {
				if (entry.role !== 'primary' || !entry.scriptId) continue
				this.removeIndexEntry(entry.scriptId)
				if (entry.scriptPath) {
					try {
						await this.removeOrderPath(entry.scriptPath)
					} catch (error) {
						logger.error(localize("repository.BookmarkRepository.failedToCleanTheWorkspaceOrderAfterDeletingA", { scriptPath: entry.scriptPath, error }))
					}
				}
			}
			if (result.deletedFiles > 0) this.indexReady = false
			return result
		})
	}

	private async saveBookmarksSnapshot(
		bookmarks: BookmarkSet,
		activePaths: string[],
		storageRootOverride?: string,
		dirtyPaths?: readonly string[],
	): Promise<boolean> {
		try {
			const storageRoot = this.storageRoot(storageRootOverride)
			if (!storageRoot) return false
			await this.ensureIndex(storageRoot)
			const scriptFolder = this.scriptFolder(storageRoot)
			const scopeUri = activePaths[0] ? vscode.Uri.file(activePaths[0]) : undefined
			const workspaceFolder = scopeUri ? vscode.workspace.getWorkspaceFolder(scopeUri) : undefined
			const activeAbsoluteKeys = new Set(activePaths.map(absolutePathKey))
			const dirtyAbsolutePaths = dirtyPaths?.map(normalizedAbsolutePath)
			const isDirty = (absolutePath: string): boolean => !dirtyAbsolutePaths
				|| dirtyAbsolutePaths.some(dirty => isSameOrDescendantAbsolutePath(absolutePath, dirty)
					|| isSameOrDescendantAbsolutePath(dirty, absolutePath))
			const inScope = (absolutePath: string): boolean => workspaceFolder
				? isSameOrDescendantAbsolutePath(absolutePath, workspaceFolder.uri.fsPath)
				: activeAbsoluteKeys.size === 0 || activeAbsoluteKeys.has(absolutePathKey(absolutePath))

			const desiredIds = new Set<string>()
			for (const projection of projectBookmarksByOwner(bookmarks)) {
				const absolutePath = projection.fileNode
					? this.absolutePathForFileNode(projection.fileNode, scopeUri)
					: normalizedAbsolutePath(fileUtils.relativeToAbsolute(projection.path, scopeUri))
				if (!inScope(absolutePath) || !isDirty(absolutePath)
					|| (projection.bookmarks.length === 0 && !projection.fileNode)) continue
				{
					const persistedPath = this.scriptIndex.get(projection.scriptId)?.metadata.path
					if (persistedPath && absolutePathKey(persistedPath) !== absolutePathKey(absolutePath)) {
						// 这份内存快照排队期间，文件系统事件可能已经把脚本绑定迁到新路径。
						// 保存时重新读取仓库绑定，以免迟到的旧快照把已经迁走的路径写回来。
						desiredIds.add(projection.scriptId)
						continue
					}
				}
				const data = await createBookmarkFileEnvelopeFromProjection(
					projection,
					absolutePath,
					this.scriptIndex.get(projection.scriptId)?.metadata,
				)
				const filePath = path.join(scriptFolder, `${data.script.id}.json`)
				await this.writeEnvelope(filePath, data)
				desiredIds.add(data.script.id)
			}

			const removable = this.scriptIndex.values().filter(entry => inScope(entry.metadata.path)
				&& isDirty(entry.metadata.path) && !desiredIds.has(entry.id))
			for (const entry of removable) {
				if (await pathExists(entry.filePath)) await this.deleteFile(entry.filePath)
				this.removeIndexEntry(entry.id)
				await this.removeOrderPath(entry.metadata.path)
			}
			return true
		} catch (error) {
			logger.error(localize("repository.BookmarkRepository.canTSaveBookmarksToFile"))
			logger.error(error)
			return false
		}
	}

	private scopeFolderForPath(absolutePath: string, storageRoot: string): string {
		const uri = vscode.Uri.file(absolutePath)
		return vscode.workspace.getWorkspaceFolder(uri)
			? fileUtils.getGlobalBookmarkFolder(true, uri, storageRoot) ?? storageRoot
			: storageRoot
	}

	async handleFileRename(oldAbsolutePath: string, newAbsolutePath: string): Promise<void> {
		const storageRoot = this.storageRoot()
		if (!storageRoot) return
		const oldFolder = this.scopeFolderForPath(oldAbsolutePath, storageRoot)
		const newFolder = this.scopeFolderForPath(newAbsolutePath, storageRoot)
		const oldInfo = this.scopeOrderInfo(oldAbsolutePath)
		const newInfo = this.scopeOrderInfo(newAbsolutePath)
		await this.enqueueRelocation(async () => {
			await executeScriptRelocation(storageRoot, {
				oldAbsolutePath,
				newAbsolutePath,
				oldBookmarkFolder: oldFolder,
				newBookmarkFolder: newFolder,
				oldBookmarkPath: oldInfo?.bookmarkPath ?? canonicalBookmarkPath(normalizedAbsolutePath(oldAbsolutePath)),
				newBookmarkPath: newInfo?.bookmarkPath ?? canonicalBookmarkPath(normalizedAbsolutePath(newAbsolutePath)),
			}, record => this.performFileRename(record, storageRoot))
		})
	}

	private async performFileRename(record: ScriptRelocationRecord, storageRoot: string): Promise<void> {
		await this.rebuildIndex(storageRoot)
		let destinationIsDirectory: boolean
		try {
			destinationIsDirectory = (await fs.promises.stat(record.newAbsolutePath)).isDirectory()
		} catch {
			destinationIsDirectory = inferDirectoryRelocation(this.scriptIndex.values(), record.oldAbsolutePath)
		}
		const moved = planScriptRelocation(
			this.scriptIndex.values(),
			record.oldAbsolutePath,
			record.newAbsolutePath,
			destinationIsDirectory,
		)
		const updateEachOrder = false
		for (const { entry, targetPath } of moved) {
			const data = (await this.readBookmarkFile(entry.filePath)).data
			await this.rebindConfiguration(entry, data, targetPath, updateEachOrder)
		}
		if (!destinationIsDirectory) await this.reconcileDuplicatePath(record.newAbsolutePath)
		if (destinationIsDirectory) {
			if (!updateEachOrder) await this.workspaceOrders.renameDirectory(record)
		} else {
			await this.workspaceOrders.renameFile(record)
		}
		if (destinationIsDirectory && record.oldBookmarkPath === '' && record.newBookmarkPath === '') {
			await relocateWorkspaceLayoutFile(
				record,
				this.pathsReferToSameFile(record.oldBookmarkFolder, record.newBookmarkFolder),
			)
		}
	}

	private async removeOrderPath(absolutePath: string): Promise<void> {
		const info = this.scopeOrderInfo(absolutePath)
		if (!info) return
		await this.workspaceOrders.removeTree(info.folder, info.bookmarkPath)
	}

	/**
	 * 为刚出现在磁盘上的源文件寻找既有配置。某些文件系统只报告创建，另一些把移动拆成
	 * 删除与创建，因此这里依据索引和指纹自行对账，不能假定 onDidRenameFiles 一定发生。
	 */
	async handleFileAppearance(absolutePath: string): Promise<ScriptRelocationChange[]> {
		return this.enqueueRelocation(() => this.performFileAppearance(absolutePath))
	}

	async handleFileAppearances(absolutePaths: readonly string[]): Promise<ScriptRelocationChange[]> {
		return this.enqueueRelocation(async () => {
			const changes: ScriptRelocationChange[] = []
			const paths = [...new Set(absolutePaths.map(normalizedAbsolutePath))]
				.sort((left, right) => left.length - right.length || left.localeCompare(right))
			for (const sourcePath of paths) {
				try {
					changes.push(...await this.performFileAppearance(sourcePath))
				} catch (error) {
					logger.error(localize("repository.BookmarkRepository.batchBookmarkBindingRecoveryFailed", { sourcePath, error }))
				}
			}
			return changes
		})
	}

	private async performFileAppearance(absolutePath: string): Promise<ScriptRelocationChange[]> {
		const storageRoot = this.storageRoot()
		if (!storageRoot) return []
		const targetPath = normalizedAbsolutePath(absolutePath)
		const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(targetPath))
		if (workspaceFolder) {
			const relativePath = path.relative(workspaceFolder.uri.fsPath, targetPath)
			if (isExcludedSourceRelativePath(relativePath)) return []
		}
		let stat: fs.Stats
		try {
			stat = await fs.promises.stat(targetPath)
		} catch {
			return []
		}
		await this.ensureIndex(storageRoot)
		if (stat.isDirectory()) {
			const previousPaths = new Map(this.scriptIndex.values().map(entry => [entry.id, entry.metadata.path]))
			await this.reconcileMissingEntriesInWorkspace(targetPath)
			return this.scriptIndex.values().flatMap(entry => {
				const oldAbsolutePath = previousPaths.get(entry.id)
				if (!oldAbsolutePath || absolutePathKey(oldAbsolutePath) === absolutePathKey(entry.metadata.path)
					|| !isSameOrDescendantAbsolutePath(entry.metadata.path, targetPath)) return []
				return [{ oldAbsolutePath, newAbsolutePath: entry.metadata.path, scriptId: entry.id }]
			})
		}
		if (!stat.isFile()) return []

		// 大多数创建通知只是已绑定文件被工具原子替换，索引命中即可结束。
		// 只有确认目标尚无绑定时才遍历全部配置，避免每次保存都触发昂贵扫描。
		if (this.entriesAtAbsolutePath(targetPath).length > 0) return []
		const fingerprint = await fingerprintSourceFile(targetPath)
		if (!fingerprint) return []
		const candidateIndex = await this.sourceCandidateIndex([targetPath])
		candidateIndex.fingerprints.set(targetPath, fingerprint)
		let scopeCandidates: SourceCandidateIndex | undefined
		const matches: Array<{ entry: ScriptIndexEntry, data: BookmarkFileEnvelope }> = []
		for (const entry of this.scriptIndex.values()) {
			if (absolutePathKey(entry.metadata.path) === absolutePathKey(targetPath)
				|| await this.originalPathIsAvailable(entry)) continue
			try {
				const data = (await this.readBookmarkFile(entry.filePath)).data
				const fileNode = this.createFileNode(data, entry.metadata.path)
				if (!fileNode) continue
				const relocated = await this.findRelocatedSource(
					fileNode,
					data,
					candidateIndex,
				)
				if (!relocated || absolutePathKey(relocated) !== absolutePathKey(targetPath)) continue
				scopeCandidates ??= await this.sourceCandidates(workspaceFolder?.uri.fsPath ?? path.dirname(targetPath))
				const verifiedTarget = await this.findRelocatedSource(fileNode, data, scopeCandidates)
				if (!verifiedTarget || !this.pathsReferToSameFile(verifiedTarget, targetPath)) continue
				matches.push({ entry, data })
			} catch (error) {
				logger.error(localize("repository.BookmarkRepository.failedToRecoverABookmarkBindingWhenANew", { targetPath, error }))
			}
		}
		if (matches.length !== 1) return []
		const match = matches[0]
		if (this.entriesAtAbsolutePath(targetPath).some(entry => entry.id !== match.entry.id)) return []
		await this.rebindConfiguration(match.entry, match.data, targetPath)
		return [{ oldAbsolutePath: match.entry.metadata.path, newAbsolutePath: targetPath, scriptId: match.entry.id }]
	}

	async handleFileDelete(absolutePath: string): Promise<void> {
		await this.enqueueRelocation(() => this.performFileDelete(absolutePath))
	}

	private async performFileDelete(absolutePath: string): Promise<void> {
		const storageRoot = this.storageRoot()
		if (!storageRoot) return
		await this.rebuildIndex(storageRoot)
		const affected = this.scriptIndex.values().filter(entry =>
			isSameOrDescendantAbsolutePath(entry.metadata.path, absolutePath))
		const orderIndices = new Map<string, number | undefined>(await Promise.all(affected.map(async entry =>
			[entry.id, await this.orderIndexForPath(entry.metadata.path)] as const)))
		for (const entry of affected) {
			const data = (await this.readBookmarkFile(entry.filePath)).data
			data.script.missingSince = Date.now()
			data.script.lastSeenAt = Date.now()
			data.script.orderIndex = orderIndices.get(entry.id) ?? data.script.orderIndex
			await this.writeEnvelope(entry.filePath, data)
		}
		await this.removeOrderPath(absolutePath)
	}

	async importPortableScript(
		portable: PortableScript,
		targetAbsolutePath: string,
		base: PortableScript | undefined,
		previousScriptId: string | undefined,
		previousBookmarkMappings: Readonly<Record<string, string>>,
		mode: PortableImportMode,
	): Promise<PortableScriptImportResult> {
		return this.enqueueRelocation(() => this.performPortableScriptImport(
			portable,
			targetAbsolutePath,
			base,
			previousScriptId,
			previousBookmarkMappings,
			mode,
		))
	}

	private async performPortableScriptImport(
		portable: PortableScript,
		targetAbsolutePath: string,
		base: PortableScript | undefined,
		previousScriptId: string | undefined,
		previousBookmarkMappings: Readonly<Record<string, string>>,
		mode: PortableImportMode,
	): Promise<PortableScriptImportResult> {
		const storageRoot = this.storageRoot()
		if (!storageRoot) throw new Error(localize("repository.BookmarkRepository.theBookmarkStorageFolderIsNotConfigured"))
		await this.ensureIndex(storageRoot)
		const targetPath = normalizedAbsolutePath(targetAbsolutePath)
		const targetFingerprint = await fingerprintSourceFile(targetPath)
		if (!targetFingerprint) throw new Error(localize("repository.BookmarkRepository.unableToReadTheCurrentScriptContent"))
		let existingTarget: ScriptIndexEntry | undefined = this.entriesAtAbsolutePath(targetPath)[0]
		if (!existingTarget && previousScriptId) {
			const previous = this.scriptIndex.get(previousScriptId)
			if (previous && !await this.originalPathIsAvailable(previous)) existingTarget = previous
		}
		let targetId = portable.scriptId
		let existingBookmarks: unknown[] = []
		if (existingTarget) {
			const existingData = (await this.readBookmarkFile(existingTarget.filePath)).data
			targetId = existingTarget.id
			existingBookmarks = existingData.bookmarks
		} else if (this.scriptIndex.has(targetId)) {
			targetId = createScriptId()
		}
		const merged = mergePortableBookmarks(existingBookmarks, portable, base, previousBookmarkMappings, mode)
		let bookmarks = merged.bookmarks
		setSerializedBookmarkPaths(bookmarks, targetPath)
		const output = createScriptEnvelope({
				id: targetId,
				path: targetPath,
				fingerprint: targetFingerprint,
				lastSeenAt: Date.now(),
				presentation: portable.presentation,
			}, bookmarks)
		const display = this.displayPath(targetPath, vscode.Uri.file(targetPath))
		let fileNode = this.createFileNode(output, display, true)
		if (!fileNode) throw new Error(localize("repository.BookmarkRepository.theImportResultContainsNoValidBookmarks"))
		if (typeof vscode.workspace.openTextDocument === 'function') {
			const targetDocument = vscode.workspace.textDocuments.find(document => document.uri.scheme === 'file'
				&& absolutePathKey(document.uri.fsPath) === absolutePathKey(targetPath))
				?? await vscode.workspace.openTextDocument(vscode.Uri.file(targetPath))
			fileUtils.reconcileDocumentBookmarks(allBookmarks(fileNode.subs), targetDocument)
			bookmarks = fileNode.subs.values.map(bookmark => bookmark.toJSON())
			setSerializedBookmarkPaths(bookmarks, targetPath)
			output.bookmarks = bookmarks
		}
		const scriptFolder = this.scriptFolder(storageRoot)
		const outputPath = path.join(scriptFolder, `${targetId}.json`)
		const orderInfo = this.scopeOrderInfo(targetPath)
		const restoreOrder = orderInfo
			? await this.workspaceOrders.captureRollback(orderInfo.folder)
			: async (): Promise<void> => {}
		const previousOutput = await readFileIfExists(outputPath)
		let rolledBack = false
		const restore = async (): Promise<void> => {
			if (rolledBack) return
			rolledBack = true
			if (previousOutput) await atomicWriteFile(outputPath, previousOutput)
			else await fs.promises.rm(outputPath, { force: true })
			await restoreOrder()
			await this.rebuildIndex(storageRoot)
		}
		try {
			await this.writeEnvelope(outputPath, output)
			if (orderInfo) {
				await this.workspaceOrders.append(
					orderInfo.folder,
					orderInfo.bookmarkPath,
					localize("repository.BookmarkRepository.unableToUpdateTheWorkspaceBookmarkOrder"),
				)
			}
		} catch (error) {
			await restore()
			throw error
		}
		fileNode = this.createFileNode(output, display, true)
		if (!fileNode) throw new Error(localize("repository.BookmarkRepository.theImportResultContainsNoValidBookmarks"))
		return {
			fileNode,
			localScriptId: targetId,
			bookmarkMappings: merged.bookmarkMappings,
			added: merged.added,
			updated: merged.updated,
			removed: merged.removed,
			conflicts: merged.conflicts,
			rollback: restore,
		}
	}

	async portableTargetHasBookmarks(targetAbsolutePath: string): Promise<boolean> {
		return this.enqueueRelocation(async () => {
			const storageRoot = this.storageRoot()
			if (!storageRoot) return false
			await this.ensureIndex(storageRoot)
			const target = this.entriesAtAbsolutePath(normalizedAbsolutePath(targetAbsolutePath))[0]
			if (!target) return false
			return (await this.readBookmarkFile(target.filePath)).data.bookmarks.length > 0
		})
	}
}

export const bookmarkRepository = new CodeBookmarksRepository()
