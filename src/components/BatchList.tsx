import { useEffect, useState } from 'react';
import { supabase, canDelete, canWrite, type Member } from '../supabase.ts';
import { useNames, useShelves, useTerms, useZones, zoneFilter, type Shelf } from '../lib/db.ts';
import { needsCheck } from '../lib/check.ts';
import ZoneChips from './ZoneChips.tsx';
import LotSearchBar, { useLotSearch } from './LotSearch.tsx';
import { isNet, loadBatches, onResume, updateBatchOffline } from '../lib/offline.ts';
import { actionFor, termFor } from '../lib/action.ts';
import { daysLeft, fmt, iso } from '../lib/dates.ts';
import DateInput, { type DateVal } from './DateInput.tsx';
import LotInfo, { LotsLoading, type LotRow } from './Lot.tsx';
import Icon from './Icon.tsx';
import { ask } from './Ask.tsx';

const RANGES = [['all', 'Tất cả'], ['over', 'Quá hạn'], ['7', '≤ 7 ngày'], ['30', '≤ 30 ngày'], ['90', '≤ 90 ngày']] as const;
const rel = (d: number) => d < 0 ? `Quá ${-d} ngày` : d === 0 ? 'Hết hạn hôm nay' : `Còn ${d} ngày`;

// Danh sách lô nhóm theo ngày HSD (giống ExpiryDay). Lô quá hạn chỉ gắn cờ đỏ, không tự trừ tồn.
export default function BatchList({ member, shelfId, productId, rev, onShelves }: { member: Member; shelfId?: string; productId?: string; rev?: number; onShelves?: () => void }) {
  const store = member.store_id;
  const { shelves } = useShelves(store);
  const terms = useTerms(store);
  const { zones } = useZones(store);
  const mine = member.zones ?? [];
  const [zone, setZone] = useState(mine.length ? 'mine' : 'all');
  const [rows, setRows] = useState<LotRow[] | null>(null);
  const [range, setRange] = useState<string>('all');
  const [edit, setEdit] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [shelfF, setShelfF] = useState('');
  const [kind, setKind] = useState('');
  const search = useLotSearch();
  const names = useNames();
  const [chk, setChk] = useState('');

  // ponytail: kiểm kệ cần mạng, đưa vào outbox nếu quầy hay kiểm lúc mất mạng
  async function check(id: string) {
    const { error } = await supabase.rpc('check_batches', { p_store: store, p_ids: [id] });
    if (error) { setChk(isNet(error) ? 'Kiểm kệ cần có mạng' : 'Lỗi: ' + error.message); return; }
    setChk('');
    const me = (await supabase.auth.getSession()).data.session?.user.id ?? null;
    setRows(rs => rs && rs.map(r => r.id === id ? { ...r, last_checked_at: new Date().toISOString(), last_checked_by: me } : r));
  }

  const load = () => loadBatches(store, { shelfId, productId }).then(d => { setErr(''); setRows(d); }, (e: Error) => setErr(e.message));
  useEffect(() => { load(); return onResume(load); }, [store, shelfId, productId, rev]);

  const top = !productId && !shelfId;           // chỉ lọc khu ở tab Hết hạn
  const kindOf = (b: LotRow) => b.expiry_note === 'action_date' ? 'nohsd' : terms ? actionFor(b, b.products, terms).kind : '';
  const all = (rows ?? []).filter(top ? zoneFilter(zone, mine, shelves) : () => true)
    .filter(b => search.match(b) && (!shelfF || (b.shelf_id ?? 'none') === shelfF) && (!kind || kindOf(b) === kind));
  const noHsd = all.filter(b => b.expiry_note === 'action_date');
  const dated = all.filter(b => b.expiry_note !== 'action_date');
  const over = dated.filter(b => daysLeft(b.expiry_date) < 0).length;
  const shown = dated.filter(b => range === 'all' || (range === 'over' ? daysLeft(b.expiry_date) < 0 : daysLeft(b.expiry_date) <= +range));
  const byDate = new Map<string, LotRow[]>();
  for (const b of shown) byDate.set(b.expiry_date, [...(byDate.get(b.expiry_date) ?? []), b]);

  const row = (b: LotRow) => {
    const info = <LotInfo l={b} a={terms ? actionFor(b, b.products, terms) : undefined} title={productId ? (b.shelves?.name ?? 'Chưa gắn kệ') : undefined}
      showShelf={!productId && !shelfId} showHsd={false} />;
    return (
      <div className="li" key={b.id}>
        {canWrite(member)
          ? <button className="li-main" aria-expanded={edit === b.id} onClick={() => setEdit(edit === b.id ? null : b.id)}>{info}</button>
          : <div className="li-body">{info}</div>}
        {shelfId && (
          <div className="row" style={{ padding: '0 14px 10px', alignItems: 'center', gap: 8 }}>
            <span className={'note grow' + (needsCheck(b) ? ' warn' : '')}>
              {b.last_checked_at ? `Kiểm lần cuối ${fmt(iso(new Date(b.last_checked_at))).slice(0, 5)} · ${b.last_checked_by ? names[b.last_checked_by] ?? 'người cũ' : ''}` : 'Chưa kiểm'}
            </span>
            {canWrite(member) && (b.status === 'on_shelf' || b.status === 'discounted') && <button onClick={() => check(b.id)}>Còn trên kệ</button>}
          </div>
        )}
        {edit === b.id && <Editor b={b} pct={terms ? termFor(b.products, terms.idx).pct ?? null : null} member={member} shelves={shelves} done={() => { setEdit(null); load(); }} />}
      </div>
    );
  };

  return (
    <>
      {!productId && rows && (
        <p className="summary">
          <b>{all.length}</b> lô {shelfId ? 'trên kệ' : 'đang theo dõi'} · <b className={over ? 'bad' : ''}>{over}</b> quá hạn
          {noHsd.length > 0 && <> · <b className="warn">{noHsd.length}</b> chưa có HSD</>}
        </p>
      )}
      {chk && <p className="bad" role="alert">{chk}</p>}
      {top && rows && rows.length > 0 && <LotSearchBar q={search.q} setQ={search.setQ} />}
      {top && <ZoneChips zones={zones} mine={mine} value={zone} onChange={setZone} />}
      {top && rows && rows.length > 0 && (
        <div className="grid2">
          <select aria-label="Lọc theo kệ" value={shelfF} onChange={e => setShelfF(e.target.value)}>
            <option value="">Tất cả kệ</option>
            {shelves.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            <option value="none">Chưa gắn kệ</option>
          </select>
          <select aria-label="Lọc theo việc" value={kind} onChange={e => setKind(e.target.value)}>
            <option value="">Mọi việc</option>
            <option value="return">Báo trả NCC</option>
            <option value="discount">Dán giảm giá</option>
            <option value="watch">Chỉ nhắc</option>
            <option value="nohsd">Chưa có HSD</option>
          </select>
        </div>
      )}
      {top && onShelves && <button className="ghost sm" onClick={onShelves}><Icon name="shelf" size={17} />Xem lô theo từng kệ, sửa kệ</button>}
      {!productId && all.length > 0 && (
        <div className="chips" role="group" aria-label="Lọc theo số ngày còn lại">
          {RANGES.map(([k, t]) => <button key={k} aria-pressed={range === k} onClick={() => setRange(k)}>{t}</button>)}
        </div>
      )}
      {err && <p className="msg bad">{err}</p>}
      {rows == null ? (!err && <LotsLoading />) : !all.length && rows.length && top ? (
        <p className="empty">{search.active ? `Không có lô nào khớp "${search.q.trim()}".` : 'Không có lô nào khớp bộ lọc.'}</p>
      ) : !all.length ? (
        <div className="empty">
          <Icon name="box" size={28} />
          <b>{productId ? 'Sản phẩm này chưa có lô nào' : shelfId ? 'Kệ này chưa có lô nào' : 'Chưa có lô nào'}</b>
          {canWrite(member) && <span>Bấm nút + ở giữa thanh dưới để thêm lô.</span>}
        </div>
      ) : (
        <>
          {range === 'all' && noHsd.length > 0 && (
            <section className="grp">
              <div className="sec"><h2><span className="dot warn" />Cần nhập HSD thật</h2><span className="cnt">{noHsd.length} lô</span></div>
              <p className="note">Lô chuyển từ ExpiryDay chỉ có ngày nhắc. Bấm vào lô, nhập HSD in trên bao bì.</p>
              <div className="list">{noHsd.map(row)}</div>
            </section>
          )}
          {[...byDate].map(([date, items]) => {
            const d = daysLeft(date);
            return (
              <section className="grp" key={date}>
                <div className="sec">
                  <h3 className="num">{fmt(date)}</h3>
                  <span className={`rel ${d < 0 ? 'bad' : d <= 7 ? 'warn' : ''}`}>{rel(d)} · {items.length} lô</span>
                </div>
                <div className="list">{items.map(row)}</div>
              </section>
            );
          })}
          {!shown.length && <p className="empty">Không có lô nào trong khoảng này.</p>}
        </>
      )}
    </>
  );
}

function Editor({ b, pct, member, shelves, done }: { b: LotRow; pct: number | null; member: Member; shelves: Shelf[]; done: () => void }) {
  const noHsd = b.expiry_note === 'action_date';
  const [qty, setQty] = useState(String(b.qty));
  const [shelf, setShelf] = useState(b.shelf_id ?? '');
  const [date, setDate] = useState<DateVal>({ exp: noHsd ? null : b.expiry_date, mfg: b.mfg_date ?? null, empty: noHsd });
  const [checked, setChecked] = useState(false);
  const [noRet, setNoRet] = useState(!!b.no_return);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const n = parseInt(qty) || 0;
  const exp = noHsd && date.empty ? b.expiry_date : date.exp;          // lô chưa có HSD: để trống thì giữ ngày nhắc
  const clearNote = noHsd ? !date.empty : b.expiry_note === 'estimated' && (checked || exp !== b.expiry_date);
  const before = { qty: b.qty, shelf_id: b.shelf_id, expiry_date: b.expiry_date, expiry_note: b.expiry_note, no_return: !!b.no_return, status: b.status };

  async function upd(patch: Record<string, unknown>, action: string) {
    setBusy(true);
    try {
      const view = { ...('shelf_id' in patch ? { shelves: shelves.find(s => s.id === patch.shelf_id) ?? null } : {}), ...('no_return' in patch ? { no_return: patch.no_return } : {}), ...('mfg_date' in patch ? { mfg_date: patch.mfg_date } : {}) };
      await updateBatchOffline(member.store_id, b.id, patch, action, before, view, b.updated_at);
      done();
    } catch (e: any) { setMsg('Chưa lưu được: ' + e.message); setBusy(false); }
  }
  // Chỉ gửi số lượng khi có sửa: không ghi đè phần vừa được cộng dồn từ màn Thêm lô. NSX: chỉ xóa khi điều khoản cần NSX.
  const save = () => upd({ ...(n !== b.qty ? { qty: n } : {}), shelf_id: shelf || null, expiry_date: exp, ...(date.mfg !== (b.mfg_date ?? null) && (date.mfg || pct) ? { mfg_date: date.mfg } : {}), ...(clearNote ? { expiry_note: null } : {}), ...(noRet !== !!b.no_return ? { no_return: noRet } : {}) }, 'edit');

  return (
    <div className="li-edit">
      <div className="grid2">
        <div>
          <label className="lbl" htmlFor={'q' + b.id}>Số lượng</label>
          <input id={'q' + b.id} inputMode="numeric" value={qty} onChange={e => setQty(e.target.value.replace(/\D/g, '').slice(0, 5))} />
        </div>
        <div>
          <label className="lbl" htmlFor={'s' + b.id}>Kệ</label>
          <select id={'s' + b.id} value={shelf} onChange={e => setShelf(e.target.value)}>
            <option value="">Chưa chọn kệ</option>{shelves.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
      </div>
      {n === 0 && <p className="note warn">Hết hàng thì bấm Bán hết thay vì để số lượng 0.</p>}
      <label className="lbl">{noHsd ? 'HSD in trên bao bì' : 'Hạn sử dụng'}</label>
      {noHsd && <p className="note">Đang lưu ngày nhắc {fmt(b.expiry_date)} từ ExpiryDay. Nhập HSD thật để app tính đúng ngày báo trả, giảm giá.</p>}
      <DateInput initial={noHsd ? undefined : b.expiry_date} initialMfg={b.mfg_date} needMfg={!!pct} onChange={setDate} />
      {b.expiry_note === 'estimated' && (
        <label className="check"><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} />HSD này đúng với bao bì (bỏ chữ ước tính)</label>
      )}
      <label className="check"><input type="checkbox" checked={noRet} onChange={e => setNoRet(e.target.checked)} />Lô này không đổi trả, chỉ dán giảm giá</label>
      <div className="actions">
        <button className="pri" disabled={busy || n < 1 || !exp} onClick={save}>Lưu</button>
        <button disabled={busy} onClick={() => upd({ status: 'sold_out' }, 'sold_out')}>Bán hết</button>
        {b.status !== 'on_shelf' && <button disabled={busy} onClick={() => upd({ status: 'on_shelf' }, 'undo')}>Hoàn tác {b.status === 'discounted' ? 'giảm giá' : 'báo trả'}</button>}
        {canDelete(member) && <button className="danger" disabled={busy} onClick={async () => await ask({ title: 'Xóa lô này?', body: 'Lô bị ẩn khỏi danh sách. Khôi phục được ở Khác → Lịch sử, khôi phục.', ok: 'Xóa lô', danger: true }) && upd({ deleted_at: new Date().toISOString() }, 'delete')}>Xóa</button>}
      </div>
      {msg && <p className="msg bad">{msg}</p>}
    </div>
  );
}
