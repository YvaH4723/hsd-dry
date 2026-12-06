import { daysLeft, fmt, iso } from './dates.ts';

export const CHECK_DAYS = 14;

type L = { status?: string; last_checked_at?: string | null; created_at?: string | null };

// Lần kiểm gần nhất; chưa kiểm thì tính từ lúc thêm lô. Thiếu cả hai (bản sao cũ trên máy) = chưa kiểm.
export const checkedAt = (l: L): string | null => l.last_checked_at ?? l.created_at ?? null;

// Dòng trạng thái kiểm kệ. who: tên người kiểm đã tra sẵn (null nếu không có người).
export function checkLine(l: { last_checked_at?: string | null; created_at?: string | null }, who: string | null): string {
  const day = (t: string) => fmt(iso(new Date(t))).slice(0, 5);
  if (l.last_checked_at) return `Kiểm lần cuối ${day(l.last_checked_at)}` + (who ? ` · ${who}` : '');
  if (l.created_at) return `Chưa kiểm · thêm ngày ${day(l.created_at)}`;
  return 'Chưa kiểm';
}

// Lô trên kệ quá 14 ngày (theo ngày địa phương) chưa kiểm.
export function needsCheck(l: L, now = new Date()): boolean {
  if (l.status !== 'on_shelf' && l.status !== 'discounted') return false;
  const t = checkedAt(l);
  return !t || -daysLeft(iso(new Date(t)), now) > CHECK_DAYS;
}
