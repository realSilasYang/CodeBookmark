/**
 * 实现删除选中书签、清理失效书签和删除整棵子树，并返回精确的分级统计。
 * 真正修改前由调用方完成确认；工作流负责生成撤销快照、保存受影响文件和刷新视图。
 */
import * as vscode from 'vscode'
import { Bookmark } from '../models/Bookmark'
import { BookmarkSet } from '../models/BookmarkSet'
import { formatBookmarkLevelSummary, summarizeBookmarks, summarizeBookmarkTrees } from '../util/BookmarkStatistics'
import { logger } from '../util/Logger'
import { localize } from '../i18n/Localization'

type BookmarkDeletionUndoAction = 'clearInvalidBookmarks' | 'deleteBookmarks'

export interface BookmarkDeletionWorkflowPort {
	bookmarks(): BookmarkSet
	resolveTargets(bookmark?: Bookmark, selectedBookmarks?: Bookmark[]): Bookmark[]
	findBookmark(bookmark: Bookmark): Bookmark | undefined
	bookmarkContainsCodeMarker(bookmark: Bookmark): boolean
	warnProtectedCodeMarkers(count: number): void
	deleteBookmark(id: string): boolean
	absoluteBookmarkPath(bookmarkPath: string): string
	saveUndoState(action: BookmarkDeletionUndoAction): void
	saveBookmarks(filePaths: string[]): void
	refreshDecoration(): void
	hideFileNode(scriptId: string): void
	commitTopology(): Promise<void>
}

function collectInvalidBookmarks(bookmarks: BookmarkSet): Bookmark[] {
	const invalid: Bookmark[] = []
	for (const bookmark of bookmarks.values) {
		if (bookmark.isBookmarkInvalid) {
			invalid.push(bookmark)
		} else if (bookmark.subs.size > 0) {
			invalid.push(...collectInvalidBookmarks(bookmark.subs))
		}
	}
	return invalid
}

export function hasInvalidBookmarks(bookmarks: BookmarkSet): boolean {
	for (const bookmark of bookmarks.values) {
		if (bookmark.isBookmarkInvalid) return true
		if (bookmark.subs.size > 0 && hasInvalidBookmarks(bookmark.subs)) return true
	}
	return false
}

function moveChildrenToParentWhenDelete(
	bookmark: Bookmark,
	port: BookmarkDeletionWorkflowPort,
): boolean {
	const bookmarks = port.bookmarks()
	const subs = bookmarks.findBookmark(bookmark)?.subs
	const parent = bookmarks.findParentBookmark(bookmark)
	if (!subs) return false
	if (!bookmarks.moveGroupToNode(subs, parent)) return false
	port.deleteBookmark(bookmark.id)
	return true
}

export function runClearInvalidBookmarks(port: BookmarkDeletionWorkflowPort): void {
	const invalidBookmarks = collectInvalidBookmarks(port.bookmarks())
	const deletableBookmarks = invalidBookmarks.filter(bookmark => !port.bookmarkContainsCodeMarker(bookmark))
	const protectedCount = invalidBookmarks.length - deletableBookmarks.length
	if (protectedCount > 0) port.warnProtectedCodeMarkers(protectedCount)
	if (deletableBookmarks.length === 0) return

	const changedPaths = deletableBookmarks.map(bookmark => port.absoluteBookmarkPath(bookmark.path))
	port.saveUndoState('clearInvalidBookmarks')
	for (const bookmark of deletableBookmarks) port.deleteBookmark(bookmark.id)
	port.refreshDecoration()
	port.saveBookmarks(changedPaths)
}

type DeletionMode = 'delete' | 'keepChildren'

async function confirmDeletion(targets: Bookmark[]): Promise<DeletionMode | undefined> {
	const fileCount = summarizeFileNodes(targets)
	const prompt = targets.length > 1
		? localize("providers.BookmarkDeletionWorkflowRunner.itemsAreSelectedIncludingContainersWithChildrenDeletingThe", { targetsCount: targets.length, fileCount })
		: localize("providers.BookmarkDeletionWorkflowRunner.deleteTheCurrentSubtreeItsRegularBookmarksWillBe", { fileCount })
	const choices = [
		{ title: localize("providers.BookmarkDeletionWorkflowRunner.delete"), mode: 'delete' as const },
		{ title: localize("providers.BookmarkDeletionWorkflowRunner.keepChildrenAndDeleteThisItem"), mode: 'keepChildren' as const },
		{ title: localize("providers.BookmarkDeletionWorkflowRunner.cancel"), mode: 'cancel' as const },
	]
	const confirm = await vscode.window.showInformationMessage(prompt, ...choices)
	if (!confirm || confirm.mode === 'cancel') return undefined
	return confirm.mode
}

function summarizeFileNodes(targets: readonly Bookmark[]): number {
	const seen = new Set<Bookmark>()
	const visit = (bookmark: Bookmark): void => {
		if (seen.has(bookmark)) return
		seen.add(bookmark)
		for (const child of bookmark.subs) visit(child)
	}
	for (const target of targets) visit(target)
	return [...seen].filter(bookmark => bookmark.isFile).length
}

function preserveProtectedMarkers(targets: readonly Bookmark[], port: BookmarkDeletionWorkflowPort): void {
	const bookmarks = port.bookmarks()
	const promote = (bookmark: Bookmark, fallbackParent: Bookmark | undefined): void => {
		for (const child of [...bookmark.subs.values]) {
			promote(child, fallbackParent)
			if (child.isCodeMarker) {
				bookmark.subs.fastDelete(child)
				child.subs.clear()
				child.parent = fallbackParent
				if (fallbackParent) fallbackParent.subs.add(child)
				else bookmarks.add(child)
				child.refreshDisplayProps?.()
			}
		}
	}
	for (const target of targets) {
		const parent = target.parent
		if (target.isCodeMarker) {
			const container = parent?.subs ?? bookmarks
			container.fastDelete(target)
			target.parent = parent
			container.add(target)
			target.refreshDisplayProps?.()
			parent?.refreshDisplayProps?.()
			continue
		}
		promote(target, parent)
		parent?.refreshDisplayProps?.()
	}
}

function hideFileNodes(targets: readonly Bookmark[], port: BookmarkDeletionWorkflowPort): void {
	const visit = (bookmark: Bookmark): void => {
		if (bookmark.isFile && bookmark.scriptId) port.hideFileNode(bookmark.scriptId)
		for (const child of bookmark.subs) visit(child)
	}
	for (const target of targets) visit(target)
}

export async function runDeleteBookmarks(
	bookmark: Bookmark | undefined,
	selectedBookmarks: Bookmark[] | undefined,
	port: BookmarkDeletionWorkflowPort,
): Promise<void> {
	const candidateTargets = port.resolveTargets(bookmark, selectedBookmarks)
		.map(target => port.findBookmark(target))
		.filter((target): target is Bookmark => target !== undefined)
	const uniqueTargets = [...new Map(candidateTargets.map(target => [target.id, target])).values()]
	let targets = uniqueTargets.filter(target =>
		!target.isChildOf(new BookmarkSet(uniqueTargets.filter(other => other !== target))),
	)
	if (targets.length === 0) return
	const directlyProtected = targets.filter(target => target.isCodeMarker)
	if (directlyProtected.length > 0) port.warnProtectedCodeMarkers(directlyProtected.length)
	targets = targets.filter(target => !target.isCodeMarker)
	if (targets.length === 0) return

	const hasAnySubs = targets.some(target => target.subs.size > 0)
	let confirmMode: DeletionMode = 'delete'
	if (hasAnySubs) {
		const confirmed = await confirmDeletion(targets)
		if (!confirmed) return
		confirmMode = confirmed
		const refreshedTargets = targets
			.map(target => port.findBookmark(target))
			.filter((target): target is Bookmark => target !== undefined && !target.isCodeMarker)
		targets = refreshedTargets.filter(target =>
			!target.isChildOf(new BookmarkSet(refreshedTargets.filter(other => other !== target))),
		)
		if (targets.length === 0) return
	}

	let hasChanges = false
	const changedPaths = targets.map(target => port.absoluteBookmarkPath(target.path))
	port.saveUndoState('deleteBookmarks')
	if (confirmMode === 'delete') {
		const protectedCount = targets.filter(target => port.bookmarkContainsCodeMarker(target)).length
		if (protectedCount > 0) {
			port.warnProtectedCodeMarkers(protectedCount)
			preserveProtectedMarkers(targets, port)
		}
		hideFileNodes(targets, port)
	}
	const deletedSummary = confirmMode === 'keepChildren'
		? summarizeBookmarks(targets)
		: summarizeBookmarkTrees(targets)
	for (const target of targets) {
		if (target.subs.size > 0 && confirmMode === 'keepChildren') {
			if (target.isFile && target.scriptId) port.hideFileNode(target.scriptId)
			if (moveChildrenToParentWhenDelete(target, port)) hasChanges = true
		} else {
			if (target.isFile && target.scriptId) port.hideFileNode(target.scriptId)
			port.deleteBookmark(target.id)
			hasChanges = true
		}
	}

	if (!hasChanges) return
	port.saveBookmarks(changedPaths)
	await port.commitTopology()
	port.refreshDecoration()
	if (targets.length > 1) {
		const summary = formatBookmarkLevelSummary(deletedSummary)
		logger.showMessage(localize("providers.BookmarkDeletionWorkflowRunner.batchDeletionCompletedDeleted", { summary }))
	}
}
