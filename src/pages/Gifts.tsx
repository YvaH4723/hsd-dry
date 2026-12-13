// Hộp quà: quét các món khách chọn vào một hộp, cho khách xem danh sách kiểu hóa đơn (giá từng món, tổng tiền).
// Lưu trên máy này (localStorage), không cần mạng; máy khác không thấy, đăng xuất thì xóa.
import { useEffect, useRef, useState } from 'react';
import type { Member } from '../supabase.ts';
import { findByCode, money, pname, priceByCode, priceSearch, searchProducts, type PriceItem, type Product } from '../lib/db.ts';
import { isNet, localFindByCode, localPriceByCode } from '../lib/offline.ts';
import { fmt, iso } from '../lib/dates.ts';
import { stockText } from '../lib/forecast.ts';
import { addItem, giftSum, giftText, GIFT_NOTE, lineTotal, newBox, priceText, qtyText, repriced, shortOf, sumLines, type GiftBox, type GiftItem } from '../lib/gift.ts';
import Scanner from '../components/Scanner.tsx';
import Icon from '../components/Icon.tsx';
import { ask } from '../components/Ask.tsx';

export const GIFT_KEY = 'hsd.gifts';
const load = (store: string): GiftBox[] => {
  try { const d = JSON.parse(localStorage.getItem(GIFT_KEY) ?? 'null'); return d?.store === store ? d.boxes : []; } catch { return []; }
};
const today = () => iso(new Date());

// ---------- tra món ----------
const real = (n: unknown) => Number(n) > 0 ? Number(n) : null;
async function fromProduct(p: Product): Promise<GiftItem> {
  // Bảng giá chung trên máy: lấy đơn vị tính (kg…), bù giá còn thiếu, và báo khi hai bảng ghi khác nhau.
  const x = p.ax_code ? await localPriceByCode(p.ax_code).catch(() => null) : null;
  const price = real(p.price) ?? real(x?.price), st = p.stock_qty == null && x?.stock_qty != null ? x : p;   // món có trong danh mục nhưng file tồn xếp quầy khác
  return { key: p.ax_code?.toUpperCase() ?? p.id, ax: p.ax_code, name: pname(p), price, unit: x?.unit ?? null, qty: 1, at: today(),
    other: x && real(x.price) !== price ? real(x.price) : null, stock_qty: st.stock_qty, stock_at: st.stock_at };
}
const fromPrice = (x: PriceItem): GiftItem => ({ key: x.ax_code.toUpperCase(), ax: x.ax_code, name: pname(x), price: real(x.price), unit: x.unit, qty: 1, at: today(), stock_qty: x.stock_qty, stock_at: x.stock_at });

// Quầy Dry trước, rồi bảng giá cả cửa hàng. Mạng treo quá 8 giây: tìm trong bản lưu trên máy.
// Trả null: chắc chắn không có. Ném lỗi: chưa tra được.
async function lookup(store: string, code: string): Promise<GiftItem | null> {
  let err: unknown = null, net = navigator.onLine;
  const slow = () => new Promise<never>((_, no) => setTimeout(() => no(new Error('timeout')), 8000));
  const p = await (net ? Promise.race([findByCode(store, code), slow()]).catch(() => { net = false; return localFindByCode(code); }) : localFindByCode(code))
    .catch(e => { err = e; return null; });
  if (p) return fromProduct(p);
  const x = await (net ? priceByCode(store, code) : localPriceByCode(code));
  if (x) return fromPrice(x);
  if (err) throw err;
  return null;
}

export default function Gifts({ member }: { member: Member }) {
  const store = member.store_id;
  const [boxes, setBoxes] = useState<GiftBox[]>(() => load(store));
  const [openId, setOpenId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [unsaved, setUnsaved] = useState(false);
  useEffect(() => {
    try { localStorage.setItem(GIFT_KEY, JSON.stringify({ store, boxes })); setUnsaved(false); } catch { setUnsaved(true); }
  }, [boxes, store]);

  const warn = unsaved && <p className="msg bad">Máy không lưu được hộp quà (bộ nhớ đầy hoặc đang ở chế độ ẩn danh). Đóng app là mất, nên gửi danh sách ra ngoài trước.</p>;
  const open = boxes.find(b => b.id === openId);
  if (open) return <>
    {warn}
    <BoxView key={open.id} store={store} b={open} set={fn => setBoxes(bs => bs.map(b => b.id === open.id ? fn(b) : b))}
      back={() => { setOpenId(null); scrollTo(0, 0); }}
      remove={async () => {
        if (!await ask({ title: `Xóa hộp quà "${open.name}"?`, body: `${open.items.length} món trong hộp sẽ mất, không khôi phục được.`, ok: 'Xóa', danger: true })) return;
        setBoxes(bs => bs.filter(b => b.id !== open.id)); setOpenId(null); scrollTo(0, 0);
      }} />
  </>;

  function create() {
    const b = newBox(crypto.randomUUID(), name.trim() || `Hộp quà ${boxes.length + 1}`, today());
    setBoxes([b, ...boxes]); setName(''); setOpenId(b.id); scrollTo(0, 0);
  }
  return (
    <>
      <h2 className="title">Hộp quà</h2>
      {warn}
      <form className="panel" onSubmit={e => { e.preventDefault(); create(); }}>
        <label className="lbl" htmlFor="gift-new">Tên khách (để trống cũng được)</label>
        <input id="gift-new" value={name} maxLength={60} placeholder="Ví dụ: Chị Lan" onChange={e => setName(e.target.value)} />
        <button type="submit" className="pri block"><Icon name="plus" size={18} />Tạo hộp quà mới</button>
      </form>
      {boxes.length > 0 && <>
        <div className="sec"><h2>Các hộp đang có</h2><span className="cnt">{boxes.length}</span></div>
        <div className="list">{boxes.map(b => (
          <div className="li" key={b.id}>
            <button className="li-main" onClick={() => { setOpenId(b.id); scrollTo(0, 0); }}>
              <div className="grow"><div className="lot-name">{b.name}</div>
                <div className="note num">{[`${b.items.length} món`, b.boxes > 1 && `${b.boxes.toLocaleString('vi-VN')} hộp`, fmt(b.at)].filter(Boolean).join(' · ')}</div></div>
              <b className="num">{money(giftSum(b).total)}</b>
              <Icon name="chev" size={18} />
            </button>
          </div>
        ))}</div>
      </>}
      <p className="note">Hộp quà chỉ lưu trên máy này: máy khác không thấy, đăng xuất là mất. App không trừ tồn kho.</p>
    </>
  );
}

type Hit = { key: string; name: string; note: string; get: () => Promise<GiftItem> };
function BoxView({ store, b, set, back, remove }: { store: string; b: GiftBox; set: (fn: (b: GiftBox) => GiftBox) => void; back: () => void; remove: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const [msg, setMsg] = useState<{ text: string; tone?: string } | null>(null);
  const [miss, setMiss] = useState<{ code: string; net: boolean }[]>([]);      // mã chưa vào hộp: giữ lại tới khi xử lý, không để sót món
  const [hits, setHits] = useState<{ q: string; list: Hit[] } | null>(null);
  const [manual, setManual] = useState<{ name: string; price: number; code?: string } | null>(null);
  const [bill, setBill] = useState(false);
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);                                         // số mã đang tra: chưa xong thì chưa cho khách xem
  const cur = useRef(b); cur.current = b;
  const s = giftSum(b);

  const put = (it: GiftItem) => {
    const old = cur.current.items.find(x => x.key === it.key);
    set(x => addItem(x, it));
    setMsg({ text: `${old ? `Đã có trong hộp, giờ là ${qtyText({ ...old, qty: old.qty + it.qty })}` : 'Đã thêm'}: ${it.name} · ${priceText(old?.edited ? old : it)}`, tone: it.price || old?.price ? 'ok' : 'warn' });
  };
  // Quét nhanh nhiều món: mỗi mã tra riêng, món nào xong vào hộp món đó.
  async function onCode(raw: string) {
    const code = raw.trim();
    if (!code || !root.current?.offsetParent) return;                          // đang mở Thêm lô đè lên: không tính vào hộp
    const digits = /^\d{6,14}$/.test(code);
    setHits(null);
    const hand = cur.current.items.find(x => x.key === code);                  // mã lạ đã nhập tay trước đó: quét lại thì cộng 1
    if (hand) return put({ ...hand, qty: 1 });
    setMsg({ text: 'Đang tìm ' + code + '…' }); setWait(n => n + 1);
    try {
      const it = await lookup(store, code);
      if (it) { setMiss(m => m.filter(x => x.code !== code)); return put(it); }
      if (digits) { setMsg(null); setMiss(m => [...m.filter(x => x.code !== code), { code, net: false }]); return; }
      await search(code);
    } catch (e) {
      if (digits) { setMsg(null); setMiss(m => [...m.filter(x => x.code !== code), { code, net: true }]); }
      else setMsg({ text: isNet(e) ? 'Đang mất mạng và máy chưa lưu bảng giá. Thử lại khi có mạng.' : 'Lỗi: ' + (e as Error).message, tone: 'bad' });
    } finally { setWait(n => n - 1); }
  }
  async function search(q: string) {
    const r = await searchProducts(store, q, 20);
    const dry = new Set(r.data.map(p => p.ax_code)), more = await priceSearch(store, q).catch(() => []);
    if (r.error && !more.length) throw new Error(r.error.message);
    const note = (ax: string | null, price: number | null, stock?: string) => [ax, real(price) ? money(price) : 'Chưa có giá', stock].filter(Boolean).join(' · ');
    const list: Hit[] = [
      ...r.data.map(p => ({ key: p.id, name: pname(p), note: note(p.ax_code, p.price, stockText(p)?.text), get: () => fromProduct(p) })),
      ...more.filter(x => !dry.has(x.ax_code)).map(x => ({ key: x.ax_code, name: pname(x), note: note(x.ax_code, x.price, stockText(x)?.text), get: async () => fromPrice(x) })),
    ];
    setMsg(list.length ? null : { text: `Không tìm thấy “${q}”. Thử bớt chữ, hoặc bấm Nhập tay.`, tone: 'warn' });
    setHits(list.length ? { q, list } : null);
  }

  const patch = (key: string, p: Partial<GiftItem>) => set(x => ({ ...x, items: x.items.map(i => i.key === key ? { ...i, ...p } : i) }));
  async function drop(i: GiftItem) {
    if (await ask({ title: 'Bỏ món này khỏi hộp?', body: i.name, ok: 'Bỏ', danger: true })) set(x => ({ ...x, items: x.items.filter(y => y.key !== i.key) }));
  }

  // Hộp để qua ngày: giá có thể đã đổi. Không tự đổi giá đã báo khách, để nhân viên bấm.
  const old = b.items.filter(i => i.ax && !i.edited && i.at !== today());
  async function refresh() {
    setBusy(true);
    const diff: string[] = []; let fail = 0;
    for (const i of old) {
      const now = await lookup(store, i.ax!).catch(() => null);
      if (!now?.price) { fail++; continue; }
      if (now.price !== i.price) diff.push(`${i.name}: ${money(i.price) || 'chưa có giá'} → ${money(now.price)}`);
      set(x => ({ ...x, items: x.items.map(y => y.key === i.key ? repriced(y, now) : y) }));
    }
    setBusy(false);
    setMsg({ text: [diff.length ? `Giá đã đổi ${diff.length} món:\n${diff.join('\n')}` : fail < old.length && 'Giá không đổi.', fail > 0 && `${fail} món chưa tra được giá mới, vẫn giữ giá cũ.`].filter(Boolean).join('\n'), tone: fail ? 'warn' : 'ok' });
  }

  if (bill) return <Bill b={b} close={() => { setBill(false); scrollTo(0, 0); }} />;
  return (
    <div ref={root} className="page">
      <button className="back" onClick={back}><Icon name="back" size={20} />Các hộp quà</button>
      <input aria-label="Tên khách" value={b.name} maxLength={60} onChange={e => { const name = e.target.value; set(x => ({ ...x, name })); }} onBlur={() => set(x => x.name.trim() ? x : { ...x, name: 'Hộp quà' })} />
      <Scanner once onCode={onCode} />
      {msg && <p className={`msg ${msg.tone ?? ''}`} role="status" style={{ whiteSpace: 'pre-line' }}>{msg.text}</p>}
      {miss.map(m => (
        <div className="panel" key={m.code} role="alert">
          <p className="warn">{m.net ? 'Chưa tra được mã' : 'Không có trong bảng giá: mã'} <b className="num">{m.code}</b>. Món này <b>chưa vào hộp</b>.</p>
          <div className="grid2">
            {m.net ? <button onClick={() => onCode(m.code)}>Thử lại</button> : <button onClick={() => setMiss(x => x.filter(y => y !== m))}>Bỏ qua</button>}
            <button onClick={() => setManual({ name: '', price: 0, code: m.code })}><Icon name="edit" size={18} />Nhập tay</button>
          </div>
        </div>
      ))}
      {hits && <>
        <div className="sec"><h2>Kết quả “{hits.q}”</h2><button className="sm ghost" onClick={() => setHits(null)}>Đóng</button></div>
        <div className="list">{hits.list.map(h => (
          <div className="li" key={h.key}>
            <button className="li-main" onClick={async () => { setHits(null); put(await h.get()); }}>
              <div className="grow"><div className="lot-name">{h.name}</div><div className="note num">{h.note}</div></div>
              <Icon name="plus" size={20} />
            </button>
          </div>
        ))}</div>
      </>}
      {manual ? (
        <form className="panel" onSubmit={e => {
          e.preventDefault();
          if (!manual.name.trim() || !manual.price) return;
          put({ key: manual.code ?? crypto.randomUUID(), ax: null, name: manual.name.trim(), price: manual.price, unit: null, qty: 1, at: today(), edited: true });
          setMiss(m => m.filter(x => x.code !== manual.code)); setManual(null);
        }}>
          <h2>Nhập tay một món</h2>
          {manual.code && <p className="note num">Mã {manual.code}</p>}
          <label className="lbl" htmlFor="gift-mn">Tên món</label>
          <input id="gift-mn" autoFocus maxLength={80} value={manual.name} onChange={e => setManual({ ...manual, name: e.target.value })} />
          <label className="lbl">Giá 1 cái (đ)<NumIn label="Giá một cái" value={manual.price} set={price => setManual(m => m && { ...m, price })} /></label>
          <div className="grid2">
            <button type="submit" className="pri" disabled={!manual.name.trim() || !manual.price}>Thêm vào hộp</button>
            <button type="button" onClick={() => setManual(null)}>Hủy</button>
          </div>
        </form>
      ) : <button className="block" onClick={() => setManual({ name: '', price: 0 })}><Icon name="edit" size={18} />Nhập tay món không có mã</button>}

      <div className="sec"><h2>Trong một hộp</h2><span className="cnt">{b.items.length} món</span></div>
      {old.length > 0 && <div className="msg warn"><p>Giá của {old.length} món lấy từ hôm trước, có thể đã đổi.</p><button className="sm" style={{ marginTop: 8 }} disabled={busy} onClick={refresh}>{busy ? 'Đang tra…' : 'Cập nhật giá'}</button></div>}
      {!b.items.length ? <p className="empty"><Icon name="gift" size={30} />Chưa có món nào. Bật camera ở trên rồi quét từng món.</p>
        : <div className="list">{[...b.items].reverse().map(i => <Row key={i.key} i={i} boxes={b.boxes} patch={p => patch(i.key, p)} drop={() => drop(i)} />)}</div>}

      <div className="panel">
        <div className="gift-fees">
          <div className="lbl">Số hộp giống nhau<Stepper label="Số hộp" value={b.boxes} set={boxes => set(x => ({ ...x, boxes }))} /></div>
          <label className="lbl">Giảm giá cả đơn (đ)<NumIn label="Giảm giá cả đơn" value={b.discount} set={discount => set(x => ({ ...x, discount }))} /></label>
          <label className="lbl">Vỏ hộp, mỗi hộp (đ)<NumIn label="Tiền vỏ hộp, mỗi hộp" value={b.wrap} set={wrap => set(x => ({ ...x, wrap }))} /></label>
          <label className="lbl">Công gói, mỗi hộp (đ)<NumIn label="Công gói, mỗi hộp" value={b.work} set={work => set(x => ({ ...x, work }))} /></label>
        </div>
        {s.tooMuch && <p className="note bad">Giảm giá lớn hơn tiền hàng: xem lại số vừa nhập.</p>}
      </div>
      <button className="danger block" onClick={remove}><Icon name="trash" size={18} />Xóa hộp quà này</button>

      <div className="savebar">
        <div className="gift-total"><div>Tổng cộng{b.boxes > 1 && <div className="note num">{money(s.perBox)} × {b.boxes.toLocaleString('vi-VN')} hộp{b.discount > 0 && ' − giảm'}</div>}</div><b className="num">{money(s.total)}</b></div>
        {(wait > 0 || s.noPrice > 0 || miss.length > 0) && <p className="note warn">{[wait > 0 && `Đang tra ${wait} mã…`, s.noPrice > 0 && `${s.noPrice} món cần nhập giá`, miss.length > 0 && `${miss.length} mã quét chưa vào hộp`].filter(Boolean).join(' · ')}</p>}
        <button className="pri block" disabled={!b.items.length || wait > 0 || s.noPrice > 0 || s.tooMuch} onClick={() => setBill(true)}><Icon name="file" size={18} />Cho khách xem</button>
      </div>
    </div>
  );
}

function Row({ i, boxes, patch, drop }: { i: GiftItem; boxes: number; patch: (p: Partial<GiftItem>) => void; drop: () => void }) {
  const [edit, setEdit] = useState(false);
  const st = stockText(i), short = shortOf(i, boxes);
  return (
    <div className="li gift-row">
      <div className="row">
        <div className="grow"><div className="gift-name">{i.name}</div>
          <div className="note num">{[i.ax, i.edited && 'giá tự nhập'].filter(Boolean).join(' · ')}{st && <>{(i.ax || i.edited) && ' · '}<span className={`stk${st.out || short ? ' out' : ''}`}>{st.text}</span></>}</div></div>
        <button className="icon" aria-label={`Bỏ ${i.name}`} onClick={drop}><Icon name="x" size={18} /></button>
      </div>
      {short && <p className="note bad num">Cần {(i.qty * boxes).toLocaleString('vi-VN')} cái, tồn không đủ.</p>}
      {i.other != null && !i.edited && <p className="note warn num">Bảng giá chung ghi {money(i.other)}: kiểm lại giá trên kệ.</p>}
      {i.unit && <p className="note warn">Giá tính theo {i.unit.toLowerCase()}: sửa số lượng đúng theo {i.unit.toLowerCase()}.</p>}
      <div className="row calc">
        <div className="price">{edit || !i.price
          ? <NumIn label={`Giá ${i.name}`} hint="Nhập giá" auto={edit} value={i.price ?? 0} set={v => { setEdit(true); patch({ price: v || null, edited: v > 0 }); }} done={() => setEdit(false)} />
          : <button className="num" aria-label={`Sửa giá ${priceText(i)}`} onClick={() => setEdit(true)}>{money(i.price)}</button>}</div>
        <Stepper sm label={`Số lượng ${i.name}`} value={i.qty} dec={!!i.unit} set={qty => patch({ qty })} />
        <div className="line num">{i.price ? money(lineTotal(i)) : '—'}</div>
      </div>
    </div>
  );
}

function Stepper({ label, value, set, dec, sm }: { label: string; value: number; set: (n: number) => void; dec?: boolean; sm?: boolean }) {
  return (
    <div className={`stepper${sm ? ' sm' : ''}`}>
      <button type="button" aria-label={`Bớt 1: ${label}`} disabled={value <= 1} onClick={() => set(Math.max(1, value - 1))}><Icon name="minus" /></button>
      <NumIn label={label} value={value} set={set} min={1} max={9999} dec={dec} />
      <button type="button" aria-label={`Thêm 1: ${label}`} disabled={value >= 9999} onClick={() => set(Math.min(9999, value + 1))}><Icon name="plus" /></button>
    </div>
  );
}

// Ô số: đang gõ thì để nguyên chữ số, rời ô thì hiện có dấu chấm. Tiền tổng nhảy theo ngay khi gõ. Để trống = min.
function NumIn({ label, value, set, min = 0, max = 999_999_999, dec, hint = '0', auto, done }: { label: string; value: number; set: (n: number) => void; min?: number; max?: number; dec?: boolean; hint?: string; auto?: boolean; done?: () => void }) {
  const [t, setT] = useState<string | null>(null);
  return <input inputMode={dec ? 'decimal' : 'numeric'} autoComplete="off" aria-label={label} placeholder={hint} autoFocus={auto}
    value={t ?? (value ? value.toLocaleString('vi-VN', { maximumFractionDigits: 3 }) : '')}
    onFocus={e => { setT(value ? String(value).replace('.', ',') : ''); const el = e.currentTarget; requestAnimationFrame(() => el.select()); }}
    onChange={e => {
      const v = dec ? e.target.value.replace(/\./g, ',').replace(/[^\d,]/g, '') : e.target.value.replace(/\D/g, '');
      setT(v); set(Math.min(max, Math.round((parseFloat(v.replace(',', '.')) || 0) * 1000) / 1000 || min));
    }}
    onKeyDown={e => e.key === 'Enter' && e.currentTarget.form == null && e.currentTarget.blur()}
    onBlur={() => { setT(null); done?.(); }} />;
}

// Màn đưa cho khách: chỉ tên món, số lượng, giá, tổng tiền. Không hiện tồn kho, mã nội bộ.
function Bill({ b, close }: { b: GiftBox; close: () => void }) {
  const [msg, setMsg] = useState('');
  const day = fmt(today());
  useEffect(() => { const o = document.body.style.overflow; document.body.style.overflow = 'hidden'; return () => { document.body.style.overflow = o; }; }, []);
  async function send() {
    const text = giftText(b, day);
    try {
      if (navigator.share) await navigator.share({ text });
      else { await navigator.clipboard.writeText(text); setMsg('Đã chép danh sách. Mở Zalo rồi dán vào tin nhắn.'); }
    } catch (e: any) { if (e?.name !== 'AbortError') setMsg('Máy này không gửi được. Chụp màn hình rồi gửi ảnh cho khách.'); }
  }
  return (
    <div className="bill" role="dialog" aria-modal="true" aria-label="Danh sách cho khách xem">
      <div className="bill-in">
        <h2>{b.name}</h2>
        <p className="note num">Hộp quà · {day}</p>
        <ol className="bill-list">{b.items.map(i => (
          <li key={i.key}><div>{i.name}<div className="note num">{qtyText(i)} × {priceText(i)}</div></div><b className="num">{money(lineTotal(i))}</b></li>
        ))}</ol>
        <dl className="bill-sum num">{sumLines(b).flatMap(([t, v]) => [<dt key={t}>{t}</dt>, <dd key={t + 'v'}>{money(v)}</dd>])}</dl>
        <div className="bill-total"><span>Tổng cộng</span><b className="num">{money(giftSum(b).total)}</b></div>
        <p className="note center">{GIFT_NOTE}</p>
        {msg && <p className="msg" role="status" style={{ marginTop: 12 }}>{msg}</p>}
        <div className="stack">
          <button className="pri block" onClick={send}><Icon name="upload" size={18} />Gửi danh sách cho khách</button>
          <button className="block" onClick={close}>Đóng</button>
        </div>
      </div>
    </div>
  );
}
