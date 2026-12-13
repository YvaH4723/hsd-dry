// Gợi ý hộp quà: nhập số tiền và kiểu hộp, app ghép sẵn vài hộp từ hàng còn tồn. Ưng thì thành hộp quà thường để sửa, quét thêm, gửi khách.
import { useEffect, useMemo, useRef, useState } from 'react';
import { canWrite, type Member } from '../supabase.ts';
import { money } from '../lib/db.ts';
import { giftData, setGiftHidden, type GiftHidden } from '../lib/offline.ts';
import { fmt, iso } from '../lib/dates.ts';
import { stockText } from '../lib/forecast.ts';
import { newBox, type GiftBox } from '../lib/gift.ts';
import { ideaPool, ideaSum, KIND, suggestMany, swapItem, type Drink, type IdeaItem, type Style } from '../lib/giftIdea.ts';
import Icon from '../components/Icon.tsx';
import NumIn from '../components/NumIn.tsx';
import { ask } from '../components/Ask.tsx';

const TOTALS = [500_000, 1_000_000, 1_500_000, 2_000_000, 3_000_000, 5_000_000];
const STYLES: [Style, string][] = [['none', 'Không rượu'], ['some', 'Có rượu, bánh ngon'], ['main', 'Rượu ngon là chính']];
const DRINKS: [Drink, string][] = [['wine', 'Vang'], ['champagne', 'Sâm panh'], ['spirits', 'Rượu mạnh']];
const COUNTS: [string, number[]][] = [['5', [5, 5, 5]], ['6–7', [7, 6, 7]], ['8', [8, 8, 8]], ['9', [9, 9, 9]]];
const LEEWAY = .05;                                    // được lệch 5% cả hai phía so với số tiền khách đưa

type Idea = { id: string; items: IdeaItem[]; seen: Set<string> };   // seen: món đã bị đổi ra, không đưa lại ngay
export default function GiftIdeas({ member, use, back }: { member: Member; use: (b: GiftBox) => void; back: () => void }) {
  const store = member.store_id;
  const [data, setData] = useState<Awaited<ReturnType<typeof giftData>> | null>(null);
  const [err, setErr] = useState('');
  const [total, setTotal] = useState(2_000_000);
  const [wrap, setWrap] = useState(0);
  const [work, setWork] = useState(0);
  const [style, setStyle] = useState<Style>('some');
  const [drink, setDrink] = useState<Drink>('wine');
  const [count, setCount] = useState(1);
  const [ideas, setIdeas] = useState<Idea[]>([]);
  const [msg, setMsg] = useState('');
  const [tip, setTip] = useState('');                    // lỗi khi đổi / ẩn món: hiện nổi ở chân màn, vì người dùng có thể đang xem hộp thứ ba
  const out = useRef<HTMLDivElement>(null);
  useEffect(() => { if (tip) { const t = setTimeout(() => setTip(''), 5000); return () => clearTimeout(t); } }, [tip]);
  useEffect(() => { giftData(store).then(setData, e => setErr((e as Error).message)); }, [store]);
  useEffect(() => { setIdeas([]); setMsg(''); }, [total, wrap, work, style, drink, count]);   // đổi yêu cầu: bỏ kết quả cũ

  const pool = useMemo(() => data ? ideaPool(data.products, data.prices, data.lots ?? [], new Set(data.hidden.map(h => h.ax_code.toUpperCase())), iso(new Date())) : [], [data]);
  const fee = wrap + work, opt = { goods: total - fee, tol: total * LEEWAY, style, drink };

  function run() {
    const r = suggestMany(pool, opt, COUNTS[count][1]);
    setIdeas(r.boxes.map(items => ({ id: crypto.randomUUID(), items, seen: new Set() })));
    setMsg(r.boxes.length ? '' : style !== 'none' && !pool.some(i => i.kind === drink)
      ? `Không thấy ${KIND[drink].toLowerCase()} nào còn tồn. Nhập file tồn kho mới nhất rồi thử lại, hoặc chọn loại khác.`
      : `Hàng đang còn không ghép được hộp vừa tầm ${money(total)}.${r.nearest ? ` Gần nhất được khoảng ${money(r.nearest + fee)}.` : ''} Thử đổi số món hoặc kiểu hộp.`);
    requestAnimationFrame(() => out.current?.scrollIntoView({ block: 'start' }));
  }
  // Thay món thứ i. Đã xoay hết món vừa tiền thì quay lại từ đầu. Trả null nếu không có món nào thay được.
  function swapped(x: Idea, i: number, from: IdeaItem[]): Idea | null {
    const seen = new Set(x.seen).add(x.items[i].key);
    let to = swapItem(from, x.items, i, opt, seen);
    if (!to) { seen.clear(); to = swapItem(from, x.items, i, opt); }
    return to && { ...x, seen, items: x.items.map((y, n) => n === i ? to : y) };
  }
  function swap(x: Idea, i: number) {
    const y = swapped(x, i, pool);
    setTip(y ? '' : `Không còn món ${KIND[x.items[i].kind].toLowerCase()} nào khác vừa tầm tiền.`);
    if (y) setIdeas(s => s.map(z => z.id === x.id ? y : z));
  }
  async function setHidden(h: GiftHidden, hide: boolean) {
    if (hide && !await ask({ title: 'Đừng gợi ý món này nữa?', body: `${h.name}\nCả quầy sẽ không thấy món này trong phần gợi ý. Bỏ ẩn được ở cuối màn này.`, ok: 'Ẩn món' })) return;
    try { await setGiftHidden(store, h, hide); } catch (e) { return setTip('Chưa lưu được: ' + (e as Error).message); }
    setTip('');
    setData(d => d && { ...d, hidden: hide ? [...d.hidden.filter(x => x.ax_code !== h.ax_code), h] : d.hidden.filter(x => x.ax_code !== h.ax_code) });
    if (hide) {
      const left = pool.filter(p => p.ax !== h.ax_code);
      setIdeas(s => s.map(x => { const i = x.items.findIndex(y => y.ax === h.ax_code); return i < 0 ? x : swapped(x, i, left) ?? x; }));
    }
  }
  const take = (x: Idea) => use({ ...newBox(crypto.randomUUID(), `Hộp quà ${money(total)}`, iso(new Date())), wrap, work,
    items: x.items.map(i => ({ key: i.key, ax: i.ax, name: i.name, price: i.price, unit: null, qty: 1, at: iso(new Date()), other: i.other, stock_qty: i.stock_qty, stock_at: i.stock_at })) });

  return (
    <>
      <button className="back" onClick={back}><Icon name="back" size={20} />Các hộp quà</button>
      <h2 className="title">Gợi ý hộp quà</h2>
      {err && <p className="msg bad">{err}</p>}
      {data && !data.lots && <p className="msg warn">Chưa đọc được các lô nên app chưa bỏ món gần hết hạn. Xem HSD trước khi gói.</p>}
      <form className="panel" onSubmit={e => { e.preventDefault(); run(); }}>
        <label className="lbl">Khách muốn hộp khoảng (đ)<NumIn label="Số tiền một hộp" value={total} set={setTotal} /></label>
        <div className="idea-chips" role="group" aria-label="Chọn nhanh số tiền">{TOTALS.map(n => <button type="button" key={n} className="num" aria-pressed={total === n} onClick={() => setTotal(n)}>{n.toLocaleString('vi-VN')}</button>)}</div>
        <div className="idea-lbl">Kiểu hộp</div>
        <div className="seg" role="group" aria-label="Kiểu hộp">{STYLES.map(([k, t]) => <button type="button" key={k} aria-pressed={style === k} onClick={() => setStyle(k)}>{t}</button>)}</div>
        {style !== 'none' && <div className="seg" role="group" aria-label="Loại rượu">{DRINKS.map(([k, t]) => <button type="button" key={k} aria-pressed={drink === k} onClick={() => setDrink(k)}>{t}</button>)}</div>}
        <div className="idea-lbl">Số món trong hộp{style !== 'none' && ' (tính cả rượu)'}</div>
        <div className="seg" role="group" aria-label="Số món">{COUNTS.map(([t], i) => <button type="button" key={t} aria-pressed={count === i} onClick={() => setCount(i)}>{t}</button>)}</div>
        <div className="gift-fees">
          <label className="lbl">Vỏ hộp (đ)<NumIn label="Tiền vỏ hộp" value={wrap} set={setWrap} /></label>
          <label className="lbl">Công gói (đ)<NumIn label="Tiền công gói" value={work} set={setWork} /></label>
        </div>
        <p className="note">Số tiền khách đưa đã gồm vỏ hộp và công gói. Tổng có thể lệch tới 5%.</p>
        <button type="submit" className="pri block" disabled={!data || opt.goods <= 0}><Icon name="gift" size={18} />{!data && !err ? 'Đang đọc danh mục…' : ideas.length ? 'Gợi ý hộp khác' : 'Gợi ý'}</button>
      </form>

      <div ref={out} className="page idea-out">
        {msg && <p className="msg warn" role="status">{msg}</p>}
        {ideas.map((x, n) => {
          const sum = ideaSum(x.items) + fee, d = sum - total;
          return (
            <section key={x.id} aria-label={`Hộp gợi ý ${n + 1}`}>
              <div className="sec"><h2>Hộp {n + 1}</h2><span className="cnt num">{x.items.length} món · {money(sum)}</span></div>
              <div className="list">
                {x.items.map((i, k) => {
                  const st = stockText(i);
                  return (
                    <div className="li gift-row" key={i.key}>
                      <div className="row">
                        <div className="grow"><div className="gift-name">{i.name}</div>
                          <div className="note num">{[KIND[i.kind], st?.text, i.exp ? `HSD ${fmt(i.exp)}` : i.kind in { wine: 1, champagne: 1, spirits: 1 } ? '' : 'chưa ghi HSD'].filter(Boolean).join(' · ')}</div></div>
                        <b className="num">{money(i.price)}</b>
                      </div>
                      <div className="row idea-act">
                        <button className="sm" aria-label={`Đổi món ${i.name}`} onClick={() => swap(x, k)}><Icon name="flip" size={16} />Đổi món</button>
                        {canWrite(member) && <button className="sm ghost" aria-label={`Đừng gợi ý ${i.name} nữa`} onClick={() => setHidden({ ax_code: i.ax, name: i.name }, true)}>Ẩn</button>}
                      </div>
                    </div>
                  );
                })}
                <div className="li li-body idea-sum">
                  <div className="gift-total"><div>Tổng{fee > 0 && <div className="note num">gồm {money(fee)} vỏ hộp, công gói</div>}<div className="note num">{d === 0 ? 'Đúng số tiền' : d > 0 ? `Hơn ${money(d)}` : `Còn dư ${money(-d)}`}</div></div><b className="num">{money(sum)}</b></div>
                  <button className="pri block" onClick={() => take(x)}><Icon name="check" size={18} />Dùng hộp này</button>
                </div>
              </div>
            </section>
          );
        })}
        {ideas.length > 0 && <button className="block" onClick={run}><Icon name="flip" size={18} />Gợi ý hộp khác</button>}
      </div>

      {!!data?.hidden.length && <details className="more"><summary>Món đang ẩn ({data.hidden.length})</summary>
        <div className="list">{data.hidden.map(h => (
          <div className="li li-body row" key={h.ax_code}><div className="grow">{h.name}<div className="note num">{h.ax_code}</div></div>
            {canWrite(member) && <button className="sm" onClick={() => setHidden(h, false)}>Gợi ý lại</button>}</div>
        ))}</div></details>}
      {tip && <div className="toast" role="status"><span>{tip}</span></div>}
      <p className="note">Chỉ gợi ý món còn tồn, bỏ món có lô còn dưới 3 tháng hoặc đã dán giảm giá. Món “chưa ghi HSD” thì xem hạn trên bao bì trước khi gói. Chưa có hàng tươi (thịt nguội, phô mai).</p>
    </>
  );
}
