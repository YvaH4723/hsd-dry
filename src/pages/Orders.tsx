// Đặt hàng: quét / tìm sản phẩm hoặc chọn NCC, xem tồn + số bán (bán chạy, sắp hết, hết hàng, bán chậm), nhập số lượng.
// Danh sách chung của cả nhóm, chia theo NCC. Xuất Excel từng NCC; xuất xong chuyển "Đã đặt, chờ hàng về".
// Nhập file tồn thấy tồn tăng thì tự chuyển "Đã nhận" (hàm set_stock); quá 14 ngày chưa về thì nhắc. Cần có mạng.
import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase, canWrite, type Member } from '../supabase.ts';
import { findByCode, listVendors, pname, PRODUCT_COLS, searchProducts, vendorProducts, type Product, type Vendor } from '../lib/db.ts';
import { isNet, localSelling, selling } from '../lib/offline.ts';
import { classify, infoText, LATE_DAYS, LOW_DAYS, STAT_DAYS, TAG_TEXT, tagRank, vendorHints, type Info, type Stat, type Tag } from '../lib/order.ts';
import { fmt, iso } from '../lib/dates.ts';
import { saveXlsx } from '../lib/xlsxSave.ts';
import Scanner from '../components/Scanner.tsx';
import Icon from '../components/Icon.tsx';
import { ask } from '../components/Ask.tsx';
import { ProductRow } from '../components/ProductInfo.tsx';
import { LotsLoading } from '../components/Lot.tsx';
import { VendorPicker } from './Products.tsx';

type Status = 'draft' | 'ordered' | 'received' | 'cancelled';
interface Line {
  id: string; product_id: string; vendor_id: string | null; qty: number; note: string | null; status: Status;
  stock_at_order: number | null; ordered_at: string | null; received_at: string | null; updated_at: string;
  products: Product; vendors: { id: string; code: string; name: string } | null;
}
const LINE_COLS = `id,product_id,vendor_id,qty,note,status,stock_at_order,ordered_at,received_at,updated_at,vendors(id,code,name),products(${PRODUCT_COLS})`;
const NONE = '_none';
const SHOW = 200;
const TONE: Record<Tag, string> = { out: 'bad', low: 'warn', fast: 'ok', slow: 'disc', new: '' };
// Nháp: theo NCC hiện tại của sản phẩm. Đã đặt: theo NCC chốt lúc xuất file.
const vkey = (l: Line) => (l.status === 'draft' ? l.products.vendor_id : l.vendor_id) ?? NONE;
const codes = (p: Product) => { const cs = [...new Set((p.barcodes ?? []).map(b => b.code))]; return cs.filter(c => !cs.some(o => o !== c && c === '0' + o)).join(', '); };
const day = (s: string) => fmt(iso(new Date(s)));
const ago = (s: string) => Math.floor((Date.now() - Date.parse(s)) / 864e5);
const ymd = () => iso(new Date()).replace(/-/g, '');
const errText = (e: any) => isNet(e) ? 'Đang mất mạng: đặt hàng cần có mạng.' : 'Lỗi: ' + (e?.message ?? e);
const byName = (a: Line, b: Line) => pname(a.products).localeCompare(pname(b.products), 'vi');

export default function Orders({ member }: { member: Member }) {
  const store = member.store_id, write = canWrite(member);
  const [lines, setLines] = useState<Line[] | null>(null);
  const [stats, setStats] = useState<Map<string, Stat>>(new Map());
  const [statErr, setStatErr] = useState(false);
  const [cover, setCover] = useState(14);
  const [vendors, setVendors] = useState<Map<string, Vendor>>(new Map());
  const [local, setLocal] = useState<Product[]>([]);
  const [pick, setPick] = useState<Product | null>(null);
  const [vendor, setVendor] = useState<Vendor | null>(null);
  const [picking, setPicking] = useState(false);
  const [vlist, setVlist] = useState<Product[] | null>(null);
  const [vopen, setVopen] = useState<string | null>(null);
  const [vall, setVall] = useState(false);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Product[] | null>(null);
  const [msg, setMsg] = useState<{ text: string; tone?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0), timer = useRef(0);

  async function loadLines() {
    const since = new Date(Date.now() - 7 * 864e5).toISOString();
    const { data, error } = await supabase.from('order_lines').select(LINE_COLS).eq('store_id', store)
      .or(`status.in.(draft,ordered),and(status.eq.received,received_at.gte.${since})`).order('updated_at', { ascending: false });
    if (error) return setMsg({ text: errText(error), tone: 'bad' });
    setLines(data as unknown as Line[]);
  }
  useEffect(() => {
    loadLines();
    supabase.rpc('sales_stats', { p_store: store, p_days: STAT_DAYS }).then(({ data, error }) => {
      if (error || !Array.isArray(data)) return setStatErr(true);
      setStats(new Map((data as [string, number, number][]).map(([id, sold, span]) => [id, { sold: Number(sold), span: Number(span) }])));
    });
    supabase.from('stores').select('order_cover_days').eq('id', store).single().then(({ data }) => { if (data?.order_cover_days) setCover(data.order_cover_days); });
    listVendors(store).then(vs => setVendors(new Map(vs.map(v => [v.id, v]))), () => {});
    localSelling().then(setLocal, () => {});
    const f = () => document.visibilityState === 'visible' && loadLines();      // đồng nghiệp vừa thêm: mở lại app là thấy
    document.addEventListener('visibilitychange', f);
    return () => document.removeEventListener('visibilitychange', f);
  }, [store]);

  useEffect(() => {
    setVlist(null); setVopen(null);
    if (!vendor) return;
    let live = true;
    vendorProducts(store, vendor.id).then(d => live && setVlist(d), e => live && setMsg({ text: errText(e), tone: 'bad' }));
    return () => { live = false; };
  }, [vendor?.id]);

  const info = (p: Product) => classify(p.stock_qty, stats.get(p.id), cover);
  const hints = useMemo(() => vendorHints(local, stats, cover).slice(0, 12), [local, stats, cover]);
  const draftOf = (pid: string) => lines?.find(l => l.product_id === pid && l.status === 'draft');
  const pastOf = (pid: string) => (lines ?? []).filter(l => l.product_id === pid && l.status !== 'draft');
  const vInfo = (key: string, ls: Line[]) => {
    const v = key === NONE ? null : vendors.get(key) ?? ls[0]?.vendors ?? (ls[0]?.products.vendors ? { id: key, ...ls[0].products.vendors } : null);
    return { name: v?.name ?? 'Chưa có NCC', code: v && !v.code.startsWith('TB-') ? v.code : '' };
  };

  async function onCode(code: string) {
    const n = ++seq.current;
    setMsg({ text: 'Đang tìm ' + code + '…' }); setHits(null);
    try {
      const p = await findByCode(store, code);
      if (n !== seq.current) return;
      if (p) { setMsg(null); setPick(p); scrollTo(0, 0); return; }
      if (/^\d{6,14}$/.test(code)) return setMsg({ text: `Chưa có mã ${code} trong danh mục quầy Dry.`, tone: 'warn' });
      setMsg(null); setQ(code); search(code);
    } catch (e) { if (n === seq.current) setMsg({ text: errText(e), tone: 'bad' }); }
  }
  async function search(v: string) {
    const n = ++seq.current;
    if (v.trim().length < 2) return setHits(null);
    const { data, error } = await searchProducts(store, v, 20);
    if (n !== seq.current) return;
    setMsg(error ? { text: error.message, tone: 'bad' } : null);
    setHits(data);
  }
  const type = (v: string) => { setQ(v); clearTimeout(timer.current); timer.current = window.setTimeout(() => search(v), 250); };

  async function save(p: Product, qty: number, note: string) {
    setBusy(true);
    try {
      const patch = { qty, note: note.trim() || null };
      const upd = () => supabase.from('order_lines').update(patch).eq('store_id', store).eq('product_id', p.id).eq('status', 'draft').select(LINE_COLS).maybeSingle();
      const ins = () => supabase.from('order_lines').insert({ store_id: store, product_id: p.id, vendor_id: p.vendor_id, ...patch }).select(LINE_COLS).maybeSingle();
      let r = draftOf(p.id) ? await upd() : await ins();
      if (r.error?.code === '23505') r = await upd();                    // đồng nghiệp vừa thêm cùng món: sửa dòng đó
      else if (!r.error && !r.data) r = await ins();                     // dòng nháp vừa được xuất file: thêm dòng mới
      if (r.error) throw r.error;
      if (!r.data) throw new Error('Không lưu được, tải lại trang rồi thử lại');
      const row = r.data as unknown as Line;
      setLines(ls => [row, ...(ls ?? []).filter(l => l.id !== row.id)]);
      setMsg({ text: `Đã lưu: ${pname(p)} · đặt ${qty}`, tone: 'ok' });
      setPick(null); setVopen(null);
    } catch (e) { setMsg({ text: errText(e), tone: 'bad' }); }
    setBusy(false);
  }
  async function remove(l: Line) {
    setBusy(true);
    const { error } = await supabase.from('order_lines').delete().eq('id', l.id);
    setBusy(false);
    if (error) return setMsg({ text: errText(error), tone: 'bad' });
    setLines(ls => (ls ?? []).filter(x => x.id !== l.id));
    setMsg({ text: `Đã bỏ khỏi danh sách: ${pname(l.products)}`, tone: 'ok' });
    setPick(null); setVopen(null);
  }
  async function mark(l: Line, status: 'received' | 'cancelled') {
    if (status === 'cancelled' && !await ask({ title: 'Hủy món đã đặt?', body: `${pname(l.products)} · đặt ${l.qty} ngày ${day(l.ordered_at!)}. Dùng khi NCC báo không giao.`, ok: 'Hủy đặt', danger: true })) return;
    setBusy(true);
    const { error } = await supabase.from('order_lines').update({ status, ...(status === 'received' ? { received_at: new Date().toISOString() } : {}) }).eq('id', l.id);
    setBusy(false);
    if (error) return setMsg({ text: errText(error), tone: 'bad' });
    await loadLines();
  }

  // Bấm xuất nhầm / đơn chưa xong: đưa cả đợt về Danh sách đặt để sửa tiếp. Món đã có dòng nháp mới thì giữ dòng nháp đó.
  async function undoExport(ls: Line[]) {
    if (!await ask({ title: 'Đưa đợt này về danh sách đặt?', body: `${ls.length} món quay lại "Danh sách đặt" để sửa tiếp rồi xuất lại. Dùng khi lỡ bấm xuất hoặc đơn chưa hoàn chỉnh.`, ok: 'Đưa về danh sách' })) return;
    setBusy(true);
    let kept = 0;
    try {
      for (const l of ls) {
        const { error } = await supabase.from('order_lines').update({ status: 'draft', ordered_at: null, stock_at_order: null, vendor_id: l.products.vendor_id }).eq('id', l.id).eq('status', 'ordered');
        if (error?.code === '23505') kept++; else if (error) throw error;
      }
      await loadLines();
      setMsg({ text: `Đã đưa ${ls.length - kept} món về danh sách đặt.` + (kept ? ` ${kept} món đã có trong danh sách mới nên giữ nguyên.` : ''), tone: 'ok' });
    } catch (e) { setMsg({ text: errText(e), tone: 'bad' }); }
    setBusy(false);
  }
  // Đặt lại: chép các món của một đợt cũ vào Danh sách đặt (cùng số lượng, ghi chú). Món đang có trong danh sách thì bỏ qua.
  async function reorder(ls: Line[]) {
    setBusy(true);
    let n = 0, skip = 0;
    try {
      for (const l of ls) {
        if (draftOf(l.product_id)) { skip++; continue; }
        const { error } = await supabase.from('order_lines').insert({ store_id: store, product_id: l.product_id, vendor_id: l.products.vendor_id, qty: l.qty, note: l.note });
        if (error?.code === '23505') skip++; else if (error) throw error; else n++;
      }
      await loadLines();
      setMsg({ text: `Đã chép ${n} món vào danh sách đặt, sửa số lượng rồi xuất file.` + (skip ? ` ${skip} món đã có sẵn trong danh sách.` : ''), tone: 'ok' });
      scrollTo(0, 0);
    } catch (e) { setMsg({ text: errText(e), tone: 'bad' }); }
    setBusy(false);
  }

  // Xuất file một NCC. again: xuất lại một đợt đã đặt (không đổi trạng thái).
  async function exportVendor(key: string, ls: Line[], again: boolean) {
    const { name, code } = vInfo(key, ls);
    if (!again && !await ask({ title: `Xuất file đặt hàng ${name}?`, body: `${ls.length} món. Lưu file xong, các món này chuyển sang "Đã đặt, chờ hàng về".`, ok: 'Xuất file' })) return;
    setBusy(true);
    try {
      let rows = ls;
      if (!again) {                               // lấy bản mới nhất: đồng nghiệp có thể vừa sửa số lượng
        const { data, error } = await supabase.from('order_lines').select(LINE_COLS).eq('store_id', store).eq('status', 'draft');
        if (error) throw error;
        rows = (data as unknown as Line[]).filter(l => vkey(l) === key);
        if (!rows.length) { await loadLines(); return setMsg({ text: `${name}: không còn món nào trong danh sách.`, tone: 'warn' }); }
      }
      rows = [...rows].sort(byName);
      const when = again ? rows[0].ordered_at! : new Date().toISOString();
      const XLSX = await import('xlsx');
      const aoa: (string | number)[][] = [
        [`ĐƠN ĐẶT HÀNG · ${name}${code ? ` (${code})` : ''}`],
        [`Ngày đặt: ${day(when)}`, '', '', `${rows.length} món · ${rows.reduce((s, l) => s + l.qty, 0)} cái`],
        [],
        ['Mã AX', 'Mã vạch', 'Tên tiếng Anh', 'Tên tiếng Việt', 'Tồn', 'SL đặt', 'Ghi chú'],
        ...rows.map(l => [l.products.ax_code ?? '', codes(l.products), l.products.name, l.products.name_vi ?? '',
          Number(again ? l.stock_at_order : l.products.stock_qty) || 0, l.qty, l.note ?? '']),
      ];
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws['!cols'] = [{ wch: 10 }, { wch: 16 }, { wch: 44 }, { wch: 44 }, { wch: 7 }, { wch: 8 }, { wch: 24 }];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Đặt hàng');
      const file = `dat-hang-${(code || 'chua-co-ncc').replace(/[^\w-]/g, '')}-${again ? iso(new Date(when)).replace(/-/g, '') : ymd()}.xlsx`;
      if (!await saveXlsx(wb, file) || again) return;
      const res = await Promise.all(rows.map(l => supabase.from('order_lines')
        .update({ status: 'ordered', ordered_at: when, vendor_id: l.products.vendor_id, stock_at_order: Number(l.products.stock_qty) || 0 })
        .eq('id', l.id).eq('status', 'draft')));
      const bad = res.find(r => r.error);
      if (bad) throw bad.error;
      await loadLines();
      setMsg({ text: `Đã xuất ${rows.length} món của ${name}, chuyển sang Đã đặt.`, tone: 'ok' });
    } catch (e) { setMsg({ text: 'Chưa xuất được: ' + (isNet(e) ? 'đang mất mạng.' : (e as Error).message), tone: 'bad' }); }
    finally { setBusy(false); }
  }

  const card = (p: Product) => (
    <OrderCard key={p.id + (draftOf(p.id)?.id ?? '')} p={p} info={info(p)} cover={cover} draft={draftOf(p.id)} past={pastOf(p.id)} write={write} busy={busy}
      onSave={(n, note) => save(p, n, note)} onRemove={l => remove(l)} onClose={() => { setPick(null); setVopen(null); }} />
  );
  const msgEl = msg && <p className={`msg ${msg.tone ?? ''}`} role="status">{msg.text}</p>;

  if (picking) return <VendorPicker store={store} pick={v => { setVendor(v); setPicking(false); setPick(null); setVall(false); scrollTo(0, 0); }} back={() => setPicking(false)} />;

  // ---------- danh sách sản phẩm của một NCC ----------
  if (vendor) {
    const inDraft = new Set((lines ?? []).filter(l => l.status === 'draft').map(l => l.product_id));
    const rows = (vlist ?? []).filter(p => selling(p) || inDraft.has(p.id)).map(p => ({ p, i: info(p) }))
      .sort((a, b) => tagRank(a.i.tag) - tagRank(b.i.tag) || pname(a.p).localeCompare(pname(b.p), 'vi'));
    const need = rows.filter(r => r.i.tag === 'out' || r.i.tag === 'low' || (r.i.suggest ?? 0) > 0 || inDraft.has(r.p.id));
    const shown = vall ? rows : need;
    return (
      <>
        <button className="back" onClick={() => setVendor(null)}><Icon name="back" size={20} />Đặt hàng</button>
        <div className="panel row"><Icon name="truck" size={20} />
          <div className="grow"><div className="lot-name">{vendor.name}</div><div className="note">{vendor.code.startsWith('TB-') ? 'chưa có mã NCC' : vendor.code}{vlist ? ` · ${rows.length} món đang bán` : ''}</div></div>
        </div>
        {msgEl}
        {statErr && <p className="note warn">Chưa tải được số bán: chỉ hiện tồn.</p>}
        {vlist == null ? <LotsLoading /> : (
          <>
            <div className="seg" role="group" aria-label="Lọc">
              <button aria-pressed={!vall} onClick={() => setVall(false)}>Cần đặt ({need.length})</button>
              <button aria-pressed={vall} onClick={() => setVall(true)}>Tất cả ({rows.length})</button>
            </div>
            {!vall && <p className="note">Hết hàng, sắp hết (tồn đủ dưới {LOW_DAYS} ngày) hoặc tồn chưa đủ bán {cover} ngày, theo số bán {STAT_DAYS} ngày gần nhất.</p>}
            {!shown.length ? <p className="empty">{vall ? 'NCC này chưa có món nào đang bán.' : 'Chưa có món nào cần đặt. Xem Tất cả để chọn thêm.'}</p> : (
              <div className="list">
                {shown.slice(0, SHOW).map(({ p, i }) => {
                  const d = draftOf(p.id);
                  return (
                    <div className="li" key={p.id}>
                      <button className="li-main" aria-expanded={vopen === p.id} onClick={() => setVopen(vopen === p.id ? null : p.id)}>
                        <div className="grow">
                          <div className="lot-name">{pname(p)}</div>
                          <div className="note num">{p.ax_code} · {infoText(i)}</div>
                          {i.tag && <span className={`pill ${TONE[i.tag]}`}>{TAG_TEXT[i.tag]}</span>}
                        </div>
                        <div className="num" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          {d ? <b>Đặt {d.qty}</b> : (i.suggest ?? 0) > 0 ? <span className="note">Gợi ý {i.suggest}</span> : null}
                        </div>
                      </button>
                      {vopen === p.id && <div className="li-edit">{card(p)}</div>}
                    </div>
                  );
                })}
              </div>
            )}
            {shown.length > SHOW && <p className="note">Còn {shown.length - SHOW} món, quét hoặc tìm theo tên để thêm.</p>}
          </>
        )}
      </>
    );
  }

  // ---------- trang chính ----------
  const group = (ls: Line[], k: (l: Line) => string) => {
    const m = new Map<string, Line[]>();
    for (const l of ls) m.set(k(l), [...(m.get(k(l)) ?? []), l]);
    return [...m].sort(([a, x], [b, y]) => vInfo(a.split('|')[0], x).name.localeCompare(vInfo(b.split('|')[0], y).name, 'vi'));
  };
  const drafts = group((lines ?? []).filter(l => l.status === 'draft'), vkey);
  const ordered = group((lines ?? []).filter(l => l.status === 'ordered'), l => `${vkey(l)}|${iso(new Date(l.ordered_at!))}`);
  const received = group((lines ?? []).filter(l => l.status === 'received'), l => `${vkey(l)}|${iso(new Date(l.received_at!))}`);
  const nDraft = drafts.reduce((s, [, ls]) => s + ls.length, 0);

  return (
    <>
      <h2 className="title">Đặt hàng</h2>
      <Scanner onCode={onCode} />
      <div className="search"><Icon name="search" size={18} />
        <input type="search" enterKeyHint="search" aria-label="Tìm sản phẩm" placeholder="Tên, mã AX hoặc mã vạch" value={q} onChange={e => type(e.target.value)} />
      </div>
      <button className="block" onClick={() => setPicking(true)}><Icon name="truck" size={18} />Chọn nhà cung cấp</button>
      {msgEl}
      {hits && !pick && (hits.length
        ? <div className="list">{hits.map(p => <ProductRow key={p.id} p={p} onClick={() => { setPick(p); setHits(null); setQ(''); scrollTo(0, 0); }} />)}</div>
        : <p className="note">Không tìm thấy “{q.trim()}”.</p>)}
      {pick && <div className="panel">{card(pick)}</div>}
      {statErr && <p className="note warn">Chưa tải được số bán: chỉ hiện tồn, chưa có gợi ý số lượng.</p>}

      <div className="sec"><h2>Danh sách đặt</h2><span className="cnt">{nDraft} món</span></div>
      {lines == null ? <LotsLoading /> : !drafts.length && <p className="note">Chưa có món nào. Quét, tìm sản phẩm hoặc chọn NCC để thêm.</p>}
      {drafts.map(([k, ls]) => {
        const v = vInfo(k, ls);
        return (
          <section className="panel" key={k}>
            <div className="row">
              <Icon name="truck" size={20} />
              <div className="grow"><div className="lot-name">{v.name}</div><div className="note">{[v.code, `${ls.length} món`, `${ls.reduce((s, l) => s + l.qty, 0)} cái`].filter(Boolean).join(' · ')}</div></div>
              {write && <button className="sm pri" disabled={busy} onClick={() => exportVendor(k, ls, false)}><Icon name="download" size={16} />Xuất Excel</button>}
            </div>
            <div className="list">
              {[...ls].sort(byName).map(l => (
                <div className="li" key={l.id}>
                  <button className="li-main" onClick={() => { setPick(l.products); scrollTo(0, 0); }}>
                    <div className="grow">
                      <div className="lot-name">{pname(l.products)}</div>
                      <div className="note num">{[l.products.ax_code, `tồn ${Number(l.products.stock_qty) || 0}`, l.note].filter(Boolean).join(' · ')}</div>
                    </div>
                    <b className="num">{l.qty}</b>
                  </button>
                </div>
              ))}
            </div>
          </section>
        );
      })}

      {hints.length > 0 && (
        <>
          <div className="sec"><h2>Nên đặt hàng</h2></div>
          <p className="note">NCC có món hết hàng, sắp hết hoặc bán chạy (số bán {STAT_DAYS} ngày gần nhất). Bấm để xem món cần đặt.</p>
          <div className="list">
            {hints.map(h => {
              const v = vendors.get(h.vendorId);
              if (!v) return null;
              return (
                <div className="li" key={h.vendorId}>
                  <button className="li-main" onClick={() => { setVendor(v); setVall(false); setPick(null); scrollTo(0, 0); }}>
                    <div className="grow">
                      <div className="lot-name">{v.name}</div>
                      <div className="note">
                        {h.out > 0 && <span className="bad">{h.out} hết hàng</span>}{h.out > 0 && (h.low > 0 || h.fast > 0) && ' · '}
                        {h.low > 0 && <span className="warn">{h.low} sắp hết</span>}{h.low > 0 && h.fast > 0 && ' · '}
                        {h.fast > 0 && <span>{h.fast} bán chạy</span>}
                      </div>
                    </div>
                    <Icon name="chev" size={18} />
                  </button>
                </div>
              );
            })}
          </div>
        </>
      )}

      {ordered.length > 0 && <div className="sec"><h2>Đã đặt, chờ hàng về</h2><span className="cnt">{ordered.reduce((s, [, ls]) => s + ls.length, 0)} món</span></div>}
      {ordered.map(([k, ls]) => {
        const v = vInfo(k.split('|')[0], ls), when = ls[0].ordered_at!, late = ago(when) > LATE_DAYS;
        return (
          <section className="panel" key={k}>
            <div className="row">
              <Icon name="truck" size={20} />
              <div className="grow"><div className="lot-name">{v.name}</div>
                <div className={`note ${late ? 'warn' : ''}`}>Đặt ngày {day(when)} · {ls.length} món{late ? ` · đã ${ago(when)} ngày chưa về` : ''}</div></div>
            </div>
            <div className="actions">
              <button className="sm" disabled={busy} onClick={() => exportVendor(k.split('|')[0], ls, true)}><Icon name="download" size={16} />Xuất lại</button>
              {write && <button className="sm" disabled={busy} onClick={() => undoExport(ls)}>Đưa về danh sách</button>}
              {write && <button className="sm" disabled={busy} onClick={() => reorder(ls)}>Đặt lại</button>}
            </div>
            <div className="list">
              {[...ls].sort(byName).map(l => (
                <div className="li li-body hrow" key={l.id}>
                  <div className="lot-top"><span className="lot-name">{pname(l.products)}</span><span className="lot-qty num">Đặt {l.qty}</span></div>
                  <div className="note num">{[l.products.ax_code, `tồn lúc đặt ${Number(l.stock_at_order) || 0}`, `tồn nay ${Number(l.products.stock_qty) || 0}`, l.note].filter(Boolean).join(' · ')}</div>
                  {write && (
                    <div className="actions">
                      <button className="sm pri" disabled={busy} onClick={() => mark(l, 'received')}>Đã nhận</button>
                      <button className="sm" disabled={busy} onClick={() => mark(l, 'cancelled')}>Hủy đặt</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        );
      })}
      {received.length > 0 && <div className="sec"><h2>Hàng đã về (7 ngày)</h2><span className="cnt">{received.reduce((s, [, ls]) => s + ls.length, 0)} món</span></div>}
      {received.length > 0 && <p className="note">Tự nhận khi nhập file tồn thấy tồn tăng, hoặc khi bấm Đã nhận. Bấm Đặt lại để chép các món vào danh sách đặt mới.</p>}
      {received.map(([k, ls]) => {
        const v = vInfo(k.split('|')[0], ls);
        return (
          <section className="panel" key={k}>
            <div className="row">
              <Icon name="truck" size={20} />
              <div className="grow"><div className="lot-name">{v.name}</div><div className="note">Về ngày {day(ls[0].received_at!)} · {ls.length} món</div></div>
              {write && <button className="sm" disabled={busy} onClick={() => reorder(ls)}>Đặt lại</button>}
            </div>
            <div className="list">
              {[...ls].sort(byName).map(l => (
                <div className="li li-body hrow" key={l.id}>
                  <div className="lot-top"><span className="lot-name">{pname(l.products)}</span><span className="lot-qty num">Đã đặt {l.qty}</span></div>
                  <div className="note num">{[l.products.ax_code, `tồn nay ${Number(l.products.stock_qty) || 0}`].filter(Boolean).join(' · ')}</div>
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </>
  );
}

// Thẻ một sản phẩm: tồn, số bán, gợi ý, các lần đặt trước; nhập số lượng + ghi chú.
function OrderCard({ p, info, cover, draft, past, write, busy, onSave, onRemove, onClose }: {
  p: Product; info: Info; cover: number; draft?: Line; past: Line[]; write: boolean; busy: boolean;
  onSave: (qty: number, note: string) => void; onRemove: (l: Line) => void; onClose: () => void;
}) {
  const [qty, setQty] = useState(String(draft?.qty ?? (info.suggest || '')));
  const [note, setNote] = useState(draft?.note ?? '');
  const n = parseInt(qty) || 0;
  const slow = info.tag === 'slow' || (info.days != null && info.days >= cover * 2);
  return (
    <div className="ocard">
      <div className="row">
        <div className="grow">
          <div className="lot-name">{pname(p)}</div>
          {p.name_vi && <div className="note">{p.name}</div>}
          <div className="note num">{[p.ax_code, p.vendors?.name ?? 'Chưa có NCC'].filter(Boolean).join(' · ')}</div>
        </div>
        <button className="icon" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button>
      </div>
      <p className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
        {info.tag && <span className={`pill ${TONE[info.tag]}`}>{TAG_TEXT[info.tag]}</span>}
        <span className="note">{infoText(info)}{p.stock_at ? ` · số liệu tồn ${day(p.stock_at)}` : ' · chưa có số liệu tồn'}</span>
      </p>
      {info.suggest != null && info.suggest > 0 && <p className="note">Gợi ý đặt <b>{info.suggest}</b> cái (đủ bán {cover} ngày).</p>}
      {info.suggest === 0 && <p className="note">Tồn còn đủ bán hơn {cover} ngày: chưa cần đặt.</p>}
      {slow && n > 0 && <p className="note warn">Hàng bán chậm, tồn còn nhiều: cân nhắc trước khi đặt thêm.</p>}
      {past.map(l => (
        <p key={l.id} className={`note ${l.status === 'ordered' ? 'warn' : ''}`}>
          {l.status === 'ordered' ? `Đã đặt ${l.qty} cái ngày ${day(l.ordered_at!)}, chưa thấy hàng về${ago(l.ordered_at!) > LATE_DAYS ? ` (đã ${ago(l.ordered_at!)} ngày)` : ''}.`
            : `Hàng đợt đặt ${l.qty} cái đã về ngày ${day(l.received_at!)}.`}
        </p>
      ))}
      {write ? (
        <>
          <div className="grid2">
            <div>
              <label className="lbl" htmlFor={'oq' + p.id}>Số lượng đặt</label>
              <input id={'oq' + p.id} inputMode="numeric" value={qty} onChange={e => setQty(e.target.value.replace(/\D/g, '').slice(0, 5))} />
            </div>
            <div>
              <label className="lbl" htmlFor={'on' + p.id}>Ghi chú</label>
              <input id={'on' + p.id} value={note} maxLength={120} placeholder="Không bắt buộc" onChange={e => setNote(e.target.value)} />
            </div>
          </div>
          <div className="actions">
            <button className="pri" disabled={busy || n < 1} onClick={() => onSave(n, note)}>{draft ? 'Lưu số lượng' : 'Thêm vào danh sách'}</button>
            {draft && <button className="danger" disabled={busy} onClick={() => onRemove(draft)}>Bỏ khỏi danh sách</button>}
          </div>
        </>
      ) : <p className="note">Tài khoản chỉ xem: không thêm vào danh sách được.</p>}
    </div>
  );
}
