import { useState } from 'react';
import { supabase, type Member } from '../supabase.ts';
import { diffCatalog, diffTB, mapRow, masterPrices, masterVi, TB_COL, vendorKey, type Existing, type Preview } from '../lib/cadencia.ts';

const mapAll = (rows: Record<string, unknown>[]) => rows.map(mapRow).filter(i => i.ax);
import { resolveVendors, type VendorTerm } from '../lib/terms.ts';
import { fetchAll, reloadTerms } from '../lib/db.ts';
import { refreshSnapshot } from '../lib/offline.ts';
import { mine, parseStock, STOCK_COLS, type Known, type StockFile } from '../lib/stock.ts';

const chunks = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

// Đọc sheet đầu (hoặc sheet tên `sheet` nếu có), tự tìm dòng tiêu đề (file Cadencia có 3 dòng đầu không phải tiêu đề).
export async function readRows(file: File, col: string | string[] = 'AX Code', what = 'GTB Cadencia', sheet?: string): Promise<Record<string, unknown>[]> {
  const XLSX = await import('xlsx');
  const cols = [col].flat();
  const wb = XLSX.read(await file.arrayBuffer());
  const name = sheet ? wb.SheetNames.find(n => n.trim().toUpperCase() === sheet) : wb.SheetNames[0];
  if (!name) throw new Error(`Không thấy sheet ${sheet} trong file. Có đúng file ${what} không?`);
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: null });
  const h = aoa.findIndex((r, i) => i < 20 && r.some(c => cols.includes(String(c ?? '').trim())));
  if (h < 0) throw new Error(`Không thấy cột ${cols.map(c => `"${c}"`).join(' hoặc ')} trong 20 dòng đầu. Có đúng file ${what} không?`);
  const head = aoa[h].map((c, i) => String(c ?? '').trim() || 'col' + i);   // cột không có tiêu đề: col6, col16…
  return aoa.slice(h + 1).filter(r => r.some(c => c != null && c !== '')).map(r => Object.fromEntries(head.map((k, i) => [k, r[i]])));
}

async function loadExisting(store: string): Promise<Existing[]> {
  const out: Existing[] = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await supabase.from('products').select('id,ax_code,name,brand,price,active,deleted_at,category,vendors(code)')
      .eq('store_id', store).not('ax_code', 'is', null).order('ax_code').range(i, i + 999);   // gồm cả món đã ẩn: nhập lại file tổng TB không báo nhầm "thêm mới"
    if (error) throw error;
    out.push(...data.map((p: any) => ({ id: p.id, ax: String(p.ax_code).trim().toUpperCase(), name: p.name, brand: p.brand ?? '', price: p.price == null ? null : Number(p.price), vendorCode: p.vendors?.code ?? '', active: p.active && !p.deleted_at, category: p.category, keep: p.category === 'Từ ExpiryDay' || p.category === 'Tạo trong app' })));
    if (data.length < 1000) return out;
  }
}

export default function Import({ member }: { member: Member }) {
  const store = member.store_id;
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [prev, setPrev] = useState<Preview | null>(null);
  const [ids, setIds] = useState<Map<string, string>>(new Map());
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  async function pick(f?: File) {
    if (!f) return;
    setBusy(true); setPrev(null); setMsg('Đang đọc file…');
    try {
      const r = await readRows(f, ['AX Code', TB_COL], 'GTB Cadencia / Cadencia tổng TB');
      setMsg('Đang so với danh mục hiện có…');
      const ex = await loadExisting(store);
      setIds(new Map(ex.map(e => [e.ax, e.id!])));
      if (r.length && TB_COL in r[0]) {
        const vs = await fetchAll<{ code: string; name: string }>((a, b) => supabase.from('vendors').select('code,name').eq('store_id', store).is('deleted_at', null).order('code').range(a, b));
        setRows(r); setPrev(diffTB(r, ex, new Map(vs.sort((a, b) => +!a.code.startsWith('TB-') - +!b.code.startsWith('TB-')).map(v => [vendorKey(v.name), v.code]))));   // NCC thật đè NCC tạm TB-*
      } else { setRows(r); setPrev(diffCatalog(r, ex)); }
      setMsg('');
    } catch (e: any) { setMsg('Lỗi: ' + e.message); }
    setBusy(false);
  }

  async function apply() {
    if (!prev) return;
    setBusy(true);
    try {
      const write = [...prev.added, ...prev.updated.map(u => u.item)];
      setMsg('Đang ghi NCC…');
      const vend = new Map(write.map(i => [i.vendorCode, i.vendorName]));
      const vrows = [...vend].filter(([c]) => c).map(([code, name]) => ({ store_id: store, code, name: name || code, named: !!name }));
      const vid = new Map<string, string>();
      // Dòng thiếu tên NCC: chỉ thêm NCC mới, không đổi tên NCC đã có thành mã.
      for (const [rows, keep] of [[vrows.filter(v => v.named), prev.mode === 'tb'], [vrows.filter(v => !v.named), true]] as const) for (const c of chunks(rows.map(({ named, ...v }) => v), 500)) {
        const { data, error } = await supabase.from('vendors').upsert(c, { onConflict: 'store_id,code', ignoreDuplicates: keep }).select('id,code');
        if (error) throw error;
        data.forEach(v => vid.set(v.code, v.id));
      }
      // File tổng TB không đổi tên NCC đã có: chỉ thêm NCC mới, rồi lấy id của tất cả.
      if (prev.mode === 'tb' || vrows.some(v => !v.named)) (await fetchAll<{ id: string; code: string }>((a, b) => supabase.from('vendors').select('id,code').eq('store_id', store).order('code').range(a, b)))
        .forEach(v => vid.set(v.code, v.id));
      const pid = new Map<string, string>();
      if (prev.mode === 'tb') {
        // Bổ sung từ file tổng TB: sản phẩm mới để "không có trong Cadencia"; sản phẩm có rồi chỉ điền NCC, giá còn trống.
        for (const [n, c] of chunks(prev.added, 500).entries()) {
          setMsg(`Đang thêm sản phẩm ${Math.min((n + 1) * 500, prev.added.length)}/${prev.added.length}…`);
          const { error } = await supabase.from('products').upsert(c.map(i => ({
            store_id: store, ax_code: i.ax, name: i.name, name_search: i.nameSearch, vendor_id: vid.get(i.vendorCode) ?? null,
            price: i.price, dept_group: i.group, category: i.category || 'TB', active: false, deleted_at: null,
          })), { onConflict: 'store_id,ax_code', ignoreDuplicates: true });
          if (error) throw error;
        }
        for (const [n, c] of chunks(prev.updated.map(u => u.item), 500).entries()) {
          setMsg(`Đang bổ sung NCC, giá ${Math.min((n + 1) * 500, prev.updated.length)}/${prev.updated.length}…`);
          const { error } = await supabase.from('products').upsert(c.map(i => ({
            store_id: store, ax_code: i.ax, name: i.name, vendor_id: vid.get(i.vendorCode) ?? null, price: i.price,
          })), { onConflict: 'store_id,ax_code' });
          if (error) throw error;
        }
      }
      for (const [n, c] of (prev.mode === 'tb' ? [] : chunks(write, 500)).entries()) {
        setMsg(`Đang ghi sản phẩm ${Math.min((n + 1) * 500, write.length)}/${write.length}…`);
        const { data, error } = await supabase.from('products').upsert(c.map(i => ({
          store_id: store, ax_code: i.ax, name: i.name, name_search: i.nameSearch, brand: i.brand || null,
          vendor_id: vid.get(i.vendorCode) ?? null, price: i.price, dept_group: i.group, category: i.category || null, active: true, deleted_at: null,
        })), { onConflict: 'store_id,ax_code' }).select('id,ax_code');
        if (error) throw error;
        data.forEach(p => pid.set(p.ax_code, p.id));
      }
      const bad = new Set(prev.errors.map(e => e.row));                // dòng báo lỗi: không ghi mã vạch
      // Thêm mọi mã vạch trong file còn thiếu (kể cả lần trước ghi dở). Mã đã có giữ nguyên, kể cả mã nhân viên gắn.
      const bc = (prev.mode === 'tb' ? [] : mapAll(rows.filter((_, i) => !bad.has(i + 1)))).flatMap(i => { const id = pid.get(i.ax) ?? ids.get(i.ax); return id ? i.barcodes.map(code => ({ store_id: store, product_id: id, code })) : []; });
      for (const [n, c] of chunks(bc, 1000).entries()) {
        setMsg(`Đang ghi mã vạch ${Math.min((n + 1) * 1000, bc.length)}/${bc.length}…`);
        const { error } = await supabase.from('barcodes').upsert(c, { onConflict: 'store_id,code', ignoreDuplicates: true });
        if (error) throw error;
      }
      for (const c of chunks(prev.hidden.map(h => h.ax), 200)) {
        setMsg('Đang ẩn sản phẩm không còn trong file…');
        const { error } = await supabase.from('products').update({ active: false }).eq('store_id', store).in('ax_code', c);
        if (error) throw error;
      }
      await supabase.from('import_runs').insert({ store_id: store, kind: 'cadencia', added: prev.added.length, updated: prev.updated.length,
        unchanged: prev.unchanged, errors: prev.errors.length, hidden: prev.hidden.length });
      setMsg(prev.mode === 'tb' ? `Xong: thêm ${prev.added.length}, bổ sung NCC/giá ${prev.updated.length}.`
        : `Xong: thêm ${prev.added.length}, cập nhật ${prev.updated.length}, ẩn ${prev.hidden.length}.`);
      setPrev(null); setRows([]);
      refreshSnapshot(store);                  // bản sao trên máy (dùng khi mất mạng) lấy danh mục mới
    } catch (e: any) { setMsg('Lỗi khi ghi (chưa ghi hết, chọn lại file để làm tiếp): ' + e.message); }
    setBusy(false);
  }

  return (
    <>
      <h2 className="title">Nhập file</h2>
      <StockImport store={store} />
      <ContactImport store={store} />
      <MasterImport store={store} />
      <div className="panel">
        <h2>Danh mục sản phẩm</h2>
        <p className="note">
          File GTB Cadencia (có cột AX Code, ví dụ Dry Salt/Sweet hoặc DHP/NF): cập nhật tên, giá, NCC, mã vạch; sản phẩm thuộc cùng nhóm hàng mà không còn trong file sẽ bị ẩn, không xóa.
          File Cadencia tổng TB (có cột Product number): lấy hàng của tất cả các quầy, thêm sản phẩm app chưa có và điền NCC, giá còn trống; không sửa tên, không ẩn gì.
          Cả hai không đụng lô HSD, kệ.
        </p>
        <input type="file" accept=".xlsx,.xls" aria-label="Chọn file Cadencia" disabled={busy} onChange={e => { pick(e.target.files?.[0]); e.target.value = ''; }} />
        {msg && <p className={msg.startsWith('Lỗi') ? 'msg bad' : 'note'}>{msg}</p>}
      </div>
      {prev && (
        <div className="panel">
          <div className="stats">
            <div><b className="ok">{prev.added.length}</b>Thêm mới</div>
            <div><b>{prev.updated.length}</b>{prev.mode === 'tb' ? 'Bổ sung NCC/giá' : 'Cập nhật'}</div>
            <div><b className="mute">{prev.unchanged}</b>{prev.mode === 'tb' ? 'Đã có, giữ nguyên' : 'Không đổi'}</div>
            {prev.mode === 'tb' ? null : <div><b className="warn">{prev.hidden.length}</b>Sẽ ẩn</div>}
            <div><b className="bad">{prev.errors.length}</b>Lỗi (bỏ qua)</div>
          </div>
          <p className="note">{rows.length} dòng trong file.</p>
          {prev.updated.slice(0, 10).map(u => <p className="note" key={u.item.ax}>{u.item.ax} {u.item.name}: đổi {u.changes.join(', ')}</p>)}
          {prev.hidden.slice(0, 10).map(h => <p className="note warn" key={h.ax}>Ẩn: {h.ax} {h.name}</p>)}
          {prev.errors.slice(0, 20).map(e => <p className="note bad" key={e.row}>Dòng {e.row}: {e.reason}</p>)}
          <button className="pri block" disabled={busy} onClick={apply}>Xác nhận ghi</button>
        </div>
      )}
    </>
  );
}

// Contact List (sheet DRY): mỗi NCC một điều khoản cấp NCC. Điều khoản bạn đã sửa tay trong app được giữ nguyên.
// Không đọc cột BUYER NAME và sheet "Mail tổng NCC".
function ContactImport({ store }: { store: string }) {
  const [vt, setVt] = useState<VendorTerm[] | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  async function pick(f?: File) {
    if (!f) return;
    setBusy(true); setMsg('Đang đọc file…'); setVt(null);
    try {
      const rows = await readRows(f, 'VENDOR CODE', 'Contact List', 'DRY');
      setVt(resolveVendors(rows.map(r => ({ code: r['VENDOR CODE'], name: r['VENDOR NAME'], category: r['CATEGORY'], term: r['Đổi trả hàng'] }))));
      setMsg('');
    } catch (e: any) { setMsg('Lỗi: ' + e.message); }
    setBusy(false);
  }

  async function apply() {
    if (!vt) return;
    setBusy(true);
    try {
      setMsg('Đang ghi NCC…');
      const vid = new Map<string, string>();
      for (const c of chunks(vt.map(v => ({ store_id: store, code: v.code, name: v.name })), 500)) {
        const { data, error } = await supabase.from('vendors').upsert(c, { onConflict: 'store_id,code' }).select('id,code');
        if (error) throw error;
        data.forEach(v => vid.set(v.code, v.id));
      }
      const old = await fetchAll<{ id: string; vendor_id: string; source: string }>((a, b) => supabase.from('terms').select('id,vendor_id,source').eq('store_id', store)
        .is('brand', null).is('product_id', null).is('deleted_at', null).order('id').range(a, b));
      const cur = new Map(old.map(t => [t.vendor_id, t]));
      const rows = vt.map(v => ({ store_id: store, vendor_id: vid.get(v.code)!, action: v.action, days: v.days, pct: v.pct, raw_text: v.raw, needs_review: v.review, source: 'file' }));
      const kept = rows.filter(r => cur.get(r.vendor_id)?.source === 'manual').length;
      const upd = rows.filter(r => cur.get(r.vendor_id)?.source === 'file').map(r => ({ ...r, id: cur.get(r.vendor_id)!.id }));
      const ins = rows.filter(r => !cur.has(r.vendor_id));
      setMsg('Đang ghi điều khoản…');
      for (const c of chunks(upd, 500)) { const { error } = await supabase.from('terms').upsert(c, { onConflict: 'id' }); if (error) throw error; }
      for (const c of chunks(ins, 500)) { const { error } = await supabase.from('terms').insert(c); if (error) throw error; }
      await supabase.from('import_runs').insert({ store_id: store, kind: 'contact_list', added: ins.length, updated: upd.length, unchanged: kept });
      setMsg(`Xong: thêm ${ins.length}, cập nhật ${upd.length}, giữ nguyên ${kept} điều khoản đã sửa tay.`);
      setVt(null);
      reloadTerms(); refreshSnapshot(store);
    } catch (e: any) { setMsg('Lỗi khi ghi: ' + e.message); }
    setBusy(false);
  }

  const n = (f: (v: VendorTerm) => boolean) => vt?.filter(f).length ?? 0;
  return (
    <div className="panel">
      <h2>Điều khoản đổi trả (Contact List)</h2>
      <p className="note">Đọc sheet DRY. Không lấy tên buyer. Điều khoản đã sửa tay trong app được giữ nguyên.</p>
      <input type="file" accept=".xlsx,.xls" aria-label="Chọn file Contact List" disabled={busy} onChange={e => { pick(e.target.files?.[0]); e.target.value = ''; }} />
      {msg && <p className={msg.startsWith('Lỗi') ? 'msg bad' : 'note'}>{msg}</p>}
      {vt && (
        <>
          <div className="stats">
            <div><b>{vt.length}</b>NCC</div>
            <div><b className="ok">{n(v => !v.review && v.action === 'return')}</b>Báo trả</div>
            <div><b>{n(v => !v.review && v.action === 'discount')}</b>Giảm giá</div>
            <div><b className="warn">{n(v => v.review)}</b>Cần chọn tay</div>
          </div>
          <button className="pri block" disabled={busy} onClick={apply}>Xác nhận ghi</button>
        </>
      )}
    </div>
  );
}

// Master Data of Product (danh mục toàn công ty, ~55.000 dòng): chỉ lấy tên tiếng Việt trên tem giá để điền cho
// sản phẩm của cửa hàng đang trống tên Việt. Không đụng gì khác. File lớn (~20 MB): nên nhập trên máy tính.
function MasterImport({ store }: { store: string }) {
  const [todo, setTodo] = useState<{ ax: string; vi: string }[] | null>(null);
  const [prices, setPrices] = useState<ReturnType<typeof masterPrices> | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  async function pick(f?: File) {
    if (!f) return;
    setBusy(true); setMsg('Đang đọc file (file lớn, có thể mất 1–2 phút)…'); setTodo(null); setPrices(null);
    try {
      const rows = await readRows(f, 'Product ID', 'Master Data of Product');
      const vi = masterVi(rows), pr = masterPrices(rows);
      setPrices(pr);
      if (!vi.size) throw new Error('Không thấy cột "Product Name Vi Price Tag". Có đúng file Master Data of Product không?');
      const empty = await fetchAll<{ ax_code: string }>((a, b) => supabase.from('products').select('ax_code').eq('store_id', store)
        .is('deleted_at', null).or('name_vi.is.null,name_vi.eq.').not('ax_code', 'is', null).order('id').range(a, b));
      const t = empty.map(p => String(p.ax_code).trim().toUpperCase()).filter(ax => vi.has(ax)).map(ax => ({ ax, vi: vi.get(ax)! }));
      setTodo(t);
      setMsg(`${empty.length} sản phẩm đang trống tên Việt, file có tên cho ${t.length}. Tra giá: ${pr.length.toLocaleString('vi-VN')} món (trừ hàng tươi).`);
    } catch (e: any) { setMsg('Lỗi: ' + e.message); }
    setBusy(false);
  }

  async function apply() {
    if (!todo || !prices) return;
    setBusy(true);
    try {
      let n = 0;
      for (const c of chunks(todo, 1000)) {
        setMsg(`Đang ghi… ${n}/${todo.length}`);
        const { data, error } = await supabase.rpc('fill_name_vi', { p_store: store, p_rows: c });
        if (error) throw error;
        n += data ?? 0;
      }
      await supabase.from('import_runs').insert({ store_id: store, kind: 'master_vi', updated: n });
      // Bảng tra giá: ghi đè toàn bộ, món không còn trong file thì xóa (mốc giờ máy chủ).
      const sn = await supabase.rpc('server_now'); if (sn.error) throw sn.error;
      const at = sn.data as string;
      // Đếm trước khi ghi: đếm sau thì món mới trong file làm phình số cũ, ngưỡng 80% chặn nhầm việc xóa món cũ.
      const hc = await supabase.from('price_items').select('ax_code', { count: 'exact', head: true }).eq('store_id', store); if (hc.error) throw hc.error;
      const had = hc.count ?? 0;
      let k = 0;
      for (const c of chunks(prices, 1000)) {
        setMsg(`Đang ghi bảng giá… ${k.toLocaleString('vi-VN')}/${prices.length.toLocaleString('vi-VN')}`);
        const { error } = await supabase.from('price_items').upsert(c.map(x => ({ ...x, store_id: store, updated_at: at })), { onConflict: 'store_id,ax_code' });
        if (error) throw error;
        k += c.length;
      }
      // File thiếu hẳn (đổi tên cột giá, giá dạng chữ, file đã lọc/bị cắt): không xóa món cũ, chỉ ghi đè món có trong file.
      const prune = k >= had * 0.8;
      if (prune) { const del = await supabase.from('price_items').delete().eq('store_id', store).lt('updated_at', at); if (del.error) throw del.error; }
      await supabase.from('import_runs').insert({ store_id: store, kind: 'master_price', updated: k });
      const fb = await supabase.rpc('fill_barcodes', { p_store: store });   // món của quầy chưa có mã: lấy mã từ bảng giá theo mã AX
      if (fb.error) throw fb.error;
      setMsg(`Xong: điền tên Việt cho ${n} sản phẩm, cập nhật giá ${k.toLocaleString('vi-VN')} món để tra giá${fb.data ? `, gắn ${fb.data} mã vạch còn thiếu` : ''}.`
        + (prune ? '' : ` Cảnh báo: file có ít món hơn hẳn bảng giá hiện có (${had.toLocaleString('vi-VN')}) nên KHÔNG xóa món cũ. Kiểm lại file có đủ không.`));
      setTodo(null); setPrices(null);
      refreshSnapshot(store, true);   // kèm bảng giá trên máy (tra giá khi mất mạng) lấy bản mới
    } catch (e: any) { setMsg('Lỗi khi ghi (chọn lại file để làm tiếp): ' + e.message); }
    setBusy(false);
  }

  return (
    <div className="panel">
      <h2>Tên tiếng Việt và bảng giá (Master Data)</h2>
      <p className="note">File "Master Data of Product". Điền tên Việt cho sản phẩm đang trống (không đè tên đã có) và cập nhật bảng tra giá cả cửa hàng (giá Hà Nội, trừ hàng tươi). File lớn: nên làm trên máy tính.</p>
      <input type="file" accept=".xlsx,.xls" aria-label="Chọn file Master Data" disabled={busy} onChange={e => { pick(e.target.files?.[0]); e.target.value = ''; }} />
      {msg && <p className={msg.startsWith('Lỗi') ? 'msg bad' : 'note'}>{msg}</p>}
      {todo && prices && (
        <>
          {todo.length > 0 && <p className="note">Ví dụ tên: {todo.slice(0, 3).map(t => `${t.ax} → ${t.vi}`).join('; ')}</p>}
          <button className="pri block" disabled={busy} onClick={apply}>Xác nhận ghi ({todo.length} tên, {prices.length.toLocaleString('vi-VN')} giá)</button>
        </>
      )}
    </div>
  );
}

// Tồn kho (file On-hand inventory hoặc Stock On Hand của D365): cập nhật số tồn hàng quầy Dry của một kho,
// thêm sản phẩm còn tồn mà app chưa có. Không đụng tên, giá, NCC, lô HSD của sản phẩm đã có.
// Món quầy khác: chỉ ghi số tồn vào bảng giá chung (price_items) để xem ở Sản phẩm, Hộp quà.
const WH_KEY = 'hsd.stock-wh';
const vnDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });   // YYYY-MM-DD
// Tên file On-hand_inventory_<ticks .NET>.xlsx cho biết lúc xuất file.
export const fileDay = (name: string) => {
  const t = /(?:^|\D)(\d{18})(?!\d)/.exec(name)?.[1];
  const d = t ? vnDay(new Date(Number((BigInt(t) - 621355968000000000n) / 10000n))) : '';
  return d >= '2020-01-01' && d <= vnDay(new Date()) ? d : null;   // không phải ticks hợp lệ thì bỏ
};
function StockImport({ store }: { store: string }) {
  const [rows, setRows] = useState<Record<string, unknown>[] | null>(null);
  const [wh, setWh] = useState(() => localStorage.getItem(WH_KEY) || 'RGSTBP');
  const [known, setKnown] = useState<Map<string, Known>>(new Map());
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const today = vnDay(new Date());
  const [day, setDay] = useState(today);
  const [latest, setLatest] = useState('');
  const old = !!latest && day < latest;   // đã có số liệu mới hơn: file này chỉ ghi lịch sử bán hàng
  const f: StockFile | null = rows && parseStock(rows, wh);
  const my = f ? f.items.filter(i => mine(i, known.get(i.ax))) : [];
  const added = my.filter(i => i.qty > 0 && !known.has(i.ax));
  const revive = my.filter(i => i.qty > 0 && known.get(i.ax)?.deleted_at);   // món đã xóa mềm (dọn 033) nay có hàng lại: mở lại
  const unsure = f && !f.hasCat ? f.items.filter(i => i.qty > 0 && !known.has(i.ax) && !mine(i)).length : 0;

  async function pick(file?: File) {
    if (!file) return;
    setBusy(true); setRows(null); setMsg('Đang đọc file…'); setDay(fileDay(file.name) ?? vnDay(new Date()));
    try {
      const r = await readRows(file, STOCK_COLS, 'On-hand inventory / Stock On Hand');
      // Lấy cả món đã xóa mềm: khóa (store_id, ax_code) gồm cả chúng, nếu coi là món mới thì thêm bị bỏ qua và tồn không ghi được.
      const ex = await fetchAll<{ ax_code: string; active: boolean; dept_group: string | null; deleted_at: string | null }>((a, b) => supabase.from('products').select('ax_code,active,dept_group,deleted_at').eq('store_id', store).not('ax_code', 'is', null).order('ax_code').order('deleted_at', { nullsFirst: false }).range(a, b));
      const km = new Map<string, Known>();
      for (const e of ex) { const k = e.ax_code.trim().toUpperCase(), o = km.get(k); if (!o || (o.deleted_at && !e.deleted_at)) km.set(k, e); }
      setKnown(km);
      const h = await supabase.from('stock_history').select('day').eq('store_id', store).order('day', { ascending: false }).limit(1);
      if (h.error) throw h.error;
      setLatest(h.data?.[0]?.day ?? '');
      const whs = parseStock(r, wh).warehouses;
      if (whs.length && !whs.includes(wh)) setWh(whs[0]);
      setRows(r); setMsg('');
    } catch (e: any) { setMsg('Lỗi: ' + e.message); }
    setBusy(false);
  }

  async function apply() {
    if (!f) return;
    setBusy(true);
    try {
      localStorage.setItem(WH_KEY, wh);
      if (old) {
        setMsg('Đang ghi lịch sử…');
        const { data, error } = await supabase.rpc('stock_history_set', { p_store: store, p_day: day, p_rows: my.map(i => ({ ax: i.ax, q: i.qty })), p_full: !f.truncated });
        if (error) throw error;
        setMsg(`Xong: ghi số tồn ngày ${day.split('-').reverse().join('/')} của ${data} sản phẩm vào lịch sử bán hàng.`);
        setRows(null); setBusy(false); return;
      }
      if (added.length) {
        setMsg(`Đang thêm ${added.length} sản phẩm mới…`);
        const vs = await fetchAll<{ id: string; code: string }>((a, b) => supabase.from('vendors').select('id,code').eq('store_id', store).is('deleted_at', null).order('code').range(a, b));
        const vid = new Map(vs.map(v => [v.code.replace(/\s+/g, '').toUpperCase(), v.id]));
        for (const c of chunks(added, 500)) {
          const { error } = await supabase.from('products').upsert(c.map(i => ({
            store_id: store, ax_code: i.ax, name: i.name, name_search: i.nameSearch, brand: i.brand || null, vendor_id: vid.get(i.vendorCode) ?? null,
            dept_group: i.group || null, category: i.category || 'Từ file tồn kho', active: false,
          })), { onConflict: 'store_id,ax_code', ignoreDuplicates: true });
          if (error) throw error;
        }
      }
      for (const c of chunks(revive.map(i => i.ax), 500)) {
        setMsg(`Đang mở lại ${revive.length} sản phẩm có hàng về lại…`);
        const { error } = await supabase.from('products').update({ deleted_at: null }).eq('store_id', store).in('ax_code', c).not('deleted_at', 'is', null);
        if (error) throw error;
      }
      let n = 0;
      const sn = await supabase.rpc('server_now');   // giờ máy chủ: đồng hồ điện thoại lệch thì clear_stock xóa nhầm
      if (sn.error) throw sn.error;
      const runAt = sn.data as string;
      for (const [k, c] of chunks(my, 2000).entries()) {
        setMsg(`Đang ghi số tồn ${Math.min((k + 1) * 2000, my.length)}/${my.length}…`);
        const { data, error } = await supabase.rpc('set_stock', { p_store: store, p_rows: c.map(i => ({ ax: i.ax, q: i.qty })), p_day: day });
        if (error) throw error;
        n += data ?? 0;
      }
      // File đủ (không bị cắt): sản phẩm có số tồn từ lần trước mà nay không còn dòng nào trong file thì bỏ số cũ (hiện ô xám).
      let cleared = 0;
      if (!f.truncated) { const { data, error } = await supabase.rpc('clear_stock', { p_store: store, p_before: runAt, p_day: day }); if (error) throw error; cleared = data ?? 0; }
      await supabase.from('import_runs').insert({ store_id: store, kind: 'stock', added: added.length, updated: n });
      // Tồn mọi món có trong bảng giá chung (hàm 046). Chạy sau cùng: lỗi ở đây không ảnh hưởng số tồn quầy Dry đã ghi.
      let shop = '', k = 0;
      try {
        for (const c of chunks(f.items, 2000)) {
          setMsg(`Đang ghi tồn các quầy khác ${k.toLocaleString('vi-VN')}/${f.items.length.toLocaleString('vi-VN')}…`);
          const { error } = await supabase.rpc('set_price_stock', { p_store: store, p_rows: c.map(i => ({ ax: i.ax, q: i.qty })) });
          if (error) throw error;
          k += c.length;
        }
        if (!f.truncated) {
          const { data, error } = await supabase.rpc('clear_price_stock', { p_store: store, p_before: runAt }); if (error) throw error;
          if (data < 0) shop = ` Cảnh báo: ${-data} món quầy khác có tồn từ lần trước mà không có trong file nên vẫn giữ số cũ. Kiểm lại file có xuất đủ các quầy không.`;
        }
      } catch (e: any) { shop = ' Cảnh báo: chưa ghi được hết tồn các quầy khác (' + e.message + '). Chọn lại file để làm tiếp.'; }
      setMsg(`Xong: cập nhật tồn ${n} sản phẩm quầy Dry, thêm mới ${added.length}${revive.length ? `, mở lại ${revive.length} món có hàng về lại` : ''}.` + (cleared < 0 ? ` Cảnh báo: ${-cleared} sản phẩm có tồn mà không có trong file — quá nhiều nên KHÔNG xóa số tồn cũ. Kiểm lại file (đúng kho ${wh}, đủ dòng).` : '') + shop);
      setRows(null);
      refreshSnapshot(store, true);   // kèm bảng giá trên máy (có số tồn quầy khác)
    } catch (e: any) { setMsg('Lỗi khi ghi (chọn lại file để làm tiếp): ' + e.message); }
    setBusy(false);
  }

  return (
    <div className="panel">
      <h2>Tồn kho</h2>
      <p className="note">File On-hand inventory (cột Item number) hoặc Stock On Hand (cột Product ID) xuất từ hệ thống cửa hàng. Hàng quầy Dry (Dry Food, Non-Food) của kho đã chọn: cập nhật số tồn, thêm sản phẩm còn tồn mà app chưa có; không sửa tên, giá, NCC, lô HSD. Món quầy khác có trong bảng giá: chỉ ghi số tồn để xem ở Sản phẩm và Hộp quà.</p>
      <input type="file" accept=".xlsx,.xls" aria-label="Chọn file tồn kho" disabled={busy} onChange={e => { pick(e.target.files?.[0]); e.target.value = ''; }} />
      {f && (
        <>
          {f.warehouses.length > 1 && (
            <label className="lbl">Kho
              <select value={wh} onChange={e => setWh(e.target.value)}>{f.warehouses.map(w => <option key={w}>{w}</option>)}</select>
            </label>
          )}
          <label className="lbl">Số liệu ngày
            <input type="date" value={day} max={today} onChange={e => setDay(e.target.value && e.target.value < today ? e.target.value : today)} />
          </label>
          {old && <p className="msg warn">Đã có số liệu ngày mới hơn nên file này chỉ ghi vào lịch sử để tính hàng bán chạy, không đổi số tồn hiện tại.</p>}
          {f.truncated && <p className="msg warn">File bị cắt bớt: hệ thống chỉ xuất tối đa một số dòng nên có thể thiếu sản phẩm. Khi xuất, lọc chỉ kho {wh} để file đủ.</p>}
          <div className="stats">
            <div><b>{my.length}</b>SP quầy Dry</div>
            <div><b className="ok">{my.filter(i => i.qty > 0).length}</b>Còn tồn</div>
            {!old && <div><b className="ok">{added.length}</b>Thêm mới</div>}
            <div><b className="mute">{f.items.length - my.length}</b>Quầy khác{old && ' (bỏ)'}</div>
          </div>
          {unsure > 0 && <p className="note">{unsure} sản phẩm còn tồn chưa có trong app và file không ghi nhóm hàng (thường là Fresh, đồ uống) nên không thêm vào danh mục quầy.</p>}
          {!old && added.slice(0, 10).map(i => <p className="note" key={i.ax}>Thêm: {i.ax} {i.name} · tồn {i.qty}</p>)}
          <button className="pri block" disabled={busy || !my.length} onClick={apply}>Xác nhận ghi</button>
        </>
      )}
      {msg && <p className={msg.startsWith('Lỗi') ? 'msg bad' : 'note'}>{msg}</p>}
    </div>
  );
}
