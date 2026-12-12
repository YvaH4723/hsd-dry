import { useEffect, useRef, useState } from 'react';
import { supabase, canWrite, type Member } from '../supabase.ts';
import { pname, useNames, useShelves, useTerms, useZones, zoneFilter } from '../lib/db.ts';
import ZoneChips from '../components/ZoneChips.tsx';
import LotSearchBar, { useLotSearch } from '../components/LotSearch.tsx';
import { loadBatches, onResume, updateBatchOffline, useSync } from '../lib/offline.ts';
import { actionFor, type Action } from '../lib/action.ts';
import { forecast, reconMeta, slowMeta, stockText, type FcData } from '../lib/forecast.ts';
import { restockGaps, restockMeta, WINDOW_DAYS, type Gap, type RestockRow } from '../lib/restock.ts';
import { unaccent } from '../lib/cadencia.ts';
import { STAT_DAYS } from '../lib/order.ts';
import { daysLeft, fmt, whoLine } from '../lib/dates.ts';
import { LotsLoading, type LotRow } from '../components/Lot.tsx';
import Icon from '../components/Icon.tsx';
import { ask } from '../components/Ask.tsx';

type Tone = 'bad' | 'ret' | 'disc' | 'pick';
type Tile = 'over' | 'ret' | 'disc' | 'pick';
type Btn = [status: string, label: string, pri?: boolean];
type Item = { l: LotRow; a: Action; tone: Tone; btns: Btn[]; meta: string };
type Group = { key: string; title: string; tone: Tone; tile: Tile; items: Item[]; note?: string };
type By = 'viec' | 'ncc' | 'ke';
const SOON = 7;
const DONE: Record<string, string> = { sold_out: 'Đã bán hết', discarded: 'Đã hủy', return_notified: 'Đã báo trả', discounted: 'Đã dán giảm giá', returned: 'NCC đã lấy', on_shelf: 'Đã đưa về trên kệ' };
const TILES: [Tile, string][] = [['over', 'Quá hạn'], ['ret', 'Báo trả'], ['disc', 'Giảm giá'], ['pick', 'Chờ NCC']];
const TILE_TONE: Record<Tile, Tone> = { over: 'bad', ret: 'ret', disc: 'disc', pick: 'pick' };
const BY_KEY = 'hsd.todayBy';
const when = (d: number) => d < 0 ? `quá ${-d} ngày` : d === 0 ? 'hôm nay' : `còn ${d} ngày`;

// "Hôm nay cần làm". Đầu trang: 4 ô đếm (bấm để chỉ xem việc đó). Dưới: nhóm gập/mở, tên nhóm dính đầu màn khi kéo.
// Mỗi lô một dòng; bấm vào mới hiện chi tiết và nút xử lý. Có thể gom theo việc, theo NCC hoặc theo kệ.
export default function Today({ member, rev, onHistory }: { member: Member; rev?: number; onHistory?: () => void }) {
  const store = member.store_id, write = canWrite(member);
  const terms = useTerms(store);
  const { shelves } = useShelves(store);
  const { zones } = useZones(store);
  const mine = member.zones ?? [];
  const [zone, setZone] = useState(mine.length ? 'mine' : 'all');
  const [lots, setLots] = useState<LotRow[] | null>(null);
  const [fc, setFc] = useState<Map<string, FcData> | null>(null);   // dự báo bán kịp hạn: lỗi/mất mạng thì ẩn, không chặn màn
  const [rg, setRg] = useState<Gap[] | null>(null);                  // gợi ý đã nhập hàng nhưng chưa ghi lô: lỗi/mất mạng thì ẩn
  const [rgOpen, setRgOpen] = useState(false);
  const [hintOpen, setHintOpen] = useState(false);   // 3 nhóm gợi ý gộp chung 1 mục, mặc định thu gọn
  const [err, setErr] = useState('');
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null);
  const [tile, setTile] = useState<Tile | null>(null);
  const [by, setBy] = useState<By>(() => (localStorage.getItem(BY_KEY) as By) || 'viec');
  const [open, setOpen] = useState<Set<string> | null>(null);       // null: mặc định (nhóm quá hạn mở sẵn)
  const [row, setRow] = useState<string | null>(null);              // lô đang mở nút
  const search = useLotSearch();
  const [sel, setSel] = useState<{ group: string; ids: Set<string> } | null>(null);   // chế độ chọn nhiều (chỉ khi bấm "Chọn nhiều")

  // Dự báo cần mạng: lỗi thì bỏ qua, màn Hôm nay vẫn hiện lô như cũ.
  const loadFc = () => Promise.resolve(supabase.rpc('lot_forecast', { p_store: store, p_days: STAT_DAYS })).then(({ data, error }) => {
    if (error || !Array.isArray(data)) return setFc(null);
    setFc(new Map((data as [string, number | null, string | null, number | null, number | null][]).map(([id, stock, at, sold, span]) => [id, {
      stock: stock == null ? null : Number(stock), stockAt: at ?? null,
      sold: sold == null ? null : Number(sold), span: span == null ? null : Number(span),
    }])));
  }, () => setFc(null));
  const loadRg = () => Promise.resolve(supabase.rpc('restock_gap', { p_store: store, p_days: WINDOW_DAYS })).then(({ data, error }) => {
    if (error || !Array.isArray(data)) return setRg(null);
    setRg(restockGaps(data as RestockRow[]));
  }, () => setRg(null));
  const load = () => {
    loadFc();
    loadRg();
    return loadBatches(store, {}).then(d => { setErr(''); setLots(d); }, (e: Error) => setErr(e.message));
  };
  useEffect(() => { load(); return onResume(load); }, [store, rev]);
  const { failed } = useSync();
  useEffect(() => { if (failed.length) load(); }, [failed.length]);   // máy chủ từ chối thay đổi gửi sau: tải lại cho màn đúng thật
  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(null), 6000); return () => clearTimeout(t); } }, [toast]);
  useEffect(() => { try { localStorage.setItem(BY_KEY, by); } catch { /* */ } }, [by]);
  useEffect(() => setOpen(null), [by, tile, search.active]);
  useEffect(() => setSel(null), [by, tile, zone, search.q]);   // đổi bộ lọc: bỏ các lô đang chọn

  const busy = useRef(new Set<string>());                                   // chặn bấm đúp
  async function mark(l: LotRow, status: string, undoable = true) {
    if (busy.current.has(l.id)) return;
    busy.current.add(l.id);
    const prev = l.status;
    setRow(null);
    setLots(ls => ls && ls.map(x => x.id === l.id ? { ...x, status } : x));        // đổi ngay trên màn, gửi sau
    try {
      await updateBatchOffline(store, l.id, { status }, status === 'on_shelf' ? 'undo' : status, { status: prev }, undefined, l.updated_at);
      setToast({ text: `${DONE[status]}: ${pname(l.products)}`, undo: undoable ? () => { setToast(null); mark({ ...l, status }, prev, false); } : undefined });
    } catch (e: any) { const m = 'Chưa lưu được: ' + e.message; await load(); setErr(m); }
    busy.current.delete(l.id);
  }

  // Xử lý cả nhóm lô đã chọn: hỏi lại, đổi lần lượt (chạy được khi mất mạng), một nút Hoàn tác cho cả đợt.
  async function markMany(items: Item[], status: string, label: string) {
    const ls = items.map(x => x.l).filter(l => !busy.current.has(l.id));
    if (!ls.length || !await ask({ title: `${label} ${ls.length} lô?`, body: ls.slice(0, 8).map(l => `• ${pname(l.products)} · SL ${l.qty}`).join('\n') + (ls.length > 8 ? `\n… và ${ls.length - 8} lô khác` : ''), ok: label })) return;
    setSel(null); setRow(null);
    const prev = new Map(ls.map(l => [l.id, l.status]));
    ls.forEach(l => busy.current.add(l.id));
    setLots(xs => xs && xs.map(x => prev.has(x.id) ? { ...x, status } : x));
    let ok = 0;
    try {
      for (const l of ls) {
        await updateBatchOffline(store, l.id, { status }, status, { status: l.status }, undefined, l.updated_at);
        ok++;
      }
    } catch (e: any) { ls.forEach(l => busy.current.delete(l.id)); await load(); setErr(`Đã lưu ${ok}/${ls.length} lô, phần còn lại chưa lưu được: ${e.message}`); return; }
    ls.forEach(l => busy.current.delete(l.id));
    const done = ls.slice(0, ok);
    setToast({ text: `${DONE[status]}: ${ok} lô`, undo: async () => {
      setToast(null);
      setLots(xs => xs && xs.map(x => prev.has(x.id) ? { ...x, status: prev.get(x.id)! } : x));
      try { for (const l of done) await updateBatchOffline(store, l.id, { status: prev.get(l.id)! }, 'undo', { status }, undefined, l.updated_at); }
      catch (e: any) { await load(); setErr('Chưa hoàn tác hết: ' + e.message); }
    } });
  }

  if (!lots || !terms) return err ? <p className="msg bad">{err}</p> : <LotsLoading />;
  const inZone = zoneFilter(zone, mine, shelves);
  const all = lots.map(l => ({ l, a: actionFor(l, l.products, terms) }));
  const base = all.filter(x => inZone(x.l));
  const expired = (l: LotRow) => l.expiry_note !== 'action_date' && daysLeft(l.expiry_date) < 0;
  const open0 = base.filter(x => x.l.status === 'on_shelf' && !expired(x.l));
  const left = (x: { a: Action }) => daysLeft(x.a.date);
  const byDate = (x: { a: Action }, y: { a: Action }) => x.a.date.localeCompare(y.a.date);
  const mk = (tone: Tone, btns: (x: { l: LotRow; a: Action }) => Btn[], meta: (x: { l: LotRow; a: Action }) => string) =>
    (x: { l: LotRow; a: Action }): Item => ({ ...x, tone, btns: btns(x), meta: meta(x) });
  const retMeta = (x: { a: Action }) => `Báo trả trước ${fmt(x.a.date)} · ${when(left(x))}`;
  const groups: Group[] = [
    { key: 'hsd', title: 'Quá HSD, bỏ khỏi kệ', tone: 'bad', tile: 'over',
      items: base.filter(x => expired(x.l) && (x.l.status === 'on_shelf' || x.l.status === 'discounted')).sort((x, y) => x.l.expiry_date.localeCompare(y.l.expiry_date))
        .map(mk('bad', x => [['discarded', 'Đã hủy', true], ...(x.a.kind === 'return' ? [['return_notified', 'Đã báo trả'] as Btn] : []), SOLD], x => `Quá HSD ${-daysLeft(x.l.expiry_date)} ngày`)) },
    { key: 'late', title: 'Quá ngày báo trả', tone: 'bad', tile: 'over',                // NCC không nhận nữa: cho dán giảm giá
      items: open0.filter(x => x.a.kind === 'return' && left(x) < 0).sort(byDate).map(mk('bad', x => [...retBtns(x).slice(0, 1), ['discounted', 'Đã dán giảm giá'] as Btn, SOLD], retMeta)) },
    { key: 'soon', title: `Báo trả trong ${SOON} ngày`, tone: 'ret', tile: 'ret',
      items: open0.filter(x => x.a.kind === 'return' && left(x) >= 0 && left(x) <= SOON).sort(byDate).map(mk('ret', retBtns, retMeta)) },
    { key: 'remind', title: 'Đến ngày nhắc, chưa có HSD', tone: 'ret', tile: 'ret',
      items: open0.filter(x => x.a.kind === 'reminder' && left(x) <= SOON).sort(byDate).map(mk('ret', retBtns, x => `Nhắc ${fmt(x.a.date)} · ${when(left(x))} · chưa có HSD`)) },
    { key: 'watch', title: 'Sắp hết hạn (không đổi trả, không giảm giá)', tone: 'ret', tile: 'ret',
      items: open0.filter(x => x.a.kind === 'watch' && left(x) <= 0).sort(byDate).map(mk('ret', () => [['discarded', 'Đã hủy'], SOLD], x => `HSD ${fmt(x.l.expiry_date)} · còn ${daysLeft(x.l.expiry_date)} ngày`)) },
    { key: 'disc', title: 'Cần dán giảm giá', tone: 'disc', tile: 'disc',
      items: open0.filter(x => x.a.kind === 'discount' && left(x) <= SOON).sort(byDate).map(mk('disc', () => [['discounted', 'Đã dán giảm giá', true], SOLD], x => `Dán giảm giá từ ${fmt(x.a.date)} · ${when(left(x))}`)) },
    { key: 'pick', title: 'Đã báo trả, chờ NCC lấy', tone: 'pick', tile: 'pick',
      items: base.filter(x => x.l.status === 'return_notified').sort(byDate).map(mk('pick', () => [['returned', 'NCC đã lấy', true], ['on_shelf', 'Hoàn tác']], x => `Đã báo trả · ${x.l.expiry_note === 'action_date' ? 'chưa có HSD' : 'HSD ' + fmt(x.l.expiry_date)}`)) },
  ];
  // Chưa rõ điều khoản mà HSD đã gần: có thể NCC cho trả hàng sớm hơn mốc giảm giá 45 ngày, cần đặt điều khoản ngay.
  const shownIds = new Set(groups.flatMap(g => g.items.map(x => x.l.id)));
  groups.push({ key: 'unclear', title: 'Chưa rõ điều khoản, HSD dưới 120 ngày', tone: 'disc', tile: 'disc',
    items: open0.filter(x => x.a.kind === 'discount' && x.a.label && (daysLeft(x.l.expiry_date) <= 120 || x.a.needMfg) && !shownIds.has(x.l.id)).sort(byDate)
      .map(mk('disc', () => [SOLD], x => `HSD ${fmt(x.l.expiry_date)} · tạm giảm giá từ ${fmt(x.a.date)}`)),
    note: 'App đang tạm tính dán giảm giá trước HSD 45 ngày. Nếu NCC cho trả hàng, quản trị viên đặt điều khoản (mở sản phẩm hoặc Khác → Điều khoản) để không lỡ hạn báo trả.' });
  // Gồm cả lô vừa vào nhóm "unclear" (bộ lọc của chính nhóm unclear vẫn dùng shownIds cũ).
  const shownAll = new Set(groups.flatMap(g => g.items.map(x => x.l.id)));
  // Dự báo (cần mạng): lô ghi nhiều hơn tồn D365, và lô với tốc độ bán hiện tại sẽ còn dư khi tới mốc.
  if (fc) {
    // Dự báo phải tính trên mọi lô của cửa hàng (tồn D365 và số bán là toàn cửa hàng), rồi mới lọc theo khu đang xem.
    const f = forecast(all, fc, new Date(), shownAll);
    const actOf = new Map(all.map(x => [x.l.id, x.a]));
    const recon = f.recon.filter(r => inZone(r.l)), slow = f.slow.filter(s => inZone(s.l));
    if (recon.length) groups.push({ key: 'recon', title: 'Lô nhiều hơn tồn kho (có thể đã bán)', tone: 'disc', tile: 'disc',
      items: recon.map((r): Item => ({ l: r.l, a: actOf.get(r.l.id)!, tone: 'disc', btns: r.maybeSold ? [['sold_out', 'Bán hết', true] as Btn] : [SOLD], meta: reconMeta(r) })),
      note: 'Số lô ghi trong app nhiều hơn tồn D365 (file tồn ≤ 3 ngày). App đoán lô HSD sớm nhất đã bán trước; kiểm trên kệ rồi bấm Bán hết hoặc sửa số lượng.' });
    if (slow.length) groups.push({ key: 'slowsell', title: 'Có thể không bán kịp (60 ngày tới)', tone: 'disc', tile: 'disc',
      items: slow.map((s): Item => ({ l: s.l, a: actOf.get(s.l.id)!, tone: 'disc', btns: [SOLD], meta: slowMeta(s) })),
      note: 'Ước tính từ số bán 14 ngày (file tồn kho). Lô HSD sớm được tính bán trước.' });
  }

  const found = groups.map(g => ({ ...g, items: g.items.filter(x => search.match(x.l)) }));
  const count = (t: Tile) => found.filter(g => g.tile === t && g.key !== 'unclear' && !HINT.includes(g.key)).reduce((n, g) => n + g.items.length, 0);
  const total = found.reduce((n, g) => n + g.items.length, 0);
  // Đang lọc theo 1 ô đếm: bỏ 2 nhóm gợi ý để số trên ô khớp danh sách.
  const picked = found.filter(g => g.items.length && !(tile && HINT.includes(g.key)) && (!tile || g.tile === tile));

  // Gom lại theo NCC hoặc kệ: giữ màu việc trên từng dòng. Mỗi lô chỉ 1 dòng, lấy nhóm đứng trước trong picked.
  const view: Group[] = by === 'viec' ? picked : (() => {
    const m = new Map<string, Item[]>(), seen = new Set<string>();
    for (const g of picked) for (const x of g.items) {
      if (seen.has(x.l.id)) continue;
      seen.add(x.l.id);
      const k = by === 'ncc' ? (x.l.products.vendors?.name || x.l.products.vendors?.code || 'Chưa có NCC') : (x.l.shelves?.name ?? 'Chưa gắn kệ');
      m.set(k, [...(m.get(k) ?? []), x]);
    }
    const rank: Record<Tone, number> = { bad: 0, ret: 1, disc: 2, pick: 3 };
    return [...m].map(([k, items]) => {
      const tone = items.reduce<Tone>((t, x) => rank[x.tone] < rank[t] ? x.tone : t, 'pick');
      return { key: k, title: k, tone, tile: 'over' as Tile, items: items.sort((x, y) => rank[x.tone] - rank[y.tone] || byDate(x, y)) };
    }).sort((x, y) => rank[x.tone] - rank[y.tone] || x.title.localeCompare(y.title, 'vi'));
  })();
  // Mặc định: theo việc thì mở nhóm quá hạn (không có thì nhóm đầu); theo NCC/kệ thì mở hết. Đang lọc / tìm: mở hết.
  const isOpen = (g: Group) => (open ?? new Set(tile || search.active || by !== 'viec' ? view.map(v => v.key)
    : (view.some(v => v.tile === 'over') ? view.filter(v => v.tile === 'over') : view.slice(0, 1)).map(v => v.key))).has(g.key);
  const toggle = (g: Group) => {
    const cur = new Set(view.filter(isOpen).map(v => v.key));
    cur.has(g.key) ? cur.delete(g.key) : cur.add(g.key);
    setOpen(cur);
  };
  const today = new Date().toLocaleDateString('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
  const allTodo = groups.reduce((n, g) => n + g.items.length, 0);
  const todo = groups.filter(g => !HINT.includes(g.key)).reduce((n, g) => n + g.items.length, 0);
  const sq = unaccent(search.q.trim());
  const rgItems = !tile && rg ? (sq ? rg.filter(g => unaccent(`${g.name} ${g.ax ?? ''}`).includes(sq)) : rg) : [];
  const hintGroups = view.filter(g => HINT.includes(g.key));
  const hintN = hintGroups.reduce((n, g) => n + g.items.length, 0) + rgItems.length;

  const renderGroup = (g: Group) => {
      const on = isOpen(g);
      const picking = sel?.group === g.key, chosen = picking ? g.items.filter(x => sel!.ids.has(x.l.id)) : [];
      // Nút chung cho các lô đã chọn: chỉ những việc lô nào cũng làm được (không gộp "Hoàn tác").
      const common = chosen.length ? chosen[0].btns.filter(([st]) => st !== 'on_shelf' && chosen.every(x => x.btns.some(([s2]) => s2 === st))) : [];
      const flip = (id: string) => setSel(cur => { const ids = new Set(cur?.ids); ids.has(id) ? ids.delete(id) : ids.add(id); return { group: g.key, ids }; });
      return (
        <section className={`tgrp ${g.tone}`} key={g.key}>
          <button className="tgrp-h" aria-expanded={!!on} onClick={() => toggle(g)}>
            {by !== 'viec' && <Icon name={by === 'ncc' ? 'truck' : 'shelf'} size={17} />}
            <span className="tgrp-t">{g.title}</span>
            <span className="tgrp-n num">{g.items.length}</span>
            <Icon name="chev" size={18} />
          </button>
          {on && g.note && <p className="note">{g.note}</p>}
          {on && write && g.items.length >= 2 && (
            <div className="selbar">
              {!picking ? <button className="ghost sm" onClick={() => { setRow(null); setSel({ group: g.key, ids: new Set() }); }}><Icon name="check" size={16} />Chọn nhiều</button> : <>
                <span className="grow num">Đã chọn {chosen.length}/{g.items.length}</span>
                <button className="ghost sm" onClick={() => setSel({ group: g.key, ids: chosen.length === g.items.length ? new Set() : new Set(g.items.map(x => x.l.id)) })}>{chosen.length === g.items.length ? 'Bỏ chọn' : 'Chọn tất cả'}</button>
                <button className="ghost sm" onClick={() => setSel(null)}>Xong</button>
              </>}
            </div>
          )}
          {on && (
            <div className="list">
              {g.items.map(x => (
                <TodayRow key={x.l.id} x={x} by={by} open={!picking && row === `${g.key}:${x.l.id}`} write={write} checked={picking ? sel!.ids.has(x.l.id) : undefined}
                  onToggle={() => picking ? flip(x.l.id) : setRow(row === `${g.key}:${x.l.id}` ? null : `${g.key}:${x.l.id}`)} onMark={s => mark(x.l, s)} />
              ))}
            </div>
          )}
          {on && picking && chosen.length > 0 && (
            <div className="actions selacts">
              {common.length ? common.map(([st, label, pri]) => <button key={st} className={`sm ${pri ? 'pri' : ''}`} onClick={() => markMany(chosen, st, label)}>{label} ({chosen.length})</button>)
                : <p className="note">Các lô đã chọn không có việc chung, chọn lô cùng loại việc.</p>}
            </div>
          )}
        </section>
      );
  };

  return (
    <>
      <p className="summary">{today.charAt(0).toUpperCase() + today.slice(1)}{todo > 0 && <> · <b>{todo}</b> lô cần xử lý</>}</p>
      {allTodo > 0 && <LotSearchBar q={search.q} setQ={search.setQ} />}
      <ZoneChips zones={zones} mine={mine} value={zone} onChange={setZone} />
      {err && <p className="msg bad">{err}</p>}
      {allTodo > 0 && (
        <div className="tiles" role="group" aria-label="Lọc theo việc">
          {TILES.map(([t, label]) => {
            const n = count(t);
            return (
              <button key={t} className={`tile ${TILE_TONE[t]} ${n ? '' : 'zero'}`} aria-pressed={tile === t} onClick={() => setTile(tile === t ? null : t)}>
                <b className="num">{n}</b><span>{label}</span>
              </button>
            );
          })}
        </div>
      )}
      {allTodo > 0 && (
        <div className="seg" role="group" aria-label="Gom theo">
          {([['viec', 'Theo việc'], ['ncc', 'Theo NCC'], ['ke', 'Theo kệ']] as [By, string][]).map(([k, t]) =>
            <button key={k} aria-pressed={by === k} onClick={() => setBy(k)}>{t}</button>)}
        </div>
      )}
      {!allTodo && (
        <div className="empty">
          <Icon name="checkCircle" size={32} />
          <b>Hôm nay không có việc gì</b>
          <span>Lô sắp đến ngày báo trả hoặc dán giảm giá (trong {SOON} ngày) sẽ hiện ở đây.</span>
        </div>
      )}
      {allTodo > 0 && !view.length && (
        <p className="empty">{search.active ? `Không có lô nào cần xử lý khớp "${search.q.trim()}".` : 'Không có lô nào trong mục này.'}</p>
      )}
      {view.filter(g => !HINT.includes(g.key)).map(renderGroup)}
      {hintN > 0 && (
        <section className="tgrp hint">
          <button className="tgrp-h" aria-expanded={hintOpen} onClick={() => setHintOpen(o => !o)}>
            <span className="tgrp-t">Gợi ý từ tồn kho</span>
            <span className="tgrp-n num">{hintN}</span>
            <Icon name="chev" size={18} />
          </button>
          {hintOpen && <>
      {hintGroups.map(renderGroup)}
      {rgItems.length > 0 && (
        // ponytail: không có nút Bỏ qua, thêm bảng dismissed + migration khi nhân viên kêu nhiễu
        <section className="tgrp disc">
          <button className="tgrp-h" aria-expanded={rgOpen} onClick={() => setRgOpen(o => !o)}>
            <span className="tgrp-t">Có vẻ đã nhập hàng nhưng chưa ghi lô</span>
            <span className="tgrp-n num">{rgItems.length}</span>
            <Icon name="chev" size={18} />
          </button>
          {rgOpen && <p className="note">Theo tồn D365 7 ngày qua</p>}
          {rgOpen && (
            <div className="list">
              {rgItems.map(g => (
                <div className="li li-body row" key={g.id} style={{ color: 'var(--ink)' }}>
                  <span className="kdot disc" aria-hidden="true" />
                  <div className="trow-txt">
                    <span className="lot-name">{g.name}</span>
                    <span className="trow-meta disc">
                      {restockMeta(g)}
                      {g.ax && <span className="mute num"> · {g.ax}</span>}
                    </span>
                  </div>
                  {write && (
                    <button className="sm pri" style={{ flex: 'none' }} onClick={() => document.querySelector<HTMLButtonElement>('nav.tabs button.add')?.click()}>
                      Thêm lô
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
          </>}
        </section>
      )}
      {onHistory && <button className="ghost block" onClick={onHistory}>Xem lô đã xử lý, khôi phục khi bấm nhầm</button>}
      {total !== allTodo && search.active && <p className="note center">Đang lọc {total}/{allTodo} lô theo "{search.q.trim()}"</p>}
      {toast && (
        <div className="toast" role="status">
          <span>{toast.text}</span>
          {toast.undo && <button onClick={toast.undo}>Hoàn tác</button>}
        </div>
      )}
    </>
  );
}

function TodayRow({ x, by, open, write, checked, onToggle, onMark }: { x: Item; by: By; open: boolean; write: boolean; checked?: boolean; onToggle: () => void; onMark: (s: string) => void }) {
  const p = x.l.products, shelf = x.l.shelves?.name ?? 'Chưa gắn kệ', vendor = p.vendors?.name || p.vendors?.code;
  const where = by === 'ke' ? (vendor ?? '') : shelf, who = whoLine(x.l, useNames()), stock = stockText(p);
  return (
    <div className="li">
      <button className="trow" aria-expanded={checked === undefined ? open : undefined} aria-pressed={checked} onClick={onToggle}>
        {checked === undefined ? <span className={`kdot ${x.tone}`} aria-hidden="true" />
          : <span className={`kbox ${checked ? 'on' : ''}`} aria-hidden="true">{checked && <Icon name="check" size={14} />}</span>}
        <span className="trow-txt">
          <span className="trow-name">{pname(p)}</span>
          <span className={`trow-meta ${x.tone}`}>{x.meta}{where && <span className="mute"> · {where}</span>}</span>
        </span>
        <span className="trow-qty num">SL {x.l.qty}{stock && <span className={'stk' + (stock.out ? ' out' : '')}>{stock.text}</span>}</span>
      </button>
      {open && (
        <div className="trow-more">
          <p className="facts-line">
            {x.l.expiry_note === 'action_date' ? <span className="pill">Chưa có HSD</span> : <span className="num">HSD {fmt(x.l.expiry_date)}</span>}
            {x.l.expiry_note === 'estimated' && <span className="pill">HSD ước tính</span>}
            <span>{shelf}</span>
            {vendor && <span>{vendor}</span>}
            {p.ax_code && <span className="num mute">{p.ax_code}</span>}
          </p>
          {who && <p className="note">{who}</p>}
          {x.a.label && x.a.kind !== 'reminder' && <p className="note warn">{x.a.label}{x.a.raw ? ': ' + x.a.raw.replace(/\n/g, ' / ') : ''}</p>}
          {write && (
            <div className="actions">
              {x.btns.map(([status, label, pri]) => <button key={status} className={`sm ${pri ? 'pri' : ''}`} onClick={() => onMark(status)}>{label}</button>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Lô báo trả (hoặc lô chưa có HSD, chỉ có ngày nhắc: chưa biết báo trả hay giảm giá nên cho cả hai nút).
const retBtns = (x: { a: Action }): Btn[] => [['return_notified', 'Đã báo trả', true], ...(x.a.kind === 'reminder' ? [['discounted', 'Đã dán giảm giá'] as Btn] : []), SOLD];
// Lên kệ kiểm thì hàng đã bán hết: bỏ lô khỏi danh sách.
const SOLD: Btn = ['sold_out', 'Bán hết'];
// 2 nhóm chỉ là gợi ý: vẫn hiện trong danh sách nhưng không tính vào 4 ô đếm và dòng "N lô cần xử lý".
const HINT = ['recon', 'slowsell'];
