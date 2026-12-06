// Báo "đã nhập hàng mà chưa ghi lô": tính độ lệch giữa mức tăng tồn D365 và số lô mới ghi trong app.
// Hàm thuần: không gọi mạng, không React.
import { daysLeft, fmt } from './dates.ts';
import { num } from './order.ts';

export const MIN_RISE = 3;      // tồn tăng dưới 3 cái bỏ qua (kiểm kê, hoàn trả lẻ)
export const WINDOW_DAYS = 7;   // chỉ xét các lần tồn tăng trong 7 ngày gần nhất

export type RiseRow = [day: string, prevDay: string, rise: number];
export type RestockRow = [
  id: string,
  ax: string | null,
  name: string,
  nameVi: string | null,
  rises: RiseRow[] | null,
  lotsQty: number | null,
];

export interface Gap {
  id: string;
  ax: string | null;
  name: string;
  total: number;
  lotsQty: number;
  gap: number;
  lastDay: string;
}

export function restockGaps(rows: RestockRow[], today = new Date()): Gap[] {
  if (!Array.isArray(rows)) return [];
  const out: Gap[] = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const [id, ax, name, nameVi, rises, lotsQtyRaw] = row;
    if (!id || !Array.isArray(rises) || !rises.length || lotsQtyRaw == null) continue;
    const lotsQtyNum = Number(lotsQtyRaw);
    if (!Number.isFinite(lotsQtyNum)) continue;
    const lotsQty = Math.max(0, lotsQtyNum);

    let total = 0;
    let lastDay = '';
    for (const r of rises) {
      if (!Array.isArray(r)) continue;
      const day = r[0];
      const rise = Number(r[2]);
      if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      if (!Number.isFinite(rise) || rise < MIN_RISE) continue;
      if (daysLeft(day, today) < -WINDOW_DAYS) continue;
      total += rise;
      if (day > lastDay) lastDay = day;
    }
    if (!lastDay) continue;

    const gap = total - lotsQty;
    if (gap < 1) continue;
    out.push({
      id,
      ax: ax ?? null,
      name: nameVi?.trim() || name,
      total,
      lotsQty,
      gap,
      lastDay,
    });
  }
  return out.sort((a, b) => b.gap - a.gap || b.lastDay.localeCompare(a.lastDay) || a.name.localeCompare(b.name, 'vi'));
}

export function restockMeta(g: Gap): string {
  return `Tồn D365 tăng ${num(g.total)} (từ ${fmt(g.lastDay)}) · đã ghi lô ${num(g.lotsQty)} · còn thiếu ~${num(g.gap)}`;
}
