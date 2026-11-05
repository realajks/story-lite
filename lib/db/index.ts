/**
 * 通用工具：uid / now。
 * 数据存储已迁移到文件系统（services/storage.ts），不再使用 SQLite。
 */
export function now(): number {
  return Date.now();
}

export function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
