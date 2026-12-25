// Chuẩn hóa một dòng file GTB Cadencia và so với danh mục hiện có để làm màn xem trước nhập file.
import { normVendor } from './terms.ts';

export interface CatalogItem {
  ax: string; name: string; nameSearch: string; brand: string; vendorCode: string; vendorName: string;
  price: number | null; group: 'sweet' | 'salty' | null; category: string; barcodes: string[];
}

export const unaccent = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

// Tìm theo đầu từ (không dấu): "hoi" khớp "hồi", "hội" nhưng không khớp "khói", "chơi"; "que" không khớp "Squeaky".
// Chữ gõ chỉ giữ a-z0-9: dùng thẳng được trong bộ lọc gửi máy chủ.
export const searchWords = (q: string) => unaccent(q).split(/[^a-z0-9]+/).filter(Boolean);
export const wordsHit = (text: string, words: string[]) => {
  const t = ' ' + text.replace(/[^a-z0-9]+/g, ' ');
  return words.every(w => t.includes(' ' + w));
};

const stripCode = (s: unknown) => String(s ?? '').replace(/^\d+\s*-\s*/, '').trim();

// "Undefined" = chưa có mã. Mã 11–12 số (UPC, file hay mất số 0 đầu) lưu thêm bản 12 và 13 số
// để camera đọc ra kiểu nào cũng khớp.
export function barcodesOf(v: unknown): string[] {
  const s = String(v ?? '').trim();
  if (!s || /^undefined$/i.test(s)) return [];
  return /^\d{11,12}$/.test(s) ? [...new Set([s, s.padStart(12, '0'), s.padStart(13, '0')])] : [s];
}

export function mapRow(r: Record<string, unknown>): CatalogItem {
  const name = String(r['Description'] ?? '').trim();
  const sub = String(r['Sub.Department'] ?? '');
  const price = r['Price'] == null || r['Price'] === '' ? null : Math.round(Number(String(r['Price']).replace(/[,\s]/g, '')));
  return {
    ax: String(r['AX Code'] ?? '').trim().toUpperCase(), name, nameSearch: unaccent(name),
    brand: String(r['Brand Name'] ?? '').trim(),
    vendorCode: normVendor(r['Vendor']), vendorName: String(r['Suppliers'] ?? '').trim(),
    price: Number.isFinite(price) ? price : null,
    group: sub.startsWith('10101') ? 'sweet' : sub.startsWith('10102') ? 'salty' : null,
    category: stripCode(r['Category']), barcodes: barcodesOf(r['Bar Code']),
  };
}

export interface Existing { id?: string; ax: string; name: string; brand?: string | null; price: number | null; vendorCode: string; active: boolean; keep?: boolean; category?: string | null }
export interface Preview {
  mode?: 'gtb' | 'tb'; skipped?: number;
  added: CatalogItem[]; updated: { item: CatalogItem; changes: string[] }[]; unchanged: number;
  hidden: Existing[]; errors: { row: number; reason: string }[];
}

// Khớp theo AX Code. Nhập lại chỉ đổi tên/giá/NCC (không đụng lô, ảnh, kệ). Không còn trong file -> ẩn, không xóa.
export function diffCatalog(rows: Record<string, unknown>[], existing: Existing[]): Preview {
  const old = new Map(existing.map(e => [e.ax, e]));
  const seenAx = new Set<string>(), seenBc = new Map<string, string>();
  const p: Preview = { added: [], updated: [], unchanged: 0, hidden: [], errors: [] };
  rows.forEach((r, i) => {
    const it = mapRow(r), row = i + 1;
    if (!it.ax) return p.errors.push({ row, reason: 'Thiếu AX Code' });
    if (seenAx.has(it.ax)) return p.errors.push({ row, reason: `AX Code ${it.ax} lặp` });
    seenAx.add(it.ax);                       // có trong file thì không bị ẩn, kể cả khi dòng đó lỗi
    if (!it.name) return p.errors.push({ row, reason: 'Thiếu tên' });
    const clash = it.barcodes.find(b => seenBc.has(b));
    if (clash) return p.errors.push({ row, reason: `Mã vạch ${clash} trùng với ${seenBc.get(clash)}` });
    it.barcodes.forEach(b => seenBc.set(b, it.ax || it.name));
    const e = old.get(it.ax);
    if (!e) return p.added.push(it);
    if (!it.brand && e.brand && (e.vendorCode === it.vendorCode || !e.vendorCode || e.vendorCode.startsWith('TB-'))) it.brand = e.brand;   // file để trống nhãn thì giữ nhãn đã đặt tay (vd. Monge → điều khoản 1 năm)
    const changes = [
      e.name !== it.name && 'tên', e.price !== it.price && 'giá', e.vendorCode !== it.vendorCode && 'NCC', e.brand != null && (e.brand || '') !== (it.brand || '') && 'nhãn', !!it.category && (e.category || '') !== it.category && 'nhóm', !e.active && 'bán lại',
    ].filter(Boolean) as string[];
    changes.length ? p.updated.push({ item: it, changes }) : p.unchanged++;
  });
  // Chỉ ẩn trong các nhóm hàng (Category) mà file này có: file Dry Salt/Sweet không ẩn hàng DHP/NF và ngược lại.
  // Sản phẩm chuyển từ ExpiryDay / tạo trong app (keep) không bị ẩn dù không có trong file.
  const cats = new Set(rows.map(r => mapRow(r).category).filter(Boolean));
  p.hidden = existing.filter(e => e.active && !e.keep && !seenAx.has(e.ax) && cats.has(e.category ?? ''));
  return p;
}

// File "Cadencia tổng TB" (cả cửa hàng): Product number = mã AX, không có mã vạch, NCC chỉ có tên.
// Lấy hàng của TẤT CẢ các quầy (dùng app tra giá, quét mã mọi món). File này chỉ BỔ SUNG: thêm sản phẩm app chưa có (để ở trạng thái
// "không có trong Cadencia" như lần gộp trước), điền NCC / giá còn trống. Không sửa tên, không ẩn sản phẩm nào.
export const TB_COL = 'Product number';
export const vendorKey = (s: unknown) => unaccent(String(s ?? '')).replace(/[^a-z0-9]/g, '');
export const tbVendorCode = (name: string) => {
  let h = 0; for (const c of vendorKey(name)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return 'TB-' + h.toString(36).toUpperCase();
};
export function diffTB(rows: Record<string, unknown>[], existing: Existing[], codeOfName: Map<string, string>): Preview {
  const old = new Map(existing.map(e => [e.ax, e]));
  const seen = new Set<string>();
  const p: Preview = { mode: 'tb', skipped: 0, added: [], updated: [], unchanged: 0, hidden: [], errors: [] };
  rows.forEach((r, i) => {
    const row = i + 2;
    const ax = String(r[TB_COL] ?? '').trim().toUpperCase(), name = String(r['Product name'] ?? '').trim();
    if (!ax) return p.errors.push({ row, reason: 'Thiếu mã AX' });
    if (!name) return p.errors.push({ row, reason: 'Thiếu tên' });
    if (seen.has(ax)) return p.errors.push({ row, reason: `Mã AX ${ax} lặp` });
    seen.add(ax);
    const vendorName = String(r['SUPPLIER'] ?? '').trim();
    const price = Math.round(Number(String(r['PRICE'] ?? '').replace(/[,\s]/g, '')));
    const sub = String(r['col6'] ?? '');
    const it: CatalogItem = {
      ax, name, nameSearch: unaccent(name), brand: '', vendorName,
      vendorCode: vendorName ? codeOfName.get(vendorKey(vendorName)) ?? tbVendorCode(vendorName) : '',
      price: Number.isFinite(price) && price > 0 ? price : null,
      group: sub.startsWith('10101') ? 'sweet' : sub.startsWith('10102') ? 'salty' : null, category: stripCode(sub), barcodes: [],
    };
    const e = old.get(ax);
    if (!e) return p.added.push(it);
    const changes = [!e.vendorCode && it.vendorCode && 'thêm NCC', e.price == null && it.price != null && 'thêm giá'].filter(Boolean) as string[];
    if (!changes.length) return p.unchanged++;
    p.updated.push({ item: { ...it, name: e.name, vendorCode: e.vendorCode || it.vendorCode, price: e.price ?? it.price }, changes });
  });
  return p;
}

// Gõ có dấu ("phở") thì chỉ giữ tên đúng dấu, bỏ "phô mai", "Phổ Nhĩ"…; không có món nào đúng dấu thì giữ nguyên.
// Tên có chữ không dấu khớp (tên tiếng Anh "Pho Bo") thì vẫn giữ. Dấu kiểu cũ/mới (hoà/hòa, khoẻ/khỏe, thuý/thúy) coi như nhau.
const TONE = '[\u0300\u0301\u0303\u0309\u0323]';
const vn = (x: string) => x.normalize('NFD').toLowerCase()
  .replace(new RegExp(`([o])([ae])(${TONE})(?![\\p{L}\\p{M}])`, 'gu'), '$1$3$2')
  .replace(new RegExp(`(^|[^q])(u)(y)(${TONE})(?![\\p{L}\\p{M}])`, 'gu'), '$1$2$4$3');   // không dùng lookbehind: iOS < 16.4 trắng trang
export function byAccent<T extends { name: string; name_vi?: string | null }>(list: T[], q: string): T[] {
  if (unaccent(q) === q.toLowerCase()) return list;
  const words = vn(q).split(/\s+/).filter(Boolean), esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = words.map(w => new RegExp('(^|[^\\p{L}\\p{M}\\p{N}])' + esc(w) + '(?!\\p{M})', 'u'));   // đầu từ; "phô" không khớp "phổ" (thêm dấu thanh)
  const en = words.map(w => new RegExp(`(^|[^\\p{L}])${esc(unaccent(w))}(?![\\p{L}\\p{M}])`, 'u'));   // tên tiếng Anh: khớp nguyên từ ("tôm" ≠ Tomato)
  const hit = list.filter(p => {
    const t = `${p.name} ${p.name_vi ?? ''}`, v = vn(t), plain = (p.name_vi ? p.name : t).normalize('NFC').toLowerCase();   // khớp kiểu tiếng Anh chỉ trên tên gốc: "quế" không ra "Bánh que"
    return words.every((w, i) => unaccent(w) === w || re[i].test(v) || en[i].test(plain));
  });
  return hit.length ? hit : list;
}

// Master Data of Product: AX → tên Việt trên tem giá (bỏ dòng không có tên Việt hoặc tên Việt trùng tên Anh).
export const masterVi = (rows: Record<string, unknown>[]) => {
  const out = new Map<string, string>();
  for (const r of rows) {
    const ax = String(r['Product ID'] ?? '').trim().toUpperCase();
    const vi = String(r['Product Name Vi Price Tag'] || r['Product Name Vi E Invoice'] || '').normalize('NFC').trim();
    if (ax && vi && !/^(invalid|na|n\/a)$/i.test(vi) && vi.toLowerCase() !== String(r['Product Name'] ?? '').trim().toLowerCase()) out.set(ax, vi);
  }
  return out;
};

// Hàng thuộc quầy (chủ dự án chốt 15/12): Dry Food 101, cả nhóm 3 - DHP, đồ nhà 402.
// Không thuộc quầy: nước uống, hàng tươi (rau củ quả, thịt, phô mai…), cả nhóm 401 (hộp quà, túi).
export const isDry = (l1: string, l2: string) => /^3 - /.test(l1) || /^(101|402)\b/.test(l2);
// Bảng giá chỉ lưu tên nhóm cấp 3: nhận ra nước uống, hộp quà, túi theo tên. Tên lạ thì coi như của quầy (thà cho qua còn hơn chặn nhầm).
export const notDryCat = (cat: string | null | undefined) =>
  /^(BEER|CIDER|SPIRITS|WINE|CHAMPAGNE|WATER|SYRUP|JUICE|CARBONATED SOFT DRINK|STILL SOFT DRINK|HAM & CHEESE BOX|(HAMPER|MOONCAKE|PERMANENT) \w+)$/i.test((cat ?? '').trim());

// Master Data: dòng tra giá cho cả cửa hàng. Bỏ hàng tươi (102 - FRESH FOOD: rau củ quả, thịt, hải sản, sữa mát, đông lạnh, bánh mì, đồ nguội),
// nhóm không bán (POSM, thiết bị, hàng dùng nội bộ…), món bị khóa trên POS và món chưa có giá Hà Nội.
// Riêng hàng của quầy có mã vạch thì luôn giữ (kể cả đã ngừng nhập, bị khóa, chưa có giá) để quét là ra; chưa có giá thì ghi 0.
const SELL = /^[1-5] - /;
export const masterPrices = (rows: Record<string, unknown>[]) => {
  const out = new Map<string, { ax_code: string; name: string; name_vi: string | null; name_search: string; price: number; unit: string | null; category: string | null; codes: string[] }>();
  for (const r of rows) {
    const ax = String(r['Product ID'] ?? '').trim().toUpperCase(), price = Math.round(Number(String(r['Hanoi Sales Price'] ?? '').replace(/[\s,]/g, '')) || 0);   // "125,000" dạng chữ
    const l1 = String(r['Category Name Level 1'] ?? ''), l2 = String(r['Category Name Level 2'] ?? ''), codes = barcodesOf(r['Product Barcode']);
    if (!ax || !SELL.test(l1) || l2.startsWith('102 ')) continue;
    if ((price <= 0 || /^blocked/i.test(String(r['Is Blocked On Pos'] ?? ''))) && !(codes.length && isDry(l1, l2))) continue;
    const name = String(r['Product Name'] ?? '').trim(), vi = String(r['Product Name Vi Price Tag'] || '').normalize('NFC').trim();
    const name_vi = vi && !/^(invalid|na|n\/a)$/i.test(vi) && vi.toLowerCase() !== name.toLowerCase() ? vi : null;
    const unit = String(r['Hanoi Sales Unit Id'] ?? '').trim().toUpperCase();
    out.set(ax, {
      ax_code: ax, name, name_vi, name_search: unaccent(`${name_vi ?? ''} ${name}`), price: Math.max(0, price),
      unit: unit && unit !== 'PCS' ? unit : null,
      category: String(r['Category Name Level 3'] ?? '').replace(/^\d+ - /, '') || null,
      codes,
    });
  }
  return [...out.values()];
};
