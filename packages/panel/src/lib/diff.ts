import { diffArrays } from "diff";

/** 任一侧超过这个字节数就不逐行 diff，改成并排查看（panel-design.md §7 PD-6）。 */
export const SIDE_BY_SIDE_THRESHOLD = 64 * 1024;

export type DiffMode = "unified" | "side-by-side";

export interface DiffRow {
  kind: "same" | "add" | "del";
  text: string;
  /** 旧 / 新文本里的行号（从 1 起）；该侧没有这一行时为 null。 */
  oldNo: number | null;
  newNo: number | null;
}

function bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function diffMode(base: string, proposed: string): DiffMode {
  return bytes(base) > SIDE_BY_SIDE_THRESHOLD || bytes(proposed) > SIDE_BY_SIDE_THRESHOLD
    ? "side-by-side"
    : "unified";
}

/** 统一换行，去掉结尾的一个换行：末尾有没有换行不算内容变化。 */
function lines(text: string): string[] {
  const normalized = text.replaceAll("\r\n", "\n").replace(/\n$/, "");
  return normalized === "" ? [] : normalized.split("\n");
}

export function lineDiff(base: string, proposed: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  for (const part of diffArrays(lines(base), lines(proposed))) {
    for (const text of part.value) {
      if (part.added) rows.push({ kind: "add", text, oldNo: null, newNo: ++newNo });
      else if (part.removed) rows.push({ kind: "del", text, oldNo: ++oldNo, newNo: null });
      else rows.push({ kind: "same", text, oldNo: ++oldNo, newNo: ++newNo });
    }
  }
  return rows;
}
