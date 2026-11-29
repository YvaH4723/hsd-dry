import { useEffect, useState } from 'react';
import { supabase, type Member } from '../supabase.ts';
import { reloadTerms, settingsOf } from '../lib/db.ts';
import { ask } from '../components/Ask.tsx';
import { isNet } from '../lib/offline.ts';

// Hai mốc tính ngày: dán giảm giá trước HSD N ngày; báo trả sớm hơn điều khoản NCC M ngày cho an toàn.
export default function Settings({ member }: { member: Member }) {
  const [d, setD] = useState('');
  const [b, setB] = useState('');
  const [c, setC] = useState('');
  const [msg, setMsg] = useState<{ text: string; ok?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    supabase.from('stores').select('*').eq('id', member.store_id).single().then(({ data, error }) => {
      if (error) return setMsg({ text: isNet(error) ? 'Đang mất mạng: cần có mạng để xem và sửa cài đặt.' : 'Lỗi: ' + error.message });
      const s = settingsOf(data); setD(String(s.discountDays)); setB(String(s.returnBuffer)); setC(String(data?.order_cover_days ?? 14));
      if (data && !('return_buffer_days' in data)) setMsg({ text: 'Chưa có cột số ngày an toàn: chạy đoạn SQL bổ sung mới nhất trước khi sửa.' });
    });
  }, [member.store_id]);

  async function save() {
    const dd = parseInt(d), bb = parseInt(b);
    if (!(dd >= 0 && bb >= 0)) return setMsg({ text: 'Nhập số ngày hợp lệ.' });
    if (!await ask({ title: 'Lưu mốc ngày mới?', body: `Giảm giá trước HSD ${dd} ngày, an toàn ${bb} ngày. Ngày báo trả, giảm giá của mọi lô sẽ tính lại theo mốc này.`, ok: 'Lưu' })) return;
    setBusy(true);
    const { error } = await supabase.from('stores').update({ discount_days: dd, return_buffer_days: bb }).eq('id', member.store_id);
    setBusy(false);
    if (error) return setMsg({ text: isNet(error) ? 'Đang mất mạng: chưa lưu được.' : 'Lỗi: ' + error.message });
    reloadTerms();
    setMsg({ text: 'Đã lưu. Mọi ngày báo trả, giảm giá đã tính lại theo mốc mới.', ok: true });
  }
  const bn = parseInt(b) || 0;
  async function saveCover() {
    const cc = parseInt(c);
    if (!(cc >= 1 && cc <= 90)) return setMsg({ text: 'Số ngày đủ hàng: từ 1 đến 90.' });
    setBusy(true);
    const { error } = await supabase.from('stores').update({ order_cover_days: cc }).eq('id', member.store_id);
    setBusy(false);
    setMsg(error ? { text: isNet(error) ? 'Đang mất mạng: chưa lưu được.' : 'Lỗi: ' + error.message } : { text: `Đã lưu: gợi ý đặt hàng đủ bán ${cc} ngày.`, ok: true });
  }

  return (
    <>
      <h2 className="title">Cài đặt</h2>
      <div className="panel">
        <label className="lbl" htmlFor="st-d">Hàng không đổi trả, chưa có điều khoản: dán giảm giá trước HSD</label>
        <div className="row"><input id="st-d" style={{ width: 110 }} inputMode="numeric" value={d} onChange={e => setD(e.target.value.replace(/\D/g, '').slice(0, 3))} /><span>ngày</span></div>
        <label className="lbl" htmlFor="st-b">Báo trả NCC sớm hơn điều khoản, cho an toàn</label>
        <div className="row"><input id="st-b" style={{ width: 110 }} inputMode="numeric" value={b} onChange={e => setB(e.target.value.replace(/\D/g, '').slice(0, 3))} /><span>ngày</span></div>
        <p className="note">Ví dụ NCC cho đổi trả trước 60 ngày, an toàn {bn} ngày: app nhắc báo trả trước HSD {60 + bn} ngày.</p>
        <button className="pri block" disabled={busy} onClick={save}>Lưu</button>
      </div>
      <div className="panel">
        <label className="lbl" htmlFor="st-c">Đặt hàng: số lượng gợi ý đủ bán trong</label>
        <div className="row"><input id="st-c" style={{ width: 110 }} inputMode="numeric" value={c} onChange={e => setC(e.target.value.replace(/\D/g, '').slice(0, 2))} /><span>ngày</span></div>
        <p className="note">Gợi ý = số bán mỗi ngày × số ngày này − tồn hiện tại. Ví dụ bán 3 cái/ngày, tồn 10, {parseInt(c) || 14} ngày: gợi ý đặt {Math.max(0, 3 * (parseInt(c) || 14) - 10)} cái.</p>
        <button className="pri block" disabled={busy} onClick={saveCover}>Lưu</button>
      </div>
      {msg && <p className={`msg ${msg.ok ? 'ok' : 'bad'}`}>{msg.text}</p>}
    </>
  );
}
