/**
 * 实现 Ctrl+B 切换、强制添加和强制删除，按光标位置处理当前脚本的手动书签。
 * 自动标记节点不会被普通切换命令误删；实际变化会进入撤销记录并立即刷新视图。
 */
import * as vscode from 'vscode'
import { Bookmark, CursorIndex } from '../models/Bookmark'
import { formatBookmarkLevelSummary, summarizeBookmarks } from '../util/BookmarkStatistics'
import { logger } from '../util/Logger'
import { localize } from '../i18n/Localization'

type ManualBookmarkUndoAction = 'addBookmarks' | 'deleteBookmarks' | 'toggleBookmarks'

export interface ManualBookmarkWorkflowPort {
	showInputBox(options: vscode.InputBoxOptions): Thenable<string | undefined>
	absoluteToRelative(filePath: string): string
	updateBookmarkContextAnchors(bookmark: Bookmark, document: vscode.TextDocument): void
	bookmarksForPath(pathRel: string): Bookmark[]
	findBookmarkById(id: string): Bookmark | undefined
	bookmarkContainsCodeMarker(bookmark: Bookmark): boolean
	warnProtectedCodeMarkers(count: number): void
	deleteBookmark(id: string): boolean
	addBookmark(bookmark: Bookmark): Bookmark | undefined
	saveUndoState(action: ManualBookmarkUndoAction): void
	saveBookmarks(filePaths: string[]): void
	refreshDecoration(): void
	expandPinnedContainer(bookmark: Bookmark): void
	commitTopology?(): Promise<void>
}

function uniqueSelections(selections: readonly vscode.Selection[]): vscode.Selection[] {
	const seenLines = new Set<number>()
	return selections.filter(selection => {
		if (seenLines.has(selection.start.line)) return false
		seenLines.add(selection.start.line)
		return true
	})
}

function safeLineText(document: vscode.TextDocument, line: number): string | undefined {
	if (line < 0) return undefined
	if (typeof document.lineCount === 'number' && line >= document.lineCount) return undefined
	return document.lineAt(line).text
}

function defaultLabel(document: vscode.TextDocument, selection: vscode.Selection, maxLength: number): string {
	const selected = document.getText(selection).split(/\r?\n/, 1)[0].trim()
	const value = selected || safeLineText(document, selection.start.line)?.trim() || localize("providers.ManualBookmarkWorkflowRunner.untitled")
	return value.slice(0, maxLength)
}

function createBookmarkFromDocument(
	document: vscode.TextDocument,
	pathRel: string,
	label: string,
	start: vscode.Position,
	end: vscode.Position,
	port: ManualBookmarkWorkflowPort,
): Bookmark | undefined {
	if (typeof document.lineCount === 'number' && (start.line >= document.lineCount || end.line >= document.lineCount)) {
		return undefined
	}
	const content = start.isEqual(end)
		? (safeLineText(document, start.line) ?? '')
		: document.getText(new vscode.Range(start, end))
	const bookmark = new Bookmark({
		path: pathRel,
		label,
		content,
		start: CursorIndex.from(start),
		end: CursorIndex.from(end),
	})
	port.updateBookmarkContextAnchors(bookmark, document)
	return bookmark
}

async function prepareBookmarks(
	editor: vscode.TextEditor,
	selections: readonly vscode.Selection[],
	port: ManualBookmarkWorkflowPort,
): Promise<Bookmark[] | undefined> {
	const deduplicated = uniqueSelections(selections)
	if (deduplicated.length === 0) return []
	const pathRel = port.absoluteToRelative(editor.document.uri.fsPath)

	if (deduplicated.length === 1) {
		const selection = deduplicated[0]
		const label = await port.showInputBox({
			prompt: localize("providers.ManualBookmarkWorkflowRunner.enterABookmarkLabel"),
			value: defaultLabel(editor.document, selection, 80),
		})
		if (label === undefined) return undefined
		if (label.trim() === '') {
			logger.showWarningMessage(localize("providers.ManualBookmarkWorkflowRunner.theLabelCannotBeEmpty"))
			return undefined
		}
		const created = createBookmarkFromDocument(
			editor.document,
			pathRel,
			label,
			selection.start,
			selection.end,
			port,
		)
		return created ? [created] : []
	}

	const defaultLabels = deduplicated.map(selection => defaultLabel(editor.document, selection, 30))
	const labelString = await port.showInputBox({
		prompt: localize("providers.ManualBookmarkWorkflowRunner.enterBookmarkLabelsSeparatedBy", { deduplicatedCount: deduplicated.length }),
		value: defaultLabels.join(' │ '),
	})
	if (labelString === undefined) return undefined
	const labels = labelString.split('│').map(label => label.trim())
	return deduplicated
		.map((selection, index) => createBookmarkFromDocument(
			editor.document,
			pathRel,
			labels[index] || defaultLabels[index],
			selection.start,
			selection.end,
			port,
		))
		.filter((bookmark): bookmark is Bookmark => bookmark !== undefined)
}

function addPreparedBookmarks(
	bookmarks: readonly Bookmark[],
	port: ManualBookmarkWorkflowPort,
): Bookmark | undefined {
	let pinnedContainer: Bookmark | undefined
	for (const bookmark of bookmarks) pinnedContainer = port.addBookmark(bookmark) ?? pinnedContainer
	return pinnedContainer
}

function bookmarkIdsByLine(editor: vscode.TextEditor, port: ManualBookmarkWorkflowPort): Map<number, string[]> {
	const bookmarkPath = port.absoluteToRelative(editor.document.uri.fsPath)
	const lines = new Map<number, string[]>()
	for (const bookmark of port.bookmarksForPath(bookmarkPath)) {
		const ids = lines.get(bookmark.start.line)
		if (ids) ids.push(bookmark.id)
		else lines.set(bookmark.start.line, [bookmark.id])
	}
	return lines
}

export async function runForceAddBookmark(
	editor: vscode.TextEditor,
	port: ManualBookmarkWorkflowPort,
): Promise<void> {
	const bookmarks = await prepareBookmarks(editor, editor.selections, port)
	if (!bookmarks || bookmarks.length === 0) return
	port.saveUndoState('addBookmarks')
	const pinnedContainer = addPreparedBookmarks(bookmarks, port)
	if (pinnedContainer) port.expandPinnedContainer(pinnedContainer)
	port.saveBookmarks([editor.document.uri.fsPath])
	if (pinnedContainer) await port.commitTopology?.()
	port.refreshDecoration()
	if (bookmarks.length > 1) {
		const summary = formatBookmarkLevelSummary(summarizeBookmarks(bookmarks))
		logger.showMessage(localize("providers.ManualBookmarkWorkflowRunner.batchAddCompletedAdded", { summary }))
	}
}

export async function runForceDeleteBookmark(
	editor: vscode.TextEditor,
	port: ManualBookmarkWorkflowPort,
): Promise<void> {
	const processedLines = new Set<number>()
	let protectedCount = 0
	let hasChange = false
	const lines = bookmarkIdsByLine(editor, port)

	for (const selection of editor.selections) {
		const lineNumber = selection.start.line
		if (processedLines.has(lineNumber)) continue
		processedLines.add(lineNumber)
		const bookmarkIds = lines.get(lineNumber)
		if (!bookmarkIds) continue
		for (const id of bookmarkIds) {
			const bookmark = port.findBookmarkById(id)
			if (!bookmark) continue
			if (port.bookmarkContainsCodeMarker(bookmark)) {
				protectedCount++
				continue
			}
			if (!hasChange) port.saveUndoState('deleteBookmarks')
			if (port.deleteBookmark(id)) hasChange = true
		}
	}
	if (protectedCount > 0) port.warnProtectedCodeMarkers(protectedCount)

	if (hasChange) {
		port.saveBookmarks([editor.document.uri.fsPath])
		port.refreshDecoration()
	}
}

export async function runToggleBookmark(
	editor: vscode.TextEditor,
	port: ManualBookmarkWorkflowPort,
): Promise<void> {
	const lines = bookmarkIdsByLine(editor, port)
	const idsToDelete = new Set<string>()
	const selectionsToAdd: vscode.Selection[] = []

	for (const selection of uniqueSelections(editor.selections)) {
		const bookmarkIds = lines.get(selection.start.line)
		if (bookmarkIds) {
			for (const id of bookmarkIds) idsToDelete.add(id)
		} else {
			selectionsToAdd.push(selection)
		}
	}
	let protectedCount = 0
	for (const id of idsToDelete) {
		const bookmark = port.findBookmarkById(id)
		if (bookmark && port.bookmarkContainsCodeMarker(bookmark)) {
			idsToDelete.delete(id)
			protectedCount++
		}
	}
	if (protectedCount > 0) port.warnProtectedCodeMarkers(protectedCount)

	const bookmarksToAdd = selectionsToAdd.length > 0
		? await prepareBookmarks(editor, selectionsToAdd, port)
		: []
	if (bookmarksToAdd === undefined) return
	if (idsToDelete.size === 0 && bookmarksToAdd.length === 0) return

	port.saveUndoState(idsToDelete.size > 0 && bookmarksToAdd.length > 0
		? 'toggleBookmarks'
		: idsToDelete.size > 0 ? 'deleteBookmarks' : 'addBookmarks')
	for (const id of idsToDelete) port.deleteBookmark(id)
	const pinnedContainer = addPreparedBookmarks(bookmarksToAdd, port)
	if (pinnedContainer) port.expandPinnedContainer(pinnedContainer)
	port.saveBookmarks([editor.document.uri.fsPath])
	if (pinnedContainer) await port.commitTopology?.()
	port.refreshDecoration()
}
