/**
 * 在活动编辑器当前行末尾显示对应书签标签，并复用同一套主题装饰资源。
 * 文档版本、光标或书签快照未变化时跳过重绘，减少频繁移动光标带来的装饰抖动。
 */
export interface InlineBookmarkDecorationPort<Editor, Candidate, Decoration> {
	isEligible(editor: Editor): boolean
	labelsEnabled(): boolean
	documentKey(editor: Editor): string
	documentVersion(editor: Editor): number
	cursorLine(editor: Editor): number
	candidatesForEditor(editor: Editor): readonly Candidate[]
	candidateLine(candidate: Candidate): number
	candidateLabel(candidate: Candidate): unknown
	isInvalidCandidate(candidate: Candidate): boolean
	createDecoration(editor: Editor, line: number, label: unknown): Decoration | undefined
	setDecorations(editor: Editor, decorations: readonly Decoration[]): void
}

export class InlineBookmarkDecorationCoordinator<Editor extends object, Candidate, Decoration> {
	private decorationKeys = new WeakMap<Editor, string>()
	private generation = 0

	invalidate(): void {
		this.generation++
	}

	update(
		editor: Editor,
		port: InlineBookmarkDecorationPort<Editor, Candidate, Decoration>,
	): void {
		if (!port.isEligible(editor) || !port.labelsEnabled()) {
			this.clear(editor, port)
			return
		}

		const cursorLine = port.cursorLine(editor)
		const decorationKey = [
			port.documentKey(editor),
			port.documentVersion(editor),
			cursorLine,
			this.generation,
		].join('\0')
		if (this.decorationKeys.get(editor) === decorationKey) return

		const decorations: Decoration[] = []
		for (const candidate of port.candidatesForEditor(editor)) {
			const label = port.candidateLabel(candidate)
			if (port.candidateLine(candidate) !== cursorLine || !label || port.isInvalidCandidate(candidate)) continue
			const decoration = port.createDecoration(editor, cursorLine, label)
			if (decoration !== undefined) decorations.push(decoration)
			break
		}

		port.setDecorations(editor, decorations)
		this.decorationKeys.set(editor, decorationKey)
	}

	private clear(
		editor: Editor,
		port: InlineBookmarkDecorationPort<Editor, Candidate, Decoration>,
	): void {
		if (this.decorationKeys.get(editor) === 'clear') return
		port.setDecorations(editor, [])
		this.decorationKeys.set(editor, 'clear')
	}
}
