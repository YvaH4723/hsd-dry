// Dự báo "bán kịp hạn" + đối soát lô với tồn D365. Hàm thuần: không gọi mạng, không React.
// Chỉ xét lô đang trên kệ (on_shelf) hoặc đã dán giảm giá (discounted).
// Đối soát trước (lô ghi nhiều hơn tồn), rồi dự báo FEFO: lô HSD sớm được tính bán trước.
import { daysLeft, fmt, iso } from './dates.ts';
import type { Action } from './action.ts';
import { MIN_SPAN, num } from './order.ts';

export const HORIZON_DAYS = 60;        // chỉ báo lô có mốc phải bán xong trong 60 ngày tới
export const STOCK_FRESH_DAYS = 3;     // file tồn cũ hơn 3 ngày: không đối soát (hàng bán sau đó gây sai)
const ACTIVE = ['on_shelf', 'discounted'];

export interface FcLot {
  id: string; qty: number; expiry_date: string; status: string; expiry_note?: string | null;
  products: { id: string };
}
export interface FcItem<T> { l: T; a: Action }
export interface FcData { stock: number | null; stockAt: string | null; sold: number | null; span: number | null }
export type TargetKind = 'return' | 'discount' | 'hsd';
export interface Recon<T> { l: T; maybeSold: boolean; est?: number; stock: number; lotSum: number }
export interface Slow<T> { l: T; left: number; target: string; targetKind: TargetKind; rate: number; span: number }

// Ngày mốc phải bán xong lô. Chưa có HSD thật (action_date) thì bỏ qua.
export function targetOf(l: FcLot, a: Action): { date: string; kind: TargetKind } | null {
  if (l.expiry_note === 'action_date') return null;
  if (l.status === 'discounted') return { date: l.expiry_date, kind: 'hsd' };
  if (a.kind === 'return') return { date: a.date, kind: 'return' };
  if (a.kind === 'discount') return { date: a.date, kind: 'discount' };
  if (a.kind === 'watch') return { date: l.expiry_date, kind: 'hsd' };
  return null;
}

const fresh = (stockAt: string, today: Date) => {
  const t = Date.parse(stockAt);
  return Number.isFinite(t) && Math.abs(today.getTime() - t) / 864e5 <= STOCK_FRESH_DAYS;
};

export function forecast<T extends FcLot>(items: FcItem<T>[], data: Map<string, FcData>, today = new Date(), shown: ReadonlySet<string> = new Set()) {
  const recon: Recon<T>[] = [], slow: Slow<T>[] = [];
  const byProduct = new Map<string, FcItem<T>[]>();
  for (const x of items) {
    if (!ACTIVE.includes(x.l.status)) continue;
    const pid = x.l.products?.id;
    if (!pid) continue;
    byProduct.set(pid, [...(byProduct.get(pid) ?? []), x]);
  }

  for (const [pid, lots] of byProduct) {
    const d = data.get(pid);
    const stock = d && d.stock != null ? Math.max(0, d.stock) : null;

    // Bước 1: đối soát lô ghi trong app với tồn D365 (chỉ khi file tồn còn mới).
    const gone = new Set<string>();          // lô có thể đã bán hết
    const inRecon = new Set<string>();       // lô đã hiện ở nhóm đối soát: không lặp lại ở nhóm dự báo
    const est = new Map<string, number>();   // lô bị giảm: số còn ước tính
    if (stock != null && d?.stockAt && fresh(d.stockAt, today)) {
      const lotSum = lots.reduce((n, x) => n + Math.max(0, x.l.qty), 0);
      let excess = lotSum - stock;
      if (excess >= 1) {
        const fefo = [...lots].sort((a, b) => a.l.expiry_date.localeCompare(b.l.expiry_date));
        for (const x of fefo) {
          if (excess <= 0) break;
          const qty = Math.max(0, x.l.qty);
          if (qty <= 0) continue;
          if (qty <= excess) {
            gone.add(x.l.id);
            inRecon.add(x.l.id);
            recon.push({ l: x.l, maybeSold: true, stock, lotSum });
            excess -= qty;
          } else {
            const left = qty - excess;
            est.set(x.l.id, left);
            inRecon.add(x.l.id);
            recon.push({ l: x.l, maybeSold: false, est: left, stock, lotSum });
            excess = 0;
          }
        }
      }
    }

    // Bước 2: dự báo FEFO cộng dồn. Danh sách tính dồn gồm mọi lô còn trên kệ, không lọc theo mốc báo.
    if (!d || d.sold == null || d.span == null || d.span < MIN_SPAN) continue;
    const rate = d.sold / d.span;
    const seq = lots
      .filter(x => !gone.has(x.l.id) && x.l.expiry_note !== 'action_date' && daysLeft(x.l.expiry_date, today) >= 0)
      .map(x => ({ x, t: targetOf(x.l, x.a) }))
      .sort((a, b) => a.x.l.expiry_date.localeCompare(b.x.l.expiry_date) || (a.t?.date ?? '').localeCompare(b.t?.date ?? ''));
    let before = 0;
    for (const { x, t } of seq) {
      const qty = est.get(x.l.id) ?? Math.max(0, x.l.qty);
      if (t) {
        const n = daysLeft(t.date, today);
        if (n >= 0 && n <= HORIZON_DAYS && !shown.has(x.l.id) && !inRecon.has(x.l.id)) {
          const left = qty - Math.min(qty, Math.max(0, rate * n - before));
          if (Math.round(left) >= 1) slow.push({ l: x.l, left, target: t.date, targetKind: t.kind, rate, span: d.span });
        }
      }
      // Lô trước chỉ tính phần nó thật sự bán được tới khi rời kệ (báo trả xong hoặc hết HSD).
      const leave = x.l.status === 'on_shelf' && x.a.kind === 'return' && daysLeft(x.a.date, today) >= 0 ? x.a.date : x.l.expiry_date;
      before += Math.min(qty, Math.max(0, rate * daysLeft(leave, today) - before));
    }
  }

  recon.sort((a, b) => a.l.expiry_date.localeCompare(b.l.expiry_date));
  slow.sort((a, b) => a.target.localeCompare(b.target));
  return { recon, slow };
}

// Tồn kho cả cửa hàng của sản phẩm, hiện cạnh từng lô: "Tồn 5"; số liệu quá 3 ngày thì kèm ngày "Tồn 5 (05/12)".
// null: bản sao cũ trên máy chưa có cột tồn. "Tồn —": sản phẩm không có trong file tồn.
export function stockText(p: { stock_qty?: number | null; stock_at?: string | null } | null | undefined, today = new Date()): { text: string; out: boolean } | null {
  if (!p || p.stock_qty === undefined) return null;
  if (p.stock_qty === null) return { text: 'Tồn —', out: false };
  const q = Number(p.stock_qty), old = p.stock_at && !fresh(p.stock_at, today);
  return { text: `Tồn ${num(q)}${old ? ` (${fmt(iso(new Date(p.stock_at!))).slice(0, 5)})` : ''}`, out: q <= 0 };
}

export const targetLabel = (k: TargetKind) => k === 'return' ? 'ngày báo trả' : k === 'discount' ? 'ngày dán giảm giá' : 'HSD';

// "Tồn D365 6 · các lô ghi 13 · lô này có thể đã bán hết"
export function reconMeta(r: Recon<FcLot>): string {
  const base = `Tồn D365 ${num(r.stock)} · các lô ghi ${num(r.lotSum)}`;
  return r.maybeSold ? `${base} · lô này có thể đã bán hết` : `${base} · lô này có thể chỉ còn ~${num(r.est ?? 0)}`;
}

// "Dự kiến dư ~10/30 cái đến ngày báo trả 25/12/2026 · bán 1/ngày"
export function slowMeta(s: Slow<FcLot>): string {
  const rate = s.rate === 0 ? `${s.span} ngày không bán được cái nào` : `bán ${num(s.rate)}/ngày`;
  return `Dự kiến dư ~${num(Math.round(s.left))}/${num(s.l.qty)} cái đến ${targetLabel(s.targetKind)} ${fmt(s.target)} · ${rate}`;
}
