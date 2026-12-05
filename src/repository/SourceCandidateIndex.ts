/**
 * 为目录扫描得到的源文件建立按 inode、大小和内容指纹分组的候选索引。
 * 重定位查询先缩小候选集再做精确评分，避免每个缺失配置都重新遍历整个工作区。
 */
import * as fs from 'fs'
import * as path from 'path'
import { absolutePathKey, normalizedAbsolutePath } from '../util/AbsolutePath'
import { SOURCE_SCAN_EXCLUDED_DIRECTORIES } from '../util/SourceFilePolicy'
import type { SourceFingerprint } from '../util/ScriptIdentity'

interface SourceCandidate {
	path: string
	stat: fs.Stats
	fileSystemIdentity?: string
}

const SOURCE_CANDIDATE_STAT_CONCURRENCY = 16
const MAX_SOURCE_CONTENT_CACHE_BYTES = 32 * 1024 * 1024

export class SourceCandidateIndex {
	readonly all: SourceCandidate[]
	readonly bySize = new Map<number, SourceCandidate[]>()
	readonly byFileSystemIdentity = new Map<string, SourceCandidate[]>()
	readonly fingerprints = new Map<string, SourceFingerprint | undefined>()
	private readonly contents = new Map<string, string | undefined>()
	private contentBytes = 0

	private constructor(candidates: SourceCandidate[]) {
		this.all = candidates
		for (const candidate of candidates) {
			this.add(this.bySize, candidate.stat.size, candidate)
			if (candidate.fileSystemIdentity) {
				this.add(this.byFileSystemIdentity, candidate.fileSystemIdentity, candidate)
			}
		}
	}

	private add<K>(map: Map<K, SourceCandidate[]>, key: K, candidate: SourceCandidate): void {
		const values = map.get(key) ?? []
		values.push(candidate)
		map.set(key, values)
	}

	static async fromPaths(
		paths: readonly string[],
		checkCancelled: () => void,
	): Promise<SourceCandidateIndex> {
		const uniqueByKey = new Map<string, string>()
		for (const candidatePath of paths) {
			const normalized = normalizedAbsolutePath(candidatePath)
			const key = absolutePathKey(normalized)
			if (!uniqueByKey.has(key)) uniqueByKey.set(key, normalized)
		}
		const sortedPaths = [...uniqueByKey.values()]
			.sort((left, right) => left.localeCompare(right))
		const candidates: Array<SourceCandidate | undefined> = new Array(sortedPaths.length)
		let cursor = 0
		const worker = async (): Promise<void> => {
			while (cursor < sortedPaths.length) {
				const index = cursor++
				const candidatePath = sortedPaths[index]
				checkCancelled()
				try {
					const stat = await fs.promises.stat(candidatePath)
					checkCancelled()
					if (!stat.isFile()) continue
					candidates[index] = {
						path: candidatePath,
						stat,
						fileSystemIdentity: `${String(stat.dev)}\0${String(stat.ino)}`,
					}
				} catch {
					checkCancelled()
				}
			}
		}
		await Promise.all(Array.from(
			{ length: Math.min(SOURCE_CANDIDATE_STAT_CONCURRENCY, sortedPaths.length) },
			() => worker(),
		))
		return new SourceCandidateIndex(
			candidates.filter((candidate): candidate is SourceCandidate => candidate !== undefined),
		)
	}

	static async scan(root: string, checkCancelled: () => void): Promise<SourceCandidateIndex> {
		const files: string[] = []
		let entriesSeen = 0
		const visit = async (folder: string): Promise<void> => {
			checkCancelled()
			if (entriesSeen > 50_000) return
			let entries: fs.Dirent[]
			try {
				entries = await fs.promises.readdir(folder, { withFileTypes: true })
			} catch {
				checkCancelled()
				return
			}
			checkCancelled()
			entriesSeen += entries.length
			for (const entry of entries) {
				checkCancelled()
				if (entriesSeen > 50_000) return
				const candidate = path.join(folder, entry.name)
				if (entry.isDirectory() && !SOURCE_SCAN_EXCLUDED_DIRECTORIES.has(entry.name.toLowerCase())) {
					await visit(candidate)
				} else if (entry.isFile()) {
					files.push(candidate)
				}
			}
		}
		await visit(root)
		return this.fromPaths(files, checkCancelled)
	}

	async readContent(candidatePath: string): Promise<string | undefined> {
		const key = absolutePathKey(candidatePath)
		if (this.contents.has(key)) {
			const cached = this.contents.get(key)
			this.contents.delete(key)
			this.contents.set(key, cached)
			return cached
		}
		let content: string | undefined
		try {
			content = await fs.promises.readFile(candidatePath, 'utf8')
		} catch {
			content = undefined
		}
		if (content === undefined) {
			this.contents.set(key, undefined)
			return undefined
		}
		const bytes = Buffer.byteLength(content)
		if (bytes <= MAX_SOURCE_CONTENT_CACHE_BYTES) {
			while (this.contentBytes + bytes > MAX_SOURCE_CONTENT_CACHE_BYTES) {
				const oldestPath = this.contents.keys().next().value as string | undefined
				if (oldestPath === undefined) break
				const oldest = this.contents.get(oldestPath)
				this.contents.delete(oldestPath)
				if (oldest !== undefined) this.contentBytes -= Buffer.byteLength(oldest)
			}
			this.contents.set(key, content)
			this.contentBytes += bytes
		}
		return content
	}
}
