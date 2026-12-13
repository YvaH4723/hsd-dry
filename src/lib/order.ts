// Đặt hàng: xếp loại từng sản phẩm theo tồn + số bán, gợi ý số lượng đặt, gợi ý NCC cần đặt.
// Số bán là ước lượng từ các file tồn kho (tồn giảm giữa 2 lần nhập ≈ đã bán), cùng cách tính với trang Hàng bán chạy.
import { unaccent } from './cadencia.ts';

export interface Stat { sold: number; span: number }        // span: số ngày có số liệu trong khoảng xét
export type Tag = 'out' | 'low' | 'fast' | 'slow' | 'new';
export interface Info { stock: number; rate: number | null; days: number | null; tag: Tag | null; suggest: number | null }

export const STAT_DAYS = 14;          // xét số bán 14 ngày gần nhất
export const MIN_SPAN = 3;            // dưới 3 ngày số liệu: chưa đủ để tính tốc độ bán
export const LOW_DAYS = 7;            // tồn chỉ đủ dưới 7 ngày bán = sắp hết
export const FAST = 1;                // bán từ 1 cái/ngày = bán chạy
export const LATE_DAYS = 14;          // đặt quá 14 ngày chưa thấy hàng về: nhắc

export const TAG_TEXT: Record<Tag, string> = { out: 'Hết hàng', low: 'Sắp hết', fast: 'Bán chạy', slow: 'Bán chậm', new: 'Chưa đủ số liệu' };
const RANK: Record<Tag, number> = { out: 0, low: 1, fast: 2, new: 3, slow: 4 };
export const tagRank = (t: Tag | null) => t ? RANK[t] : 5;

// cover: số ngày cần đủ hàng (Cài đặt). Gợi ý = tốc độ bán × cover − tồn, làm tròn lên; không cần đặt thì 0.
export function classify(stockQty: number | null | undefined, s: Stat | undefined, cover: number): Info {
  const stock = Math.max(0, Number(stockQty) || 0);
  if (!s) return { stock, rate: null, days: null, tag: null, suggest: null };
  if (stock <= 0 && s.sold > 0) {
    const rate = s.span >= MIN_SPAN ? s.sold / s.span : null;
    return { stock, rate, days: 0, tag: 'out', suggest: rate ? Math.ceil(rate * cover) : null };
  }
  if (s.span < MIN_SPAN) return { stock, rate: null, days: null, tag: 'new', suggest: null };
  const rate = s.sold / s.span, days = rate > 0 ? stock / rate : null;
  const tag: Tag | null = rate >= FAST && days! < LOW_DAYS ? 'low' : rate >= FAST ? 'fast' : s.sold === 0 && stock > 0 && s.span >= LOW_DAYS ? 'slow' : null;
  return { stock, rate, days, tag, suggest: rate > 0 ? Math.max(0, Math.ceil(rate * cover - stock)) : 0 };
}

// "Tồn 13 · bán 2,1/ngày · đủ 6 ngày"
export const num = (n: number) => n >= 10 ? Math.round(n).toLocaleString('vi-VN') : n.toLocaleString('vi-VN', { maximumFractionDigits: 1 });
export function infoText(i: Info): string {
  const parts = [`Tồn ${num(i.stock)}`];
  if (i.rate != null) parts.push(`bán ${num(i.rate)}/ngày`);
  if (i.days != null && i.rate) parts.push(i.days === 0 ? 'đã hết' : `đủ ${num(i.days)} ngày`);
  if (i.tag === 'slow') parts.push(`${STAT_DAYS} ngày không bán được cái nào`);
  return parts.join(' · ');
}

// Tên file đặt hàng: tên NCC đứng đầu vì Zalo cắt bớt khúc giữa tên file. Bỏ "Công ty TNHH Thương mại…" ở đầu cho lộ tên riêng.
const CO = /^(cong ty|cty|chi nhanh|tnhh|co phan|cp|mtv|(mot|hai) thanh vien|thuong mai|tm|dich vu|dv|san xuat|sx|xuat nhap khau|xnk|thuc pham|tp|hang tieu dung|phan phoi|phat trien|dau tu|nong nghiep|hop tac xa|cn|va) /;
export function orderFile(name: string, code: string, ymd: string): string {
  let s = unaccent(name).replace(/[^a-z0-9]+/g, ' ').trim();
  while (CO.test(s)) s = s.replace(CO, '');
  const ncc = s.replace(/\b[a-z]/g, c => c.toUpperCase()).slice(0, 40).trim();
  return [ncc, code.replace(/[^\w-]/g, ''), 'dat-hang', ymd].filter(Boolean).join('-').replace(/ /g, '-') + '.xlsx';
}

// Gợi ý NCC cần đặt: đếm món hết hàng / sắp hết / bán chạy của từng NCC (chỉ hàng đang bán).
export interface VendorHint { vendorId: string; out: number; low: number; fast: number }
export function vendorHints(ps: { vendor_id: string | null; stock_qty?: number | null; id: string }[], stats: Map<string, Stat>, cover: number): VendorHint[] {
  const m = new Map<string, VendorHint>();
  for (const p of ps) {
    if (!p.vendor_id) continue;
    const t = classify(p.stock_qty, stats.get(p.id), cover).tag;
    if (t !== 'out' && t !== 'low' && t !== 'fast') continue;
    const h = m.get(p.vendor_id) ?? { vendorId: p.vendor_id, out: 0, low: 0, fast: 0 };
    h[t]++;
    m.set(p.vendor_id, h);
  }
  return [...m.values()].sort((a, b) => (b.out + b.low) - (a.out + a.low) || b.fast - a.fast);
}
