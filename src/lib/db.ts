import { useEffect, useState } from 'react';
import { supabase } from '../supabase.ts';
import { byAccent, searchWords, unaccent } from './cadencia.ts';
import { saveTerms, auditOffline, codeVariants, fetchAll, isNet, localAddCodes, localPriceByCode, localPriceSearch, localByVendor, localFindByCode, localSearch, localShelves, localTerms, localVendors } from './offline.ts';
export { BATCH_COLS, codeVariants, fetchAll } from './offline.ts';

export interface Product {
  id: string; ax_code: string | null; name: string; name_vi?: string | null; brand: string | null; price: number | null; active: boolean;
  category: string | null; vendor_id: string | null; no_return: boolean; sanh_dieu: boolean; stock_qty?: number | null; stock_at?: string | null;
  vendors?: { code: string; name: string } | null; barcodes?: { code: string }[];
}
export interface Shelf { id: string; name: string; qr_code: string; sort_order: number; zone_id?: string | null }
export const PRODUCT_COLS = 'id,ax_code,name,name_vi,brand,price,active,category,vendor_id,no_return,sanh_dieu,stock_qty,stock_at,vendors(code,name),barcodes(code)';

const ok = <T,>(r: { data: T | null; error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); return r.data; };

// Mất mạng thì tìm trong bản sao trên máy.
export async function findByCode(store: string, raw: string): Promise<Product | null> {
  const c = raw.trim();
  try {
    if (/^\d{6,14}$/.test(c)) {
      const d = ok(await supabase.from('barcodes').select(`products!inner(${PRODUCT_COLS})`).eq('store_id', store).is('products.deleted_at', null).in('code', codeVariants(c)).is('deleted_at', null).limit(1));
      if (d?.[0]) return (d[0] as any).products;
      // Mã chưa gắn nhưng có trong bảng giá (Master Data) và cùng mã AX với một sản phẩm của quầy: nhận luôn, gắn mã cho lần sau.
      const pi = ok(await supabase.from('price_items').select('ax_code').eq('store_id', store).overlaps('codes', codeVariants(c)).limit(1));
      if (pi?.[0]) {
        const m = ok(await supabase.from('products').select(PRODUCT_COLS).eq('store_id', store).eq('ax_code', (pi[0] as any).ax_code).is('deleted_at', null).limit(1));
        if (m?.[0]) {
          const p = m[0] as unknown as Product;
          const { error } = await supabase.from('barcodes').insert({ store_id: store, product_id: p.id, code: c });   // chỉ xem: không gắn được, vẫn trả sản phẩm
          if (error) return p;
          localAddCodes(p.id, [c]).catch(() => {});   // mất mạng sau đó vẫn quét ra (bộ nhớ máy chỉ làm mới 6 giờ/lần)
          return { ...p, barcodes: [...(p.barcodes ?? []), { code: c }] };
        }
      }
    }
    const d = ok(await supabase.from('products').select(PRODUCT_COLS).eq('store_id', store).ilike('ax_code', c.replace(/[%_*,()]/g, '')).is('deleted_at', null).limit(1));
    if (d?.[0]) return d[0] as unknown as Product;
    if (!/^\d+$/.test(c)) {
      const b = ok(await supabase.from('barcodes').select(`products!inner(${PRODUCT_COLS})`).eq('store_id', store).is('products.deleted_at', null).eq('code', c).is('deleted_at', null).limit(1));
      if (b?.[0]) return (b[0] as any).products;
    }
    return null;
  } catch (e) { if (isNet(e)) return localFindByCode(c); throw e; }
}

// Tra giá ngoài quầy Dry (bảng price_items, từ file Master Data). Mất mạng / mạng treo quá 8 giây: tra bảng giá lưu trên máy.
const offlineErr = (e: unknown) => isNet(e) || /abort|timeout|timed out/i.test(`${(e as any)?.name ?? ''} ${(e as any)?.message ?? e}`);
export interface PriceItem { ax_code: string; name: string; name_vi: string | null; price: number; unit: string | null; category: string | null; stock_qty?: number | null; stock_at?: string | null }
// Hàng ngoài danh mục quầy (chỉ có trong bảng giá): đưa vào danh mục để nhập lô (hàm 040). Cần mạng.
export async function adoptPriceItem(store: string, ax: string, code?: string): Promise<Product> {
  const codes = code ? (/^\d{11,12}$/.test(code) ? codeVariants(code) : [code]) : [];
  const { data, error } = await supabase.rpc('adopt_price_item', { p_store: store, p_ax: ax, p_codes: codes });
  if (error) {
    if (/adopt_price_item|PGRST202|schema cache/i.test(error.message + (error as any).code)) throw new Error('Máy chủ chưa cập nhật (cần chạy supabase/040_adopt_price_item.sql). Báo quản lý.');
    if (/xóa \/ khôi phục/.test(error.message)) throw new Error('Món này đã bị dọn khỏi danh mục, cần quản lý mở lại. Nhờ quản lý quét và thêm.');
    throw error;
  }
  const p = await supabase.from('products').select(PRODUCT_COLS).eq('id', data as string).single();
  if (p.error) throw p.error;
  localAddCodes((p.data as any).id, codes).catch(() => {});
  return p.data as unknown as Product;
}
const PRICE_COLS = 'ax_code,name,name_vi,price,unit,category,stock_qty,stock_at';
export async function priceByCode(store: string, code: string): Promise<PriceItem | null> {
  try { return await priceByCodeNet(store, code); }
  catch (e) { if (offlineErr(e)) return localPriceByCode(code); throw e; }
}
async function priceByCodeNet(store: string, code: string): Promise<PriceItem | null> {
  const c = code.trim();
  const q = supabase.from('price_items').select(PRICE_COLS).eq('store_id', store).order('ax_code').abortSignal(AbortSignal.timeout(8000));
  const r = /^\d{6,14}$/.test(c) ? await q.overlaps('codes', codeVariants(c)).limit(1) : await q.ilike('ax_code', c.replace(/[%_*,()]/g, '')).limit(1);
  return (ok(r) as PriceItem[] | null)?.[0] ?? null;
}
export async function priceSearch(store: string, q: string, limit = 20): Promise<PriceItem[]> {
  const s = q.trim().replace(/[,()*%"\\]/g, ' ').trim(), words = searchWords(s);
  if (!words.length) return [];
  if (/^\d{6,14}$/.test(s)) { const p = await priceByCode(store, s); return p ? [p] : []; }
  try { return await priceSearchNet(store, s, words, limit); }
  catch (e) {
    if (!offlineErr(e)) throw e;
    const list = await localPriceSearch(s), hit = byAccent(list, s);
    return (unaccent(s) !== s.toLowerCase() && hit === list ? [] : hit).slice(0, limit);
  }
}
async function priceSearchNet(store: string, s: string, words: string[], limit: number): Promise<PriceItem[]> {
  const byName = words.map(w => `name_search.imatch.\\m${w}`).join(',');   // \m: đầu từ (xem searchWords)
  const accented = unaccent(s) !== s.toLowerCase();
  const r = await supabase.from('price_items').select(PRICE_COLS).eq('store_id', store).or(`and(${byName}),ax_code.ilike.${words[0]}*`).order('name')
    .limit(accented ? 1000 : limit).abortSignal(AbortSignal.timeout(8000));
  const list = (ok(r) as PriceItem[] | null) ?? [], hit = byAccent(list, s);
  return (accented && hit === list ? [] : hit).slice(0, limit);   // gõ có dấu mà không món nào đúng dấu: đừng trả cả danh sách không liên quan
}

// Mọi sản phẩm có mã vạch khớp (mã 12/13 số), mỗi sản phẩm một lần.
type Res = { data: Product[]; error: { message: string } | null };
const fromLocal = async (f: () => Promise<Product[]>): Promise<Res> => {
  try { return { data: await f(), error: null }; } catch (e: any) { return { data: [], error: { message: e.message } }; }
};

export async function searchByCode(store: string, code: string): Promise<Res> {
  const r = await supabase.from('barcodes').select(`products!inner(${PRODUCT_COLS})`).eq('store_id', store).is('products.deleted_at', null).in('code', codeVariants(code)).is('deleted_at', null);
  if (r.error && isNet(r.error)) return fromLocal(async () => { const p = await localFindByCode(code); return p ? [p] : []; });
  const list = (r.data ?? []).map((b: any) => b.products).filter((p: any, i: number, a: any[]) => p && a.findIndex(x => x?.id === p.id) === i);
  return { data: list, error: r.error };
}

// Tìm theo tên (Việt hoặc gốc, không dấu, từ nào trước cũng được) hoặc đầu mã AX.
export async function searchProducts(store: string, q: string, limit = 50, vendorId?: string): Promise<Res> {
  const s = q.trim().replace(/[,()*%"\\]/g, ' ').trim();
  const words = searchWords(s);
  if (!words.length) return { data: [], error: null };
  const byName = words.map(w => `name_search.imatch.\\m${w}`).join(',');   // \m: đầu từ (xem searchWords)
  let qb = supabase.from('products').select(PRODUCT_COLS).eq('store_id', store).is('deleted_at', null);
  if (vendorId) qb = qb.eq('vendor_id', vendorId);
  const accented = unaccent(s) !== s.toLowerCase(), n = accented ? 1000 : limit;   // gõ có dấu: lấy rộng rồi lọc đúng dấu
  const r = await qb.or(`and(${byName}),ax_code.ilike.${words[0]}*`).order('active', { ascending: false }).order('name').limit(n);
  if (r.error && isNet(r.error)) return fromLocal(async () => byAccent((await localSearch(s, 100000)).filter(p => !vendorId || p.vendor_id === vendorId), s).slice(0, limit));
  return { data: byAccent((r.data as unknown as Product[]) ?? [], s).slice(0, limit), error: r.error };
}

// NCC và toàn bộ sản phẩm của một NCC (mất mạng thì lấy trong bản sao trên máy).
export interface Vendor { id: string; code: string; name: string }
export async function listVendors(store: string): Promise<Vendor[]> {
  try {
    return await fetchAll<Vendor>((a, b) => supabase.from('vendors').select('id,code,name').eq('store_id', store).is('deleted_at', null).order('name').range(a, b));
  } catch (e) { if (isNet(e)) return (await localVendors()).sort((a, b) => a.name.localeCompare(b.name)); throw e; }
}
export async function vendorProducts(store: string, vendorId: string): Promise<Product[]> {
  const byName = (a: Product, b: Product) => Number(b.active) - Number(a.active) || pname(a).localeCompare(pname(b), 'vi');
  try {
    return (await fetchAll<Product>((a, b) => supabase.from('products').select(PRODUCT_COLS).eq('store_id', store).eq('vendor_id', vendorId).is('deleted_at', null).order('id').range(a, b) as any)).sort(byName);
  } catch (e) { if (isNet(e)) return (await localByVendor(vendorId)).sort(byName); throw e; }
}

export const audit = (store: string, batch_id: string, action: string, before: unknown, after: unknown) => { auditOffline(store, batch_id, action, before, after); };

// Danh sách kệ, khu luôn xếp theo chữ cái tiếng Việt (không phân biệt hoa thường), số theo giá trị, cho dễ tìm.
const byName = <T extends { name: string }>(a: T[]): T[] => [...a].sort((x, y) => x.name.localeCompare(y.name, 'vi', { sensitivity: 'base', numeric: true }));
export function useShelves(store: string) {
  const [shelves, setShelves] = useState<Shelf[]>([]);
  const reload = () => supabase.from('shelves').select('*').eq('store_id', store).is('deleted_at', null)
    .order('sort_order').order('name').then(async ({ data, error }) => setShelves(byName(error && isNet(error) ? await localShelves() : (data as Shelf[]) ?? [])));
  useEffect(() => { reload(); }, [store]);
  return { shelves, reload };
}

// Khu (Bánh kẹo, Mỹ phẩm…): lưu thêm trên máy để mất mạng vẫn lọc được.
export interface Zone { id: string; name: string }
const ZONES = 'hsd.zones';
export function useZones(store: string) {
  const [zones, setZones] = useState<Zone[]>(() => { try { return byName<Zone>(JSON.parse(localStorage.getItem(ZONES) ?? '[]')); } catch { return []; } });
  const reload = () => supabase.from('zones').select('id,name').eq('store_id', store).is('deleted_at', null).order('sort_order').order('name')
    .then(({ data, error }) => { if (error) return; setZones(byName(data as Zone[])); try { localStorage.setItem(ZONES, JSON.stringify(data)); } catch { /* */ } });
  useEffect(() => { reload(); }, [store]);
  return { zones, reload };
}
// Lọc lô theo khu: 'all' | 'mine' (khu của tôi) | id một khu. Lô chưa gắn kệ / kệ chưa có khu: luôn hiện ở "Khu của tôi".
export function zoneFilter(value: string, mine: string[], shelves: Shelf[]) {
  if (value === 'all') return () => true;
  const zoneOf = new Map(shelves.map(s => [s.id, s.zone_id ?? null]));
  const set = new Set(value === 'mine' ? mine : [value]);
  return (l: { shelf_id?: string | null }) => { const z = l.shelf_id ? zoneOf.get(l.shelf_id) ?? null : null; return z ? set.has(z) : value === 'mine'; };
}

// Tên thành viên theo user_id (hiện "ai thêm, ai sửa" ở lô). Tải một lần, lưu trên máy để mất mạng vẫn hiện.
// RLS chỉ cho đọc thành viên cùng cửa hàng nên không cần lọc store.
const NAMES = 'hsd.names';
let names: Record<string, string> = (() => { try { return JSON.parse(localStorage.getItem(NAMES) ?? '{}'); } catch { return {}; } })();
let namesP: PromiseLike<unknown> | null = null, namesAt = 0;
export function useNames() {
  const [, bump] = useState(0);
  useEffect(() => {
    if (Date.now() - namesAt > 300_000) { namesP = null; namesAt = Date.now(); }   // tải lại sau 5 phút: thành viên mới duyệt cũng có tên
    const p = namesP ??= supabase.from('members').select('user_id,name').then(({ data }) => {
      if (!data) { namesP = null; return; }                     // mất mạng: dùng bản đã lưu, lần sau thử lại
      names = Object.fromEntries(data.map(m => [m.user_id, m.name]));
      try { localStorage.setItem(NAMES, JSON.stringify(names)); } catch { /* */ }
    });
    let live = true;
    p.then(() => live && bump(n => n + 1));
    return () => { live = false; };
  }, []);
  return names;
}

export const money = (n: number | null) => n == null ? '' : Number(n).toLocaleString('vi-VN') + 'đ';

// Điều khoản + cài đặt của cửa hàng (mốc giảm giá, số ngày báo trả sớm cho an toàn).
// Tải một lần, mọi màn dùng chung; sửa điều khoản / cài đặt thì gọi reloadTerms().
import { indexTerms, type Cfg, type Term } from './action.ts';
export const settingsOf = (s: any) => ({ discountDays: s?.discount_days ?? 45, returnBuffer: s?.return_buffer_days ?? 5 });
let termsCache: { store: string; at: number; p: Promise<Cfg> } | null = null;
const termSubs = new Set<() => void>();
async function fetchTerms(store: string): Promise<Cfg> {
  try {
    const [t, s] = await Promise.all([
      fetchAll<Term>((a, b) => supabase.from('terms').select('vendor_id,brand,product_id,action,days,pct,raw_text,needs_review').eq('store_id', store).is('deleted_at', null).order('id').range(a, b)),
      supabase.from('stores').select('*').eq('id', store).single().then(ok),
    ]);
    saveTerms(t, s).catch(() => {});        // mất mạng mở lại app vẫn đúng điều khoản / cài đặt mới
    return { idx: indexTerms(t), ...settingsOf(s) };
  } catch (e) {
    // Mất mạng, hay máy chủ tạm lỗi (5xx, hết phiên): dùng bản lưu trên máy, không thì báo lỗi chứ không tính với bảng rỗng.
    const l = await localTerms().catch(() => null);
    if (l?.terms?.length) return { idx: indexTerms(l.terms), ...settingsOf(l.store) };
    throw e;
  }
}
export function reloadTerms() { termsCache = null; termSubs.forEach(f => f()); }
export function useTerms(store: string): (Cfg & { reload: () => void }) | null {
  const [state, setState] = useState<Cfg | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    const bump = () => setN(x => x + 1);
    termSubs.add(bump);
    return () => { termSubs.delete(bump); };
  }, []);
  useEffect(() => {
    if (!termsCache || termsCache.store !== store || Date.now() - termsCache.at > 5 * 60000) termsCache = { store, at: Date.now(), p: fetchTerms(store) };
    let live = true;
    termsCache.p.then(c => live && setState(c), () => { termsCache = null; if (live) setTimeout(() => live && setN(x => x + 1), 15000); });   // lỗi: chưa tính, thử lại sau 15 giây
    return () => { live = false; };
  }, [store, n]);
  return state && { ...state, reload: reloadTerms };
}

// Tên hiển thị: tên tiếng Việt nếu có, không thì tên gốc trong file.
export const pname = (p: { name: string; name_vi?: string | null }) => p.name_vi?.trim() || p.name;
