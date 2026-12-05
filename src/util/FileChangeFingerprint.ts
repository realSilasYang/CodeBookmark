/**
 * 缓存文档内容哈希，用于快速判断一次编辑是否真的改变了需要重定位的文本。
 * 缓存按 URI 和文档版本更新，命中时避免重复扫描整份文件。
 */
import * as crypto from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import { absolutePathKey } from './AbsolutePath'
import { sha256Hex } from './Sha256'

const DELETED_HASH = '<deleted>'

function fileKey(filePath: string): string {
	return absolutePathKey(filePath)
}

export function hashContent(content: string): string {
	return sha256Hex(content)
}

async function readContentHash(filePath: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const hash = crypto.createHash('sha256')
		const stream = fs.createReadStream(filePath)
		stream.on('data', chunk => hash.update(chunk))
		stream.on('end', () => resolve(hash.digest('hex')))
		stream.on('error', (error: NodeJS.ErrnoException) => {
			if (error.code === 'ENOENT') resolve(DELETED_HASH)
			else reject(error)
		})
	})
}

class FileChangeFingerprintTracker {
	private selfWrittenHashes = new Map<string, string>()
	private knownFileHashes = new Map<string, string>()
	private trackedPaths = new Map<string, string>()

	private rememberPath(filePath: string): string {
		const resolved = path.resolve(filePath)
		const key = fileKey(resolved)
		this.trackedPaths.set(key, resolved)
		return key
	}

	rememberContent(filePath: string, content: string): void {
		this.knownFileHashes.set(this.rememberPath(filePath), hashContent(content))
	}

	async prepareWrite(filePath: string, content: string): Promise<{ contentHash: string, expectedDiskHash: string } | undefined> {
		const key = this.rememberPath(filePath)
		const currentHash = await readContentHash(filePath)
		const knownHash = this.knownFileHashes.get(key)
		if ((knownHash === undefined && currentHash !== DELETED_HASH)
			|| (knownHash !== undefined && currentHash !== knownHash)) {
			return undefined
		}
		return {
			contentHash: this.markWriteIntent(filePath, content),
			expectedDiskHash: currentHash,
		}
	}

	async isCurrentHash(filePath: string, expectedHash: string): Promise<boolean> {
		return await readContentHash(filePath) === expectedHash
	}

	markWriteIntent(filePath: string, content: string): string {
		const hash = hashContent(content)
		this.selfWrittenHashes.set(this.rememberPath(filePath), hash)
		return hash
	}

	markWriteComplete(filePath: string, hash: string): void {
		this.knownFileHashes.set(this.rememberPath(filePath), hash)
	}

	markWriteFailed(filePath: string, hash: string): void {
		const key = fileKey(filePath)
		if (this.selfWrittenHashes.get(key) === hash) this.selfWrittenHashes.delete(key)
	}

	markDeleteIntent(filePath: string): void {
		this.selfWrittenHashes.set(this.rememberPath(filePath), DELETED_HASH)
	}

	markDeleteComplete(filePath: string): void {
		this.knownFileHashes.set(this.rememberPath(filePath), DELETED_HASH)
	}

	markDeleteFailed(filePath: string): void {
		const key = fileKey(filePath)
		if (this.selfWrittenHashes.get(key) === DELETED_HASH) this.selfWrittenHashes.delete(key)
	}

	async trackDeletion<T>(filePath: string, operation: () => Promise<T>): Promise<T> {
		this.markDeleteIntent(filePath)
		try {
			const result = await operation()
			this.markDeleteComplete(filePath)
			return result
		} catch (error) {
			this.markDeleteFailed(filePath)
			throw error
		}
	}

	async rememberDirectory(directory: string): Promise<void> {
		const directoryKey = `${fileKey(directory)}${path.sep}`
		for (const entry of await fs.promises.readdir(directory, { withFileTypes: true })) {
			if (!entry.isFile() || !entry.name.endsWith('.json')) continue
			const targetPath = path.join(directory, entry.name)
			const key = this.rememberPath(targetPath)
			this.knownFileHashes.set(key, await readContentHash(targetPath))
		}
		for (const key of this.knownFileHashes.keys()) {
			const trackedPath = this.trackedPaths.get(key) ?? key
			if (key.startsWith(directoryKey) && !fs.existsSync(trackedPath)) {
				this.knownFileHashes.delete(key)
				this.trackedPaths.delete(key)
			}
		}
	}

	async hasExternalChange(directory: string, filename: string | null): Promise<boolean> {
		if (filename !== null) {
			return this.classifyFile(path.join(directory, filename))
		}
		return (await this.collectExternalChanges(directory)).length > 0
	}

	async collectExternalChanges(directory: string): Promise<string[]> {
		const currentFiles = new Map<string, string>()
		for (const entry of await fs.promises.readdir(directory, { withFileTypes: true })) {
			if (entry.isFile() && entry.name.endsWith('.json')) {
				const targetPath = path.join(directory, entry.name)
				currentFiles.set(this.rememberPath(targetPath), targetPath)
			}
		}

		const directoryKey = `${fileKey(directory)}${path.sep}`
		for (const key of this.knownFileHashes.keys()) {
			if (key.startsWith(directoryKey) && key.endsWith('.json') && !currentFiles.has(key)) {
				currentFiles.set(key, this.trackedPaths.get(key) ?? key)
			}
		}
		for (const key of this.selfWrittenHashes.keys()) {
			if (key.startsWith(directoryKey) && key.endsWith('.json') && !currentFiles.has(key)) {
				currentFiles.set(key, this.trackedPaths.get(key) ?? key)
			}
		}

		const changed: string[] = []
		for (const targetPath of currentFiles.values()) {
			if (await this.classifyFile(targetPath)) changed.push(path.basename(targetPath))
		}
		return changed
	}

	private async classifyFile(filePath: string): Promise<boolean> {
		const key = this.rememberPath(filePath)
		const currentHash = await readContentHash(filePath)
		const selfWrittenHash = this.selfWrittenHashes.get(key)
		if (selfWrittenHash === currentHash) {
			this.selfWrittenHashes.delete(key)
			this.knownFileHashes.set(key, currentHash)
			return false
		}

		if (selfWrittenHash !== undefined) this.selfWrittenHashes.delete(key)
		if (this.knownFileHashes.get(key) === currentHash) return false
		this.knownFileHashes.set(key, currentHash)
		return true
	}
}

export const fileChangeFingerprints = new FileChangeFingerprintTracker()
