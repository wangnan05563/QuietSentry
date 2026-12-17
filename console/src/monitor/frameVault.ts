/**
 * 画面内存隔离管理（PRD v1.2 §11.2 NFR-PCM-S10 / §6.3 / §11.4）。
 *
 * 约束：
 * 1. P0 摄像头画面只在内存里流转（主/子码流各 1 帧缓存），不落盘、不上传；
 * 2. 诊断包 / 日志导出不得包含帧数据（data:image、JPEG/PNG/BMP 魔数或 base64 片段）；
 * 3. 日志与导出中的配对码、令牌、`?token=` 查询串一律脱敏。
 *
 * 本模块只做「内存帧仓 + 泄漏扫描」两件事，不接触网络与文件系统；
 * `console/src/diagnostics.ts` 在导出前调用这里的扫描器做二次校验。
 */

/** 主/子码流各 1 帧 + 最近 2 帧过渡帧（PRD §11.4「仅内存帧缓存」）。 */
export const FRAME_VAULT_MAX_FRAMES = 4;

export type FrameLens = "main" | "sub";

export interface FrameMeta {
  lens: FrameLens;
  width: number;
  height: number;
  /** 采样时间（PC 本地毫秒）。 */
  capturedAt: number;
  /** 每帧随帧头下发的序号，用于判定是否复用同一编码帧。 */
  seq: number;
}

export interface FrameEntry {
  meta: FrameMeta;
  bytes: Uint8Array;
}

export interface FrameVaultStats {
  /** 始终为 true：帧只在内存中。 */
  memoryOnly: true;
  /** 始终为 false：不落盘。 */
  persisted: false;
  /** 始终为 0：不上传。 */
  uploads: 0;
  /** 始终为 0：不写磁盘。 */
  diskWrites: 0;
  frames: number;
  bytes: number;
  capacity: number;
  dropped: number;
}

export interface FrameVault {
  /** 写入一帧；超出容量时淘汰最旧帧并对其字节清零。 */
  put(meta: FrameMeta, bytes: Uint8Array): void;
  /** 取指定码流的最近一帧（副本，调用方改动不影响仓内数据）。 */
  getLatest(lens: FrameLens): FrameEntry | null;
  /** 只读元信息，不返回字节。 */
  snapshotMeta(): FrameMeta[];
  /** 当前保留的帧数。 */
  size(): number;
  /** 清空帧仓，并对所有帧字节 `fill(0)`（关闭相机 / 停止节点即调用）。 */
  clear(): void;
  getStats(): FrameVaultStats;
  /** 仓内是否还有残留字节为 0 以外的帧（用于泄漏自检）。 */
  hasResidualBytes(): boolean;
}

/**
 * 创建仅内存帧仓。`onEvict` 可用于把被淘汰帧的字节也被清零（默认只清零仓内持有的副本）。
 */
export function createFrameVault(maxFrames: number = FRAME_VAULT_MAX_FRAMES): FrameVault {
  const capacity = Number.isFinite(maxFrames) && maxFrames > 0 ? Math.floor(maxFrames) : FRAME_VAULT_MAX_FRAMES;
  const entries: FrameEntry[] = [];
  let dropped = 0;
  let totalBytes = 0;

  function wipe(entry: FrameEntry) {
    entry.bytes.fill(0);
    totalBytes -= entry.bytes.byteLength;
  }

  return {
    put(meta, bytes) {
      if (!bytes || bytes.byteLength === 0) return;
      // 复制入仓，避免调用方继续持有同一块缓冲区后改写画面。
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      entries.push({ meta: { ...meta }, bytes: copy });
      totalBytes += copy.byteLength;
      while (entries.length > capacity) {
        const evicted = entries.shift();
        if (evicted) {
          dropped += 1;
          wipe(evicted);
        }
      }
    },
    getLatest(lens) {
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        if (entries[i].meta.lens === lens) {
          const entry = entries[i];
          const mirror = new Uint8Array(entry.bytes.byteLength);
          mirror.set(entry.bytes);
          return { meta: { ...entry.meta }, bytes: mirror };
        }
      }
      return null;
    },
    snapshotMeta() {
      return entries.map((entry) => ({ ...entry.meta }));
    },
    size() {
      return entries.length;
    },
    clear() {
      while (entries.length > 0) {
        const entry = entries.shift();
        if (entry) wipe(entry);
      }
      totalBytes = 0;
    },
    getStats() {
      return {
        memoryOnly: true,
        persisted: false,
        uploads: 0,
        diskWrites: 0,
        frames: entries.length,
        bytes: totalBytes,
        capacity,
        dropped,
      };
    },
    hasResidualBytes() {
      return entries.some((entry) => entry.bytes.some((byte) => byte !== 0));
    },
  };
}

/** 帧数据特征：data:image URL、JPEG/PNG/BMP 文件魔数的 base64 前缀。 */
const FRAME_PATTERNS: Array<{ id: string; pattern: RegExp }> = [
  { id: "data-image-url", pattern: /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{16,}/i },
  { id: "jpeg-base64", pattern: /\/9j\/[A-Za-z0-9+/]{16,}/ },
  { id: "png-base64", pattern: /iVBORw0KGgo[A-Za-z0-9+/]{8,}/ },
  { id: "bmp-base64", pattern: /Qk[0-9A-Za-z+/]{2}[A-Za-z0-9+/]{12,}/ },
  { id: "jpeg-magic", pattern: /\bFFD8FF\b/i },
  { id: "multipart-frame", pattern: /--quietsentry-frame\b/ },
];

/** 查询串 / 键值形式的敏感字段（配对码、令牌、授权头）。 */
const SECRET_QUERY_PATTERN =
  /([?&](?:token|access_token|pairing|pairingCode|pairCode|code)=)(?!\[已脱敏\])[^&#\s"']+/gi;
const SECRET_KV_PATTERN =
  /(?<![A-Za-z0-9_])(pairing|pairingCode|pairCode|pair|access_token|token|authorization|bearer|password|secret|配对码)\s*[:=]\s*(?!\[已脱敏\])[^&#\s"']+/gi;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;

export interface LeakHit {
  rule: string;
  /** 命中的位置（仅偏移，不回显原文，避免二次泄漏）。 */
  index: number;
}

/** 扫描文本中是否混入帧数据（诊断包 / 日志导出二次校验用）。 */
export function scanFrameLeak(text: string): LeakHit[] {
  const hits: LeakHit[] = [];
  if (!text) return hits;
  for (const { id, pattern } of FRAME_PATTERNS) {
    const match = pattern.exec(text);
    if (match) hits.push({ rule: id, index: match.index });
  }
  return hits;
}

/** 扫描文本中是否残留配对码 / 令牌 / `?token=` 等敏感串。 */
export function scanQuerySecrets(text: string): LeakHit[] {
  const hits: LeakHit[] = [];
  if (!text) return hits;
  const rules: Array<{ id: string; pattern: RegExp }> = [
    { id: "query-secret", pattern: SECRET_QUERY_PATTERN },
    { id: "kv-secret", pattern: SECRET_KV_PATTERN },
    { id: "bearer", pattern: BEARER_PATTERN },
  ];
  for (const { id, pattern } of rules) {
    pattern.lastIndex = 0;
    const match = pattern.exec(text);
    if (match) hits.push({ rule: id, index: match.index });
    pattern.lastIndex = 0;
  }
  return hits;
}

export class FrameOrSecretLeakError extends Error {
  readonly hits: LeakHit[];

  constructor(hits: LeakHit[]) {
    super(`检测到帧数据或敏感信息残留：${hits.map((hit) => hit.rule).join(", ")}`);
    this.name = "FrameOrSecretLeakError";
    this.hits = hits;
  }
}

/** 诊断包 / 日志导出前的最终闸门：命中帧数据或敏感串一律抛错，不产出文件。 */
export function assertNoFrameOrQueryLeak(text: string): void {
  const hits = [...scanFrameLeak(text), ...scanQuerySecrets(text)];
  if (hits.length > 0) throw new FrameOrSecretLeakError(hits);
}