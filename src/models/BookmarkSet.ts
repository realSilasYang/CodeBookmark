/**
 * 维护当前作用域的书签根节点集合，封装查找、插入、删除、排序和路径更新。
 * 集合负责保持父子引用与树顺序一致，调用方不需要直接拼接可变数组。
 */
import { logger } from '../util/Logger';
import { localize } from '../i18n/Localization'
import type { Bookmark } from './Bookmark';
import path = require('path')
import * as vscode from 'vscode'
import { bookmarkPathKey, isSameOrDescendantBookmarkPath, renamedBookmarkPath } from '../util/BookmarkPath'
import { createBookmarkId } from '../util/ScriptIdentity'

export class BookmarkSet {
	public values: Array<Bookmark> = new Array<Bookmark>()

	constructor(bms?: Bookmark[]) {
		this.addAll(bms ?? [])
	}

	public has(value: Bookmark): boolean {
		for (const bm of this.values) {
			if (bm.equals(value)) {
				return true
			}
		}
		return false
	}

	public add(value: Bookmark): boolean {
		if (this.has(value)) {
			return false
		} else {
			this.values.push(value)
			return true
		}
	}

	public delete(index: number): void {
		this.values.splice(index, 1)
	}

	public insert(index: number, value: Bookmark): void {
		this.values.splice(index, 0, value)
	}

	public indexOf(value: Bookmark): number {
		for (let i = 0; i < this.values.length; i++) {
			if (this.values[i].equals(value)) {
				return i
			}
		}
		return -1
	}

	public addAll(value: BookmarkSet | Array<Bookmark> | undefined) {
		if (value === undefined) {
			return
		}
		for (const i of value) {
			this.add(i)
		}
	}

	public clear(): void {
		this.values = []
	}

	public [Symbol.iterator](): IterableIterator<Bookmark> {
		return this.values[Symbol.iterator]()
	}


	public get size(): number {
		return this.values.length
	}

	public fastDelete(bookmark: Bookmark) {
		for (let i = 0; i < this.values.length; i++) {
			if (this.values[i].equals(bookmark)) {
				this.delete(i)
				return
			}
		}
	}

	public deleteBookmark(id: string): boolean {
		for (let i = 0; i < this.values.length; i++) {
			if (this.values[i].id === id) {
				this.delete(i)
				return true
			}
			if (this.values[i].subs.size > 0 && this.values[i].subs.deleteBookmark(id)) {
				this.values[i].refreshDisplayProps()
				return true
			}
		}
		return false
	}

	public findBookmark(bookmark: Bookmark): Bookmark | undefined {
		for (const i of this.values) {
			if (i.equals(bookmark)) {
				return i
			}
			if (i.subs.size > 0) {
				const sub = i.subs.findBookmark(bookmark)
				if (sub !== undefined) {
					return sub
				}
			}
		}
		return undefined
	}

	public findParentBookmark(bookmark: Bookmark): Bookmark | undefined {
		for (const i of this.values) {
			if (i.subs.size > 0) {
				for (const child of i.subs.values) {
					if (child.equals(bookmark)) {
						return i
					}
				}
				const p = i.subs.findParentBookmark(bookmark)
				if (p !== undefined) {
					return p
				}
			}
		}
		return undefined
	}

	moveGroupToNode(group: BookmarkSet, target: Bookmark | undefined): boolean {
		const isChild = target?.isChildOf(group)
		if (isChild) {
			logger.showWarningMessage(localize("models.BookmarkSet.aParentBookmarkCannotBeMovedIntoOneOf"))
			return false
		}
		const items = [...group]
		if (items.length === 0 || (target && items.some(item => item.equals(target)))) return false
		if (items.some(item => this.containerOf(item) === undefined)) return false
		const before = this.orderSignature()
		const previousParents = new Set(items.map(item => item.parent).filter((parent): parent is Bookmark => parent !== undefined))

		for (const item of items) this.containerOf(item)?.fastDelete(item)
		for (const item of items) {
			item.parent = target
			if (target) target.subs.add(item)
			else this.add(item)
		}

		for (const parent of previousParents) {
			parent.refreshDisplayProps()
		}
		target?.refreshDisplayProps()
		return before !== this.orderSignature()
	}

	changeIndexNode(group: BookmarkSet, target: Bookmark | undefined): boolean {
		const isChild = target?.isChildOf(group)
		if (isChild) {
			logger.showWarningMessage(localize("models.BookmarkSet.aParentBookmarkCannotBeMovedBeforeOneOf"))
			return false
		}
		if (!target) return false
		const targetContainer = this.containerOf(target)
		const items = [...group]
		if (!targetContainer || items.length === 0 || items.some(item => item.equals(target))) return false
		if (items.some(item => this.containerOf(item) === undefined)) return false
		const before = this.orderSignature()
		const previousParents = new Set(items.map(item => item.parent).filter((parent): parent is Bookmark => parent !== undefined))

		for (const item of items) this.containerOf(item)?.fastDelete(item)
		const targetIndex = targetContainer.indexOf(target)
		if (targetIndex < 0) return false
		for (let offset = 0; offset < items.length; offset++) {
			const item = items[offset]
			item.parent = target.parent
			targetContainer.insert(targetIndex + offset, item)
		}
		for (const parent of previousParents) parent.refreshDisplayProps()
		target.parent?.refreshDisplayProps()
		return before !== this.orderSignature()
	}

	private containerOf(bookmark: Bookmark): BookmarkSet | undefined {
		if (this.indexOf(bookmark) >= 0) return this
		const parent = bookmark.parent
		if (parent && parent.subs.indexOf(bookmark) >= 0) return parent.subs
		return undefined
	}

	private orderSignature(): string {
		const visit = (set: BookmarkSet): unknown[] => set.values.map(bookmark => [bookmark.id, visit(bookmark.subs)])
		return JSON.stringify(visit(this))
	}

	containsPath(targetPath: string): boolean {
		for (const bookmark of this.values) {
			if (isSameOrDescendantBookmarkPath(bookmark.path, targetPath)) return true
			if (bookmark.subs.size > 0 && bookmark.subs.containsPath(targetPath)) return true
		}
		return false
	}

	renamePath(oldPath: string, newPath: string) {
		for (const vi of this.values) {
			let updated = false
			if (isSameOrDescendantBookmarkPath(vi.path, oldPath)) {
				const fsPath = renamedBookmarkPath(vi.path, oldPath, newPath)
				vi.path = fsPath
				updated = true
				if (vi.isFile) {
					if (!vi.fileLabelCustomized) vi.label = path.basename(fsPath)
					vi.resourceUri = undefined
				}
			}
			if (vi.subs.size > 0) {
				vi.subs.renamePath(oldPath, newPath)
			}
			if (updated) vi.refreshDisplayProps?.()
		}
	}

	mergeFileNodesAtPath(targetPath: string, preferredScriptId?: string): Bookmark | undefined {
		const targetKey = bookmarkPathKey(targetPath)
		const matching = this.values.filter(bookmark => bookmark.isFile && bookmarkPathKey(bookmark.path) === targetKey)
		if (matching.length === 0) return undefined
		const primary = matching.find(bookmark => bookmark.scriptId === preferredScriptId) ?? matching[0]
		const existingIds = new Map<string, Bookmark>()
		const registerIds = (bookmark: Bookmark): void => {
			existingIds.set(bookmark.id, bookmark)
			for (const child of bookmark.subs) registerIds(child)
		}
		for (const bookmark of primary.subs.values) registerIds(bookmark)
		const rewriteIds = (bookmark: Bookmark): void => {
			do {
				bookmark.id = createBookmarkId()
			} while (existingIds.has(bookmark.id))
			for (const child of bookmark.subs) rewriteIds(child)
		}
		const refreshSubtree = (bookmark: Bookmark): void => {
			bookmark.refreshDisplayProps?.()
			for (const child of bookmark.subs) refreshSubtree(child)
		}
		for (const duplicate of matching) {
			if (duplicate === primary) continue
			for (const bookmark of duplicate.subs.values) {
				const existing = existingIds.get(bookmark.id)
				if (existing && JSON.stringify(existing.toJSON()) === JSON.stringify(bookmark.toJSON())) continue
				const hasCollision = (node: Bookmark): boolean => existingIds.has(node.id)
					|| node.subs.values.some(hasCollision)
				if (hasCollision(bookmark)) rewriteIds(bookmark)
				bookmark.parent = primary
				primary.subs.add(bookmark)
				registerIds(bookmark)
				refreshSubtree(bookmark)
			}
			const duplicateIndex = this.indexOf(duplicate)
			if (duplicateIndex >= 0) this.delete(duplicateIndex)
		}
		let minCreatedAt = primary.createdAt
		for (const bookmark of primary.subs.values) {
			if (bookmark.createdAt < minCreatedAt) minCreatedAt = bookmark.createdAt
		}
		primary.createdAt = minCreatedAt
		primary.refreshDisplayProps?.()
		return primary
	}

	mergeDuplicateFileNodes(preferredScriptIds: Set<string> = new Set()): void {
		const byPathKey = new Map<string, Bookmark[]>()
		for (const bookmark of this.values) {
			if (!bookmark.isFile) continue
			const key = bookmarkPathKey(bookmark.path)
			const group = byPathKey.get(key)
			if (group) group.push(bookmark)
			else byPathKey.set(key, [bookmark])
		}
		for (const matching of byPathKey.values()) {
			if (matching.length < 2) continue
			const preferred = matching.find(bookmark => bookmark.scriptId && preferredScriptIds.has(bookmark.scriptId))
			this.mergeFileNodesAtPath(matching[0].path, preferred?.scriptId)
		}
	}


	deleteWithPath(pathDeleted: string): boolean {
		const matches: Bookmark[] = []
		const visit = (items: BookmarkSet): void => {
			for (const bookmark of items) {
				if (isSameOrDescendantBookmarkPath(bookmark.path, pathDeleted)) matches.push(bookmark)
				visit(bookmark.subs)
			}
		}
		visit(this)
		matches.sort((left, right) => right.treeDepth - left.treeDepth)
		for (const bookmark of matches) {
			const container = bookmark.parent?.subs ?? this
			const index = container.indexOf(bookmark)
			if (index < 0) continue
			container.delete(index)
			const children = [...bookmark.subs.values]
			bookmark.subs.clear()
			for (let offset = 0; offset < children.length; offset++) {
				children[offset].parent = bookmark.parent
				container.insert(index + offset, children[offset])
			}
			bookmark.parent = undefined
		}
		return matches.length > 0
	}

	pinBookmark(bookmark: Bookmark): Bookmark[] {
		const modified: Bookmark[] = []
		for (const vi of this.values) {
			let changed = false;
			if (vi.equals(bookmark)) {
				vi.isPinned = !vi.isPinned
				changed = true;
			} else {
				if (vi.isPinned) {
					vi.isPinned = false
					changed = true;
				}
			}
			if (changed) {
				vi.collapsibleState = vi.isPinned
					? vscode.TreeItemCollapsibleState.Expanded
					: vi.subs.size > 0 ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None
				vi.refreshDisplayProps();
				modified.push(vi);
			}
			if (vi.subs.size > 0) {
				const h = vi.subs.pinBookmark(bookmark)
				if (h.length > 0) {
					modified.push(...h)
				}
			}
		}
		return modified
	}

	addNewBookmarkToPin(bookmark: Bookmark): Bookmark | undefined {
		for (const vi of this.values) {
			if (vi.isPinned) {
				bookmark.parent = vi
				vi.subs.add(bookmark)
				const refreshSubtree = (node: Bookmark) => {
					node.refreshDisplayProps()
					for (const child of node.subs) refreshSubtree(child)
				}
				refreshSubtree(bookmark)
				vi.refreshDisplayProps()
				return vi
			}
			if (vi.subs.size > 0) {
				const hasChange = vi.subs.addNewBookmarkToPin(bookmark)
				if (hasChange) {
					return hasChange
				}
			}
		}
	}

	addNewBookmark(bookmark: Bookmark): Bookmark | undefined {
		const findFileNode = (items: BookmarkSet): Bookmark | undefined => {
			for (const item of items) {
				if (item.isFile && bookmarkPathKey(item.path) === bookmarkPathKey(bookmark.path)) return item
				const nested = findFileNode(item.subs)
				if (nested) return nested
			}
		}
		let fileNode = findFileNode(this)
		if (!fileNode) {
			fileNode = bookmark.createContainingFileNode()
			this.add(fileNode)
		} else if (fileNode.scriptId) {
			bookmark.ownerScriptId = fileNode.scriptId
		}
		const pin = this.addNewBookmarkToPin(bookmark)
		if (!pin) {
			bookmark.parent = fileNode
			fileNode.subs.add(bookmark)
			fileNode.createdAt = Math.min(fileNode.createdAt, bookmark.createdAt)
		}
		return pin
	}

}
