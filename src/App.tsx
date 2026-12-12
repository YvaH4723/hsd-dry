import { useEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase, canWrite, type Member } from './supabase.ts';
import { useTerms, type Product } from './lib/db.ts';
import Login from './pages/Login.tsx';
import Products from './pages/Products.tsx';
import Import from './pages/Import.tsx';
import Labels from './pages/Labels.tsx';
import Gifts, { GIFT_KEY } from './pages/Gifts.tsx';
import Sales from './pages/Sales.tsx';
import Orders from './pages/Orders.tsx';
import Shelves from './pages/Shelves.tsx';
import AddBatch from './pages/AddBatch.tsx';
import BatchList from './components/BatchList.tsx';
import Today from './pages/Today.tsx';
import Terms from './pages/Terms.tsx';
import Settings from './pages/Settings.tsx';
import Members from './pages/Members.tsx';
import History from './pages/History.tsx';
import SyncPanel, { SyncBadge, syncedText } from './components/SyncPanel.tsx';
import Backup from './components/Backup.tsx';
import PushToggle from './components/PushToggle.tsx';
import Icon, { type IconName } from './components/Icon.tsx';
import { clearLocal, isNet, startSync, useSync } from './lib/offline.ts';
import { syncPush } from './components/PushToggle.tsx';
import { ask } from './components/Ask.tsx';
import { getTheme, getUi, setTheme, setUi, type Theme, type Ui } from './lib/theme.ts';

const MEMBER_KEY = 'hsd.member';
const cachedMember = (uid?: string): Member | null => {
  try { const c = JSON.parse(localStorage.getItem(MEMBER_KEY) ?? 'null'); return c && (!uid || c.uid === uid) ? c.member : null; } catch { return null; }
};

type Tab = 'today' | 'expiry' | 'products' | 'orders' | 'more';
type Sub = 'terms' | 'import' | 'settings' | 'members' | 'history' | 'data' | 'labels' | 'sales' | 'shelves' | 'gifts' | null;
const TITLE: Record<Tab, string> = { today: 'Hôm nay', expiry: 'Hết hạn', products: 'Sản phẩm', orders: 'Đặt hàng', more: 'Khác' };
// Đặt hàng dùng hằng ngày nên ra thanh dưới; Kệ vào Khác (và nút ở Hết hạn).
const NAV: [Tab | 'add', string, IconName][] = [['today', 'Hôm nay', 'today'], ['expiry', 'Hết hạn', 'expiry'], ['add', 'Thêm lô', 'plus'], ['products', 'Sản phẩm', 'box'], ['orders', 'Đặt hàng', 'cart']];

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [member, setMember] = useState<Member | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>('today');
  const [sub, setSub] = useState<Sub>(null);
  const [adding, setAdding] = useState<{ product?: Product } | null>(null);
  const [rev, setRev] = useState(0);                 // tăng khi đóng màn Thêm lô: các danh sách tải lại
  const [slow, setSlow] = useState(false);           // mạng chậm quá 5 giây

  // Quẹt / nút Quay lại của điện thoại: đóng màn Thêm lô, rồi thoát trang con, rồi về Hôm nay; ở Hôm nay thì mới thoát app.
  const st = useRef({ tab, sub, adding });
  st.current = { tab, sub, adding };
  useEffect(() => {
    history.replaceState({ r: 1 }, '');
    history.pushState({ a: 1 }, '');
    const pop = () => {
      const s = st.current;
      if (s.adding) { setAdding(null); setRev(r => r + 1); }
      else if (s.sub) setSub(null);
      else if (s.tab !== 'today') setTab('today');
      else { history.back(); return; }                     // giữ listener: quay lại app (bfcache) vẫn chạy đúng
      history.pushState({ a: 1 }, '');
      scrollTo(0, 0);
    };
    const show = (e: PageTransitionEvent) => { if (e.persisted) history.pushState({ a: 1 }, ''); };
    addEventListener('popstate', pop); addEventListener('pageshow', show);
    return () => { removeEventListener('popstate', pop); removeEventListener('pageshow', show); };
  }, []);

  useEffect(() => { const t = setTimeout(() => setSlow(true), 5000); return () => clearTimeout(t); }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session) { setMember(undefined); return; }
    supabase.from('members').select('*').eq('user_id', session.user.id).order('created_at').limit(1).maybeSingle()
      .then(({ data, error }) => {
        if (error) return setMember(cachedMember(session.user.id));   // mất mạng / máy chủ tạm lỗi: dùng thông tin đã lưu, không đá ra màn "Chưa vào cửa hàng"
        const m = (data as Member) ?? null;
        setMember(m);
        try { if (m) localStorage.setItem(MEMBER_KEY, JSON.stringify({ uid: session.user.id, member: m })); else localStorage.removeItem(MEMBER_KEY); } catch { /* bỏ qua */ }
      });
  }, [session]);

  // Mất mạng, hoặc mạng chậm (quá 5 giây chưa đọc được tài khoản): mở app ngay bằng thông tin đã lưu trên máy.
  // Có mạng mà không còn phiên đăng nhập (bị thu hồi): hiện màn Đăng nhập, không mở app bằng tài khoản cũ với quyền ẩn danh.
  // Hàng đợi và dữ liệu trên máy giữ nguyên, đăng nhập lại là gửi tiếp.
  const offlineMember = (session === null && !navigator.onLine) ? cachedMember() : session && slow && member === undefined ? cachedMember(session.user.id) : null;
  const me = member ?? offlineMember;
  useEffect(() => { if (me) { startSync(me.store_id); syncPush(me.store_id); } }, [me?.store_id]);

  if (!offlineMember && (session === undefined || (session && member === undefined)))
    return <main className="page"><p className="note">{slow ? 'Mạng đang chậm, vẫn đang chờ máy chủ… Kiểm tra wifi / 4G.' : 'Đang tải…'}</p></main>;
  if (!session && !offlineMember) return <Login />;
  if (!me) return (
    <main className="login page">
      <h1>Chưa vào cửa hàng</h1>
      <p>Tài khoản <b>{session?.user.email}</b> chưa thuộc cửa hàng nào.</p>
      <p className="note">Đã gửi yêu cầu vào cửa hàng. Quản trị viên duyệt xong (Khác → Thành viên → Chờ duyệt) thì bấm Thử lại.</p>
      <button className="pri" onClick={() => location.reload()}>Thử lại</button>
      <button onClick={() => logout(0)}>Đăng xuất</button>
    </main>
  );

  const go = (t: Tab, s: Sub = null) => { if (adding) { setAdding(null); setRev(r => r + 1); } setTab(t); setSub(s); scrollTo(0, 0); };
  const add = (product?: Product) => { setAdding({ product }); scrollTo(0, 0); };
  const page = tab === 'expiry' ? <BatchList member={me} rev={rev} onShelves={() => go('more', 'shelves')} />
    : tab === 'products' ? <Products member={me} onAdd={add} rev={rev} />
    : tab === 'orders' ? <Orders member={me} />
    : tab === 'today' ? <Today member={me} rev={rev} onHistory={() => go('more', 'history')} />
    : <More member={me} email={session?.user.email} uid={session?.user.id} sub={sub} setSub={setSub} rev={rev} />;

  return (
    <>
      <header className="top">
        <h1>{adding ? 'Thêm lô' : TITLE[tab]}</h1>
        <SyncBadge onClick={() => go('more', 'data')} />
        {adding
          ? <button className="icon" aria-label="Đóng màn thêm lô" onClick={() => go(tab, sub)}><Icon name="x" size={22} /></button>
          : <button className="icon" aria-label="Khác: điều khoản, cài đặt, sao lưu, đăng xuất" aria-current={tab === 'more' ? 'page' : undefined} onClick={() => go('more')}><Icon name="menu" size={22} /></button>}
      </header>
      <main>
        {/* Trang đang xem vẫn giữ nguyên (ẩn) khi mở Thêm lô, đóng lại là về đúng chỗ cũ. */}
        <div className="page" hidden={!!adding}>{page}</div>
        {adding && <div className="page"><AddBatch member={me} initial={adding.product} /></div>}
      </main>
      <nav className="tabs" aria-label="Chuyển màn">
        {NAV.filter(([k]) => k !== 'add' || canWrite(me)).map(([k, label, icon]) => k === 'add' ? (
          <button key={k} className="add" aria-label="Thêm lô" aria-current={adding ? 'page' : undefined} onClick={() => !adding && add()}>
            <span className="disc"><Icon name="plus" size={26} /></span>
          </button>
        ) : (
          <button key={k} aria-current={!adding && tab === k ? 'page' : undefined} onClick={() => go(k)}>
            <Icon name={icon} size={23} />{label}
          </button>
        ))}
      </nav>
    </>
  );
}

// Đăng xuất chỉ trên máy này (máy khác cùng tài khoản vẫn giữ đăng nhập).
async function logout(pending: number) {
  if (!await ask(pending ? { title: `Còn ${pending} thay đổi chưa gửi`, body: 'Đăng xuất bây giờ thì các thay đổi này và các hộp quà trên máy bị bỏ. Nên đợi có mạng cho gửi xong rồi mới đăng xuất.', ok: 'Vẫn đăng xuất', danger: true }
    : { title: 'Đăng xuất khỏi máy này?', body: 'Dữ liệu lưu trên máy (kể cả các hộp quà) sẽ được xóa. Đăng nhập lại để dùng tiếp.', ok: 'Đăng xuất' })) return;
  try { localStorage.removeItem(MEMBER_KEY); localStorage.removeItem('hsd.zones'); localStorage.removeItem('hsd.names'); localStorage.removeItem('hsd.lastShelf'); localStorage.removeItem(GIFT_KEY); } catch { /* */ }
  try {                                                                 // gỡ thông báo của tài khoản này trên máy, người sau tự bật lại
    const sub = await (await navigator.serviceWorker?.getRegistration())?.pushManager.getSubscription();
    if (sub) { await supabase.from('push_subs').delete().eq('endpoint', sub.endpoint); await sub.unsubscribe(); }
  } catch { /* */ }
  await clearLocal().catch(() => {});
  await supabase.auth.signOut({ scope: 'local' });
  location.reload();
}

const ROLE: Record<Member['role'], string> = { admin: 'Quản trị', staff: 'Nhân viên', viewer: 'Chỉ xem' };

function More({ member, email, uid, sub, setSub, rev }: { member: Member; email?: string; uid?: string; sub: Sub; setSub: (s: Sub) => void; rev?: number }) {
  const s = useSync();
  const terms = useTerms(member.store_id);
  const admin = member.role === 'admin';
  const [waiting, setWaiting] = useState(0);
  useEffect(() => { if (admin && !sub && navigator.onLine) supabase.rpc('pending_users', { p_store: member.store_id }).then(({ data }) => setWaiting(data?.length ?? 0)); }, [sub]);
  if (sub) return (
    <>
      <button className="back" onClick={() => setSub(null)}><Icon name="back" size={20} />Khác</button>
      {sub === 'gifts' ? <Gifts member={member} /> : sub === 'shelves' ? <Shelves member={member} rev={rev} /> : sub === 'labels' ? <Labels member={member} /> : sub === 'sales' ? <Sales member={member} /> : sub === 'terms' ? <Terms member={member} /> : sub === 'import' ? <Import member={member} /> : sub === 'settings' ? <Settings member={member} /> : sub === 'members' ? <Members member={member} myId={uid} /> : sub === 'history' ? <History member={member} />
        : <><h2 className="title">Dữ liệu và sao lưu</h2><SyncPanel store={member.store_id} /><Backup store={member.store_id} /></>}
    </>
  );
  const items: [Exclude<Sub, null>, IconName, string, string][] = [
    ['gifts', 'gift', 'Hộp quà', 'Quét các món khách chọn vào một hộp, cho khách xem giá từng món và tổng tiền'],
    ['shelves', 'shelf', 'Kệ', 'Xem lô theo từng kệ, thêm / sửa kệ, khu'],
    ['sales', 'trend', 'Hàng bán chạy', 'Bán chạy, sắp hết cần đặt, bán chậm (từ file tồn kho)'],
    ['labels', 'printer', 'In biển tên', 'Quét sản phẩm cần in biển, xuất Excel cho phần mềm in'],
    ['history', 'checkCircle', 'Lịch sử, khôi phục', 'Lô đã xử lý, đã xóa: xem ai làm, khôi phục khi bấm nhầm'],
    ['terms', 'clipboard', 'Điều khoản đổi trả', 'Tra và sửa điều khoản của từng NCC, nhãn hàng'],
    ...(admin ? [
      ['members', 'user', 'Thành viên', waiting ? `${waiting} người chờ duyệt` : 'Duyệt đồng nghiệp, chọn quyền, khu'],
      ['import', 'upload', 'Nhập file', 'Danh mục Cadencia, Contact List'],
      ['settings', 'sliders', 'Cài đặt', terms ? `Giảm giá trước HSD ${terms.discountDays} ngày · báo trả sớm thêm ${terms.returnBuffer} ngày` : 'Mốc giảm giá, số ngày an toàn'],
    ] as [Exclude<Sub, null>, IconName, string, string][] : []),
    ['data', 'database', 'Dữ liệu và sao lưu', syncedText(s.syncedAt) ? `Dữ liệu trên máy lúc ${syncedText(s.syncedAt)}` : 'Chưa tải dữ liệu về máy'],
  ];
  return (
    <>
      <div className="list">
        {items.map(([k, icon, title, note]) => (
          <div className="li" key={k}>
            <button className="li-main" onClick={() => { setSub(k); scrollTo(0, 0); }}>
              <Icon name={icon} size={22} />
              <div className="grow"><div>{title}</div><div className="note">{note}</div></div>
              <Icon name="chev" size={18} />
            </button>
          </div>
        ))}
      </div>
      <PushToggle store={member.store_id} />
      <ThemePick />
      <div className="sec"><h2>Tài khoản</h2></div>
      <div className="panel">
        <div className="row">
          <Icon name="user" size={22} />
          <div className="grow"><div>{member.name}</div><div className="note">{[email, ROLE[member.role]].filter(Boolean).join(' · ')}</div></div>
        </div>
        <ChangePw />
        <button className="danger block" onClick={() => logout(s.pending)}><Icon name="logout" size={18} />Đăng xuất</button>
      </div>
    </>
  );
}

// Tự đổi mật khẩu (sau khi quản trị viên đặt mật khẩu tạm).
function ChangePw() {
  const [a, setA] = useState(''), [b, setB] = useState('');
  const [msg, setMsg] = useState<{ text: string; ok?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setMsg(null);
    const { error } = await supabase.auth.updateUser({ password: a });
    setBusy(false);
    if (error) return setMsg({ text: /same|different/i.test(error.message) ? 'Mật khẩu mới trùng mật khẩu cũ.' : 'Chưa đổi được: ' + error.message });
    setA(''); setB(''); setMsg({ text: 'Đã đổi mật khẩu. Lần sau đăng nhập dùng mật khẩu mới.', ok: true });
  }
  return (
    <details className="more">
      <summary>Đổi mật khẩu</summary>
      <div className="stack">
        <input type="password" autoComplete="new-password" aria-label="Mật khẩu mới" placeholder="Mật khẩu mới, ít nhất 6 ký tự" value={a} onChange={e => setA(e.target.value)} />
        <input type="password" autoComplete="new-password" aria-label="Nhập lại mật khẩu mới" placeholder="Nhập lại mật khẩu mới" value={b} onChange={e => setB(e.target.value)} />
        {b && a !== b && <p className="note warn">Hai ô chưa giống nhau.</p>}
        {msg && <p className={`msg ${msg.ok ? 'ok' : 'bad'}`}>{msg.text}</p>}
        <button className="pri block" disabled={busy || a.length < 6 || a !== b} onClick={save}>{busy ? 'Đang đổi…' : 'Đổi mật khẩu'}</button>
      </div>
    </details>
  );
}

// Giao diện sáng / tối, lưu riêng trên máy này.
function ThemePick() {
  const [t, setT] = useState<Theme>(getTheme);
  const [u, setU] = useState<Ui>(getUi);
  return (
    <div className="panel">
      <div className="row"><Icon name="sun" size={22} /><div className="grow">Giao diện</div></div>
      <div className="seg" role="group" aria-label="Sáng hoặc tối">
        {([['auto', 'Theo máy'], ['light', 'Sáng'], ['dark', 'Tối']] as [Theme, string][]).map(([k, label]) =>
          <button key={k} aria-pressed={t === k} onClick={() => { setTheme(k); setT(k); }}>{label}</button>)}
      </div>
      <div className="seg" role="group" aria-label="Kiểu giao diện">
        {([['classic', 'Cổ điển'], ['ios', 'Mới (kiểu iPhone)']] as [Ui, string][]).map(([k, label]) =>
          <button key={k} aria-pressed={u === k} onClick={() => { setUi(k); setU(k); }}>{label}</button>)}
      </div>
      <p className="note">Kiểu giao diện chỉ đổi trên máy này, các chức năng giữ nguyên.</p>
    </div>
  );
}
