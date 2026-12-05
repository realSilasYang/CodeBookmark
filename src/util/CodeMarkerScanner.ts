/**
 * 按照 VS Code 提供的注释语法扫描每行，只接受注释开头具有明确结构的 TODO/FIXME/BUG 指令。
 * 字符串、普通说明文字、资源元数据和没有语法高亮依据的文件不会生成自动书签。
 */
import * as path from 'path'

export const CODE_MARKER_ICON = 'status_idea_yellow.svg'
export const MAX_CODE_MARKERS_PER_FILE = 5_000

type CodeMarkerKind = 'TODO' | 'FIXME' | 'BUG'

export interface CodeMarkerMetadata {
	type: 'code-marker'
	marker: CodeMarkerKind
	generatedLabel: string
	iconCustomized: boolean
}

export interface CodeMarkerOccurrence {
	marker: CodeMarkerKind
	line: number
	column: number
	label: string
	lineText: string
}

interface CodeMarkerScanResult {
	occurrences: CodeMarkerOccurrence[]
	truncated: boolean
}

export interface CodeMarkerLineCommentToken {
	value: string
	startOnly?: boolean
	requiresWhitespaceBefore?: boolean
	requiresWhitespaceAfter?: boolean
	caseInsensitive?: boolean
}

export interface CodeMarkerSyntaxProfile {
	lineComments: CodeMarkerLineCommentToken[]
	blockComments: Array<readonly [string, string]>
	multilineStrings?: Array<readonly [string, string]>
	persistentQuotes?: string[]
}

const C_LIKE_LANGUAGES = new Set([
	'c', 'cpp', 'csharp', 'dart', 'go', 'java', 'javascript', 'javascriptreact',
	'jsonc', 'kotlin', 'less', 'objective-c', 'objective-cpp', 'rust', 'scss',
	'swift', 'typescript', 'typescriptreact',
])
const HASH_COMMENT_LANGUAGES = new Set([
	'coffeescript', 'dockerfile', 'elixir', 'julia', 'makefile', 'perl', 'properties',
	'python', 'r', 'ruby', 'shellscript', 'terraform', 'toml', 'yaml',
])
const SQL_LANGUAGES = new Set(['pgsql', 'plsql', 'sql'])
const HTML_LANGUAGES = new Set(['handlebars', 'html', 'markdown', 'razor', 'xml'])

const EMPTY_PROFILE: CodeMarkerSyntaxProfile = { lineComments: [], blockComments: [] }
const C_LIKE_PROFILE: CodeMarkerSyntaxProfile = {
	lineComments: [{ value: '//' }],
	blockComments: [['/*', '*/']],
	persistentQuotes: ['`'],
}
const HASH_PROFILE: CodeMarkerSyntaxProfile = {
	lineComments: [{ value: '#' }],
	blockComments: [],
}
const AUTOHOTKEY_PROFILE: CodeMarkerSyntaxProfile = {
	// AutoHotkey 的分号只有出现在行首非空白处，或前面留有空白时才开始注释；
	// 直接跟在表达式后的分号可能属于源码。其块注释则继续按 /* ... */ 处理。
	lineComments: [{ value: ';', requiresWhitespaceBefore: true }],
	blockComments: [['/*', '*/']],
}

function syntaxHintsFor(languageId: string | undefined, fileName: string): CodeMarkerSyntaxProfile {
	const language = languageId?.toLowerCase() ?? ''
	if (language === 'json') return EMPTY_PROFILE
	if (language === 'ahk' || language === 'ahk2' || language === 'autohotkey' || language === 'autohotkey2') return AUTOHOTKEY_PROFILE
	if (language === 'css') return { lineComments: [], blockComments: [['/*', '*/']] }
	if (language === 'php') return { lineComments: [{ value: '//' }, { value: '#' }], blockComments: [['/*', '*/']] }
	if (C_LIKE_LANGUAGES.has(language)) return C_LIKE_PROFILE
	if (HASH_COMMENT_LANGUAGES.has(language)) {
		if (language === 'python') return { ...HASH_PROFILE, multilineStrings: [['"""', '"""'], ["'''", "'''"]] }
		return HASH_PROFILE
	}
	if (SQL_LANGUAGES.has(language)) return { lineComments: [{ value: '--' }], blockComments: [['/*', '*/']] }
	if (HTML_LANGUAGES.has(language)) return { lineComments: [], blockComments: [['<!--', '-->']] }
	if (language === 'vue' || language === 'svelte') {
		return { lineComments: [{ value: '//' }], blockComments: [['<!--', '-->'], ['/*', '*/']], persistentQuotes: ['`'] }
	}
	if (language === 'powershell') return { lineComments: [{ value: '#' }], blockComments: [['<#', '#>']] }
	if (language === 'lua') return { lineComments: [{ value: '--' }], blockComments: [['--[[', ']]']] }
	if (language === 'clojure' || language === 'lisp' || language === 'scheme') {
		return { lineComments: [{ value: ';' }], blockComments: [] }
	}

	const extension = path.extname(fileName).toLowerCase()
	if (extension === '.ahk' || extension === '.ahk2') return AUTOHOTKEY_PROFILE
	if (extension === '.css') return { lineComments: [], blockComments: [['/*', '*/']] }
	if (extension === '.php') return { lineComments: [{ value: '//' }, { value: '#' }], blockComments: [['/*', '*/']] }
	if (['.c', '.cc', '.cpp', '.cs', '.dart', '.go', '.h', '.hpp', '.java', '.js', '.jsx', '.kt', '.less', '.m', '.mm', '.rs', '.scss', '.swift', '.ts', '.tsx'].includes(extension)) {
		return C_LIKE_PROFILE
	}
	if (['.py', '.rb', '.sh', '.bash', '.zsh', '.yaml', '.yml', '.toml', '.r', '.pl'].includes(extension)) return HASH_PROFILE
	if (['.sql'].includes(extension)) return { lineComments: [{ value: '--' }], blockComments: [['/*', '*/']] }
	if (['.htm', '.html', '.md', '.xml'].includes(extension)) return { lineComments: [], blockComments: [['<!--', '-->']] }
	if (['.ini', '.cfg', '.conf'].includes(extension)) {
		return { lineComments: [{ value: '#', startOnly: true }, { value: ';', startOnly: true }], blockComments: [] }
	}
	const baseName = path.basename(fileName).toLowerCase()
	if (baseName === 'dockerfile' || baseName === 'makefile') return HASH_PROFILE
	return EMPTY_PROFILE
}

function mergeProfile(
	hints: CodeMarkerSyntaxProfile,
	discovered: CodeMarkerSyntaxProfile,
): CodeMarkerSyntaxProfile {
	const lineComments = discovered.lineComments.map(token => {
		const known = hints.lineComments.find(candidate => candidate.value === token.value)
		return known ? { ...known, ...token } : token
	})
	return {
		lineComments,
		blockComments: discovered.blockComments,
		multilineStrings: discovered.multilineStrings ?? hints.multilineStrings,
		persistentQuotes: discovered.persistentQuotes ?? hints.persistentQuotes,
	}
}

function recognizedProfile(
	languageId: string | undefined,
	fileName: string,
	discovered?: CodeMarkerSyntaxProfile,
): CodeMarkerSyntaxProfile {
	if (!discovered) return EMPTY_PROFILE
	return mergeProfile(syntaxHintsFor(languageId, fileName), discovered)
}

interface PreparedLineCommentToken extends CodeMarkerLineCommentToken {
	readonly lowerValue: string
}

function isWhitespaceChar(lineText: string, index: number): boolean {
	const code = lineText.charCodeAt(index)
	if (code === 32 || code === 9 || code === 13 || code === 10 || code === 11 || code === 12) return true
	if (code < 128) return false
	return /\s/.test(lineText[index])
}

function findFirstNonWhitespace(lineText: string): number {
	for (let index = 0; index < lineText.length; index++) {
		if (!isWhitespaceChar(lineText, index)) return index
	}
	return -1
}

function startsWithLineComment(lineText: string, index: number, token: PreparedLineCommentToken): boolean {
	const expected = token.value
	if (index + expected.length > lineText.length) return false
	if (!token.caseInsensitive) return lineText.startsWith(expected, index)
	const lowerExpected = token.lowerValue
	for (let offset = 0; offset < lowerExpected.length; offset++) {
		let code = lineText.charCodeAt(index + offset)
		if (code >= 0x41 && code <= 0x5a) code += 0x20
		else if (code >= 128) {
			if (lineText[index + offset].toLowerCase() !== lowerExpected[offset]) return false
			continue
		}
		if (code !== lowerExpected.charCodeAt(offset)) return false
	}
	return true
}

function buildStarterCodeSet(
	lineComments: readonly PreparedLineCommentToken[],
	blockComments: ReadonlyArray<readonly [string, string]>,
	multilineStrings: ReadonlyArray<readonly [string, string]> | undefined,
	persistentQuotes: readonly string[] | undefined,
): Set<number> {
	const codes = new Set<number>()
	for (const token of lineComments) {
		if (!token.value) continue
		if (token.caseInsensitive) {
			codes.add(token.value[0].toLowerCase().charCodeAt(0))
			codes.add(token.value[0].toUpperCase().charCodeAt(0))
		} else {
			codes.add(token.value.charCodeAt(0))
		}
	}
	for (const [start] of blockComments) {
		if (start) codes.add(start.charCodeAt(0))
	}
	if (multilineStrings) {
		for (const [start] of multilineStrings) {
			if (start) codes.add(start.charCodeAt(0))
		}
	}
	if (persistentQuotes) {
		for (const quote of persistentQuotes) {
			if (quote) codes.add(quote.charCodeAt(0))
		}
	}
	return codes
}

function lineContainsStarter(lineText: string, starterCodes: ReadonlySet<number>): boolean {
	for (let index = 0; index < lineText.length; index++) {
		if (starterCodes.has(lineText.charCodeAt(index))) return true
	}
	return false
}

export function supportsCodeMarkerSyntax(
	languageId?: string,
	fileName = '',
	discoveredProfile?: CodeMarkerSyntaxProfile,
): boolean {
	const profile = recognizedProfile(languageId, fileName, discoveredProfile)
	return profile.lineComments.length > 0 || profile.blockComments.length > 0
}

function markerDirective(segment: string): { marker: CodeMarkerKind, offset: number, descriptionStart: number } | undefined {
	// 先跨过 JSDoc 行首星号，再识别 @TODO、[TODO] 或裸标记。裸标记后若还有说明，
	// 必须用冒号、破折号等边界隔开；这样“BUG Icon”仍是普通标题，而不是待办指令。
	const prefix = /^[\t ]*(?:\*[\t ]*)?/u.exec(segment)?.[0] ?? ''
	let cursor = prefix.length
	const atForm = segment[cursor] === '@'
	if (atForm) cursor++
	const bracketForm = segment[cursor] === '['
	if (bracketForm) {
		cursor++
		while (segment[cursor] === ' ' || segment[cursor] === '\t') cursor++
	}
	const markerMatch = /^(TODO|FIXME|BUG)/iu.exec(segment.slice(cursor))
	if (!markerMatch) return undefined
	const rawMarker = markerMatch[1]
	const marker = rawMarker.toUpperCase() as CodeMarkerKind
	const markerOffset = cursor
	cursor += rawMarker.length
	if (bracketForm) {
		while (segment[cursor] === ' ' || segment[cursor] === '\t') cursor++
		if (segment[cursor] !== ']') return undefined
		cursor++
	}
	const suffix = segment.slice(cursor)
	const emptySuffix = /^[\t ]*$/u.test(suffix)
	const punctuatedSuffix = /^[\t ]*[:：]/u.test(suffix)
		|| /^[\t ]*[-–—][\t ]*\S/u.test(suffix)
		|| /^[\t ]*\([^\r\n)]{1,80}\)[\t ]*[:：]/u.test(suffix)
	const explicitContainerSuffix = (atForm || bracketForm) && (emptySuffix || /^[\t ]+\S/u.test(suffix))
	const explicitSuffix = punctuatedSuffix || explicitContainerSuffix || (rawMarker === marker && emptySuffix)
	if (!explicitSuffix) return undefined
	return {
		marker,
		offset: markerOffset,
		descriptionStart: bracketForm ? cursor : markerOffset + rawMarker.length,
	}
}

function normalizedLabel(value: string, fallback: CodeMarkerKind): string {
	const cleaned = value
		.replace(/^[:：\-–—\s]+/u, '')
		.replace(/[\s*\-–—]+$/u, '')
		.trim()
	const label = cleaned === '' ? fallback : `${fallback}: ${cleaned}`
	return label.replace(/\s+/g, ' ').slice(0, 80)
}

function scanCommentSegment(
	lineText: string,
	start: number,
	end: number,
	line: number,
	occurrences: CodeMarkerOccurrence[],
	limit: number,
): boolean {
	if (end <= start) return false
	const segment = lineText.slice(start, end)
	const directive = markerDirective(segment)
	if (!directive) return false
	if (occurrences.length >= limit) return true
	const description = segment.slice(directive.descriptionStart)
	occurrences.push({
		marker: directive.marker,
		line,
		column: start + directive.offset,
		label: normalizedLabel(description, directive.marker),
		lineText,
	})
	return false
}

export function scanCodeMarkers(
	lines: readonly string[],
	languageId?: string,
	fileName = '',
	limit = MAX_CODE_MARKERS_PER_FILE,
	discoveredProfile?: CodeMarkerSyntaxProfile,
): CodeMarkerScanResult {
	const profile = recognizedProfile(languageId, fileName, discoveredProfile)
	if (profile.lineComments.length === 0 && profile.blockComments.length === 0) {
		return { occurrences: [], truncated: false }
	}

	const lineComments: PreparedLineCommentToken[] = profile.lineComments.map(token => ({
		...token,
		lowerValue: token.caseInsensitive ? token.value.toLowerCase() : token.value,
	}))
	const blockComments = profile.blockComments
	const multilineStrings = profile.multilineStrings
	const persistentQuotes = profile.persistentQuotes
	const starterCodes = buildStarterCodeSet(lineComments, blockComments, multilineStrings, persistentQuotes)

	const occurrences: CodeMarkerOccurrence[] = []
	let blockEnd: string | undefined
	let multilineStringEnd: string | undefined
	let persistentQuote: string | undefined

	for (let lineNumber = 0; lineNumber < lines.length; lineNumber++) {
		const lineText = lines[lineNumber]
		if (!blockEnd && !multilineStringEnd && !persistentQuote && !lineContainsStarter(lineText, starterCodes)) {
			continue
		}
		let firstNonWhitespace = -2
		let index = 0
		while (index < lineText.length) {
			if (occurrences.length >= limit) return { occurrences, truncated: true }
			if (blockEnd) {
				const endIndex = lineText.indexOf(blockEnd, index)
				const commentEnd = endIndex < 0 ? lineText.length : endIndex
				if (scanCommentSegment(lineText, index, commentEnd, lineNumber, occurrences, limit)) {
					return { occurrences, truncated: true }
				}
				if (endIndex < 0) break
				index = endIndex + blockEnd.length
				blockEnd = undefined
				continue
			}
			if (multilineStringEnd) {
				const endIndex = lineText.indexOf(multilineStringEnd, index)
				if (endIndex < 0) break
				index = endIndex + multilineStringEnd.length
				multilineStringEnd = undefined
				continue
			}
			if (persistentQuote) {
				let escaped = false
				while (index < lineText.length) {
					const char = lineText[index++]
					if (!escaped && char === persistentQuote) {
						persistentQuote = undefined
						break
					}
					escaped = !escaped && char === '\\'
					if (char !== '\\') escaped = false
				}
				continue
			}

			let multilineStart: readonly [string, string] | undefined
			if (multilineStrings) {
				for (let candidateIndex = 0; candidateIndex < multilineStrings.length; candidateIndex++) {
					const candidate = multilineStrings[candidateIndex]
					if (lineText.startsWith(candidate[0], index)) {
						multilineStart = candidate
						break
					}
				}
			}
			if (multilineStart) {
				const endIndex = lineText.indexOf(multilineStart[1], index + multilineStart[0].length)
				if (endIndex < 0) {
					multilineStringEnd = multilineStart[1]
					break
				}
				index = endIndex + multilineStart[1].length
				continue
			}

			let blockStart: readonly [string, string] | undefined
			for (let candidateIndex = 0; candidateIndex < blockComments.length; candidateIndex++) {
				const candidate = blockComments[candidateIndex]
				if (lineText.startsWith(candidate[0], index)) {
					blockStart = candidate
					break
				}
			}
			if (blockStart) {
				index += blockStart[0].length
				blockEnd = blockStart[1]
				continue
			}

			let lineComment: PreparedLineCommentToken | undefined
			for (let candidateIndex = 0; candidateIndex < lineComments.length; candidateIndex++) {
				const token = lineComments[candidateIndex]
				if (!startsWithLineComment(lineText, index, token)) continue
				if (token.startOnly || token.requiresWhitespaceBefore) {
					if (firstNonWhitespace === -2) firstNonWhitespace = findFirstNonWhitespace(lineText)
					if (token.startOnly && index !== firstNonWhitespace) continue
					if (token.requiresWhitespaceBefore && index !== firstNonWhitespace && !isWhitespaceChar(lineText, index - 1)) continue
				}
				if (token.requiresWhitespaceAfter
					&& index + token.value.length < lineText.length
					&& !isWhitespaceChar(lineText, index + token.value.length)) {
					continue
				}
				lineComment = token
				break
			}
			if (lineComment) {
				if (scanCommentSegment(lineText, index + lineComment.value.length, lineText.length, lineNumber, occurrences, limit)) {
					return { occurrences, truncated: true }
				}
				break
			}

			const char = lineText[index]
			const persistent = persistentQuotes !== undefined && persistentQuotes.includes(char)
			if (char === '"' || char === "'" || persistent) {
				index++
				let escaped = false
				let closed = false
				while (index < lineText.length) {
					const current = lineText[index++]
					if (!escaped && current === char) {
						closed = true
						break
					}
					escaped = !escaped && char === '\\'
					if (current !== '\\') escaped = false
				}
				if (persistent && !closed) persistentQuote = char
				continue
			}
			index++
		}
	}
	return { occurrences, truncated: false }
}

export function parseCodeMarkerMetadata(value: unknown): CodeMarkerMetadata | undefined {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
	const data = value as Record<string, unknown>
	if (data.type !== 'code-marker' || (data.marker !== 'TODO' && data.marker !== 'FIXME' && data.marker !== 'BUG')) return undefined
	if (typeof data.generatedLabel !== 'string' || typeof data.iconCustomized !== 'boolean') return undefined
	return {
		type: 'code-marker',
		marker: data.marker,
		generatedLabel: data.generatedLabel.slice(0, 1000),
		iconCustomized: data.iconCustomized,
	}
}
