/** 文案库存档文件名的公共命名工具(batch 报告与 copy-tools 共用) */
export function sanitizeFilename(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "x";
}

/** 本地日期戳 YYYYMMDD(与存档文件名前缀一致) */
export function todayStamp(d: Date = new Date()): string {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}
