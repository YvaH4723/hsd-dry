// Kiểm tra bộ đọc trên dữ liệu thật (file JSON xuất từ Excel, để NGOÀI repo):
//   node scripts/check-import.ts /đường/dẫn/cadencia.json /đường/dẫn/contact.json
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTerm, resolveVendors } from '../src/lib/terms.ts';
import { barcodesOf, diffCatalog, mapRow, unaccent } from '../src/lib/cadencia.ts';
import { addShelfLife, daysLeft, lastMonths, parseDmy, whoLine } from '../src/lib/dates.ts';
import { actionFor, indexTerms, type Action } from '../src/lib/action.ts';
import { forecast, slowMeta, stockText } from '../src/lib/forecast.ts';
import { checkLine, needsCheck } from '../src/lib/check.ts';
import { MIN_RISE, restockGaps, restockMeta, type RestockRow } from '../src/lib/restock.ts';
import { addItem, giftSum, giftText, newBox, shortOf, sumLines, type GiftItem } from '../src/lib/gift.ts';
import { ideaPool, ideaSum, kindOf, suggestMany, swapItem } from '../src/lib/giftIdea.ts';
import { applyOutbox, type Op } from '../src/lib/offline.ts';

// Quy tắc nghiệp vụ trong kế hoạch
const t = (v: unknown) => { const r = parseTerm(v); return r.review ? 'review' : `${r.action}:${r.days}`; };
assert.equal(t('60 days'), 'return:60');
assert.equal(t(60), 'return:60');
assert.equal(t('Yes - 2 months'), 'return:60');
assert.equal(t('Yes (90 days)'), 'return:90');
assert.equal(t('Yes  - 6 months'), 'return:180');
assert.equal(t('No'), 'discount:null');
assert.equal(t('0'), 'discount:null');
assert.equal(t(null), 'review'); assert.equal(t(''), 'review'); assert.equal(t('No'), 'discount:null');
assert.equal(t('Yes - Food: 36days - NF: 216 days'), 'return:36');
assert.equal(t('No - Food: 30 days'), 'review');
assert.equal(t('Fresh food: 3 days, Dry food: 90 days'), 'review');
for (const v of ['Yes', '3 tháng trở lên', 'Fresh milk: 30d\nPowder milk: 90d', '120 days (Monge 1 năm)', 'Yes - < 6 months'])
  assert.equal(t(v), 'review', v);
assert.deepEqual(barcodesOf('Undefined'), []);
assert.deepEqual(barcodesOf('39978009524'), ['39978009524', '039978009524', '0039978009524']);
assert.deepEqual(barcodesOf('680275043935'), ['680275043935', '0680275043935']);
assert.deepEqual(barcodesOf('8934637514673'), ['8934637514673']);
assert.equal(unaccent('Bột mì Đà Lạt'), 'bot mi da lat');
const hs = resolveVendors([
  { code: 'LS0103', name: 'Hương Thủy (Twinings)', category: 'Sweet', term: '90 days' },
  { code: 'LS0103', name: 'Hương Thủy (Anlene)', category: 'Sweet', term: 'No' },
  { code: 'LS0103', name: 'Hương Thủy (Reckitt)', category: 'DHP', term: '30 days' },
]);
assert.equal(hs.length, 1); assert.equal(hs[0].review, true); assert.equal(hs[0].rows.length, 2);
const ff = resolveVendors([{ code: 'X 1', name: 'A', category: 'DHP', term: 'Yes - 60 days' }, { code: 'X1', name: 'A', category: 'Salty', term: 60 }]);
assert.equal(ff[0].review, false); assert.equal(ff[0].days, 60);
assert.equal(parseDmy('300628'), '2028-06-30');
assert.equal(parseDmy('30/06/2028'), '2028-06-30');
assert.equal(parseDmy('310228'), null);
assert.equal(addShelfLife('2026-01-31', 1, 'month'), '2026-02-28');
assert.equal(addShelfLife('2026-03-31', 12, 'month'), '2027-03-31');
assert.equal(addShelfLife('2026-11-15', 45, 'day'), '2026-12-30');
assert.equal(daysLeft('2026-11-20', new Date(2026, 10, 15, 23, 59)), 5);
{
  const T = (brand: string | null, action: 'return' | 'discount', days: number | null, review = false, product: string | null = null) =>
    ({ vendor_id: 'HT', brand, product_id: product, action, days, raw_text: null, needs_review: review });
  const idx = indexTerms([T(null, 'return', 30), T('Twinings', 'return', 90), T('Anlene', 'discount', null), T(null, 'return', 7, false, 'p9')]);
  const P = (brand: string | null, id = 'p1', extra = {}) => ({ id, brand, vendor_id: 'HT', no_return: false, sanh_dieu: false, vendors: { code: 'LS0103' }, ...extra });
  const lot = { expiry_date: '2027-03-31', expiry_note: null };
  const C0 = { idx, discountDays: 45, returnBuffer: 0 }, C5 = { idx, discountDays: 45, returnBuffer: 5 };
  assert.deepEqual(actionFor(lot, P('Twinings'), C0), { kind: 'return', date: '2026-12-31', raw: null });   // nhãn đè NCC
  assert.equal(actionFor(lot, P('Twinings'), C5).date, '2026-12-26');                                       // + 5 ngày an toàn
  assert.equal(actionFor(lot, P('Kewpie'), C0).date, '2027-03-01');                                         // NCC 30 ngày
  assert.equal(actionFor(lot, P('anlene '), C5).kind, 'discount');                                          // không phân biệt hoa thường
  assert.equal(actionFor(lot, P('anlene '), C5).date, '2027-02-14');                                        // giảm giá: không cộng 5
  assert.equal(actionFor(lot, P('Twinings', 'p9'), C0).date, '2027-03-24');                                 // sản phẩm đè nhãn
  assert.equal(actionFor(lot, P(null, 'p1', { vendors: { code: 'AFF01' } }), C5).date, '2027-02-14');       // Ân Nam: giảm giá 45
  assert.equal(actionFor(lot, P(null, 'p1', { vendor_id: 'X' }), C5).label, 'Chưa có điều khoản');
  assert.equal(actionFor(lot, P(null, 'p1', { vendor_id: null }), C5).label, 'Chưa có NCC');
  assert.equal(actionFor(lot, P('Twinings', 'p1', { no_return: true }), C5).kind, 'discount');               // cờ không đổi trả
  assert.equal(actionFor({ expiry_date: '2027-01-01', expiry_note: 'action_date' }, P('Twinings'), C5).date, '2027-01-01');
  assert.equal(actionFor({ ...lot, no_return: true }, P('Twinings'), C5).kind, 'discount');                  // lô không đổi trả: chỉ giảm giá
  assert.equal(actionFor({ ...lot, no_return: true }, P('Twinings'), C5).date, '2027-02-14');                 // HSD − 45, không cộng 5
  assert.equal(actionFor({ ...lot, no_return: false }, P('Twinings'), C0).kind, 'return');
  { // % hạn dùng: NSX 20/04/2026, HSD 19/04/2029 (1095 ngày), còn 30% = 329 ngày, + 5 an toàn
    const { parseTerm: pt } = await import('../src/lib/terms.ts');
    assert.equal(pt('30% shelf life').pct, 30); assert.equal(pt('Yes - 65% remaining').pct, 65);
    assert.equal(pt('Yes - 60% expiry date').review, true);                                                  // câu lạ: vẫn cần xem
    const cp = { ...C5, idx: indexTerms([{ vendor_id: 'PS', brand: null, product_id: null, action: 'return', days: null, pct: 30, raw_text: '30% shelf life', needs_review: false }]) };
    const pp = P(null, 'k1', { vendor_id: 'PS' });
    assert.equal(actionFor({ expiry_date: '2029-04-19', expiry_note: null, mfg_date: '2026-04-20' }, pp, cp).date, '2028-05-20');
    assert.equal(actionFor({ expiry_date: '2029-04-19', expiry_note: null }, pp, cp).needMfg, true);          // thiếu NSX: nhắc nhập
  }                    // tắt: về điều khoản NCC
}
{ // ghép dữ liệu máy chủ với thay đổi đang chờ gửi
  const rows = [{ id: 'a', expiry_date: '2027-02-01', status: 'on_shelf', shelf_id: 'k1', products: { id: 'p1' } },
                { id: 'b', expiry_date: '2027-01-01', status: 'on_shelf', shelf_id: 'k2', products: { id: 'p2' } }];
  const box: Op[] = [
    { opId: '1', kind: 'insert', table: 'batches', row: {}, view: { id: 'n', expiry_date: '2026-12-01', status: 'on_shelf', shelf_id: 'k1', products: { id: 'p1' } } },
    { opId: '2', kind: 'update', table: 'batches', id: 'b', patch: { status: 'sold_out' } },
    { opId: '3', kind: 'update', table: 'batches', id: 'a', patch: { qty: 9, shelf_id: 'k2' }, view: { shelves: { name: 'K2' } } },
    { opId: '4', kind: 'audit', row: {} },
  ];
  const all = applyOutbox(rows, box, {});
  assert.deepEqual(all.map(r => r.id), ['n', 'a']);                     // thêm mới hiện, bán hết biến mất, sắp theo HSD
  assert.equal(all[1].qty, 9); assert.equal(all[1].shelves.name, 'K2');
  assert.deepEqual(applyOutbox(rows, box, { shelfId: 'k1' }).map(r => r.id), ['n']);
  assert.equal(applyOutbox([...rows, { ...box[0].kind === 'insert' ? (box[0] as any).view : {} }], box, {}).length, 2); // đã lên máy chủ: không trùng
}
// Dòng lỗi (trùng mã vạch) vẫn có AX trong file: không được ẩn sản phẩm đó.
{
  const row = (ax: string, bc: string) => ({ 'AX Code': ax, 'Description': 'SP ' + ax, 'Bar Code': bc, 'Category': '101 - X' });
  const ex = ['F1', 'F2'].map(ax => ({ ax, name: 'SP ' + ax, price: null, vendorCode: '', active: true, category: mapRow(row(ax, '')).category }));
  const p = diffCatalog([row('f1', '8930000000011'), row('F2', '8930000000011')], ex);
  assert.deepEqual(p.hidden.map(h => h.ax), []);
  assert.equal(p.errors.length, 1);
}
// Điều khoản cấp sản phẩm thắng dù dòng đó có điền nhãn, và dù NCC của sản phẩm đã đổi.
{
  const cfg = { idx: indexTerms([
    { vendor_id: 'v', brand: null, product_id: null, action: 'return', days: 30, raw_text: null, needs_review: false },
    { vendor_id: 'old', brand: 'Tw', product_id: 'p1', action: 'return', days: 7, raw_text: null, needs_review: false },
  ]), discountDays: 45, returnBuffer: 5 };
  const a = actionFor({ expiry_date: '2027-03-31', expiry_note: null }, { id: 'p1', brand: 'Tw', vendor_id: 'v', no_return: false, sanh_dieu: false, vendors: { code: 'V' } }, cfg);
  assert.equal(a.date, '2027-03-19');
}
// Cộng dồn khi mất mạng hiện ngay trên màn.
assert.equal(applyOutbox([{ id: 'x', qty: 5, status: 'on_shelf', expiry_date: '2027-01-01' }], [{ opId: 'o', kind: 'incr', table: 'batches', id: 'x', n: 2 } as Op], {})[0].qty, 7);
{ // ai thêm, ai sửa
  const N = { a: 'Lan', b: 'Hùng' }, now = new Date(2026, 10, 18);
  assert.equal(whoLine({ created_by: 'a', created_at: '2026-11-18T01:00:00Z' }, N, now), 'Lan thêm 18/11');
  assert.equal(whoLine({ created_by: 'a', created_at: '2026-11-18T01:00:00Z', updated_by: 'b', updated_at: '2026-11-19T01:00:00Z' }, N, now), 'Lan thêm 18/11 · Hùng sửa 19/11');
  assert.equal(whoLine({ created_by: 'a', created_at: '2025-12-30T01:00:00Z', updated_by: 'a', updated_at: '2026-11-19T01:00:00Z' }, N, now), 'Lan thêm 30/12/2025 · sửa 19/11');
  assert.equal(whoLine({ created_by: 'x', created_at: '2026-11-18T01:00:00Z' }, N, now), 'người cũ thêm 18/11');
  assert.equal(whoLine({ created_by: null }, N, now), '');
}
{ // Đánh giá lần 2: "Non-Food" không bị đọc thành "Food"; năm ngoài 2000–2100 bị từ chối.
  const { parseTerm: pt } = await import('../src/lib/terms.ts');
  const { parseDmy: pd } = await import('../src/lib/dates.ts');
  assert.equal(pt('Yes - Non-Food: 216 days - Food: 36 days').days, 36);
  assert.equal(pt('Yes - Food: 36days - NF: 216 days').days, 36);
  assert.equal(pd('30/06/0228'), null);
  assert.equal(pd('300628'), '2028-06-30');
  console.log('Đánh giá 2: OK');
}
console.log('Quy tắc: OK');

// Stock On Hand: chỉ lấy Dry của đúng kho, cộng các dòng theo lô, làm tròn số lẻ.
{
  const { mine, parseStock } = await import('../src/lib/stock.ts');
  const row = (w: string, ax: string, q: number, l1: string, l2: string, l3 = 'NA', v = 'AFF 01') => ({ 'Warehouse ID': w, 'Product ID': ax, 'Product Name': ax + ' name', 'Physical Inventory Quantity': q, 'Vendor ID': v, 'Category Name Level 1': l1, 'Category Name Level 2': l2, 'Category Name Level 3': l3 });
  const s = parseStock([
    row('RGSHN', 'F1', 13.000000000000002, '1 - FOOD', '101 - DRY FOOD', '10101 - SWEET GROCERY'),
    row('RGSHN', 'F1', 2, '1 - FOOD', '101 - DRY FOOD', '10101 - SWEET GROCERY'),
    row('RGSVLB', 'F1', 99, '1 - FOOD', '101 - DRY FOOD', '10101 - SWEET GROCERY'),
    row('RGSHN', 'F2', 5, '1 - FOOD', '102 - FRESH FOOD'),
    row('RGSHN', 'W1', 5, '2 - BEVERAGE', '201 - ALCOHOL AND SPIRITS'),
    row('RGSHN', 'N1', 5, '14 - STORES CONSUMPTION', '1403- CASHIER NG'),
    row('RGSHN', 'H1', 1, '3 - NON FOOD', '301 - HPC', '30101 - BABY CARE'),
    { 'Warehouse ID': 'Exported data exceeded the allowed volume. Some data may have been omitted.' },
  ], 'RGSHN');
  const f1 = s.items.find(i => i.ax === 'F1')!;
  assert.ok(s.items.filter(i => mine(i)).length === 2 && f1.qty === 15 && f1.group === 'sweet' && f1.category === 'SWEET GROCERY' && f1.vendorCode === 'AFF01', 'stock: Dry + gộp lô');
  assert.ok(s.items.some(i => i.ax === 'H1' && mine(i)), 'stock: lấy Non-Food');
  assert.ok(s.truncated && s.warehouses.join() === 'RGSHN,RGSVLB', 'stock: cảnh báo file bị cắt');
  // Món quầy khác vẫn đọc ra (ghi tồn vào bảng giá chung) nhưng không bao giờ vào danh mục quầy Dry, kể cả khi app đã biết món đó.
  assert.deepEqual(s.items.filter(i => !mine(i, { active: true, dept_group: null })).map(i => [i.ax, i.qty]), [['F2', 5], ['W1', 5], ['N1', 5]]);
  const oh = parseStock([
    { 'Item number': 'F9', 'Product name': 'Dry snack', Warehouse: 'RGSTBP', 'Physical inventory': 4, 'Brand Description': 'X' },
    { 'Item number': 'F8', 'Product name': 'Fresh milk', Warehouse: 'RGSTBP', 'Physical inventory': 2 },
    { 'Item number': 'H7', 'Product name': 'Shampoo', Warehouse: 'RGSTBP', 'Physical inventory': 1 },
  ], 'RGSTBP');
  const [f9, f8, h7] = oh.items;
  assert.ok(!oh.hasCat && f9.dry === null && f9.brand === 'X', 'on-hand: không có nhóm hàng');
  assert.ok(mine(f9, { active: false, dept_group: 'sweet' }) && !mine(f8, { active: false, dept_group: null }) && mine(f8, { active: true, dept_group: null }), 'on-hand: theo danh mục app');
  assert.ok(!mine(f8) && mine(h7), 'on-hand: SP mới chỉ nhận hàng không thực phẩm');
  console.log('stock ok');
}

// Chỉ nhắc: không đổi trả, không giảm giá, nhắc khi HSD còn N ngày (không cộng ngày an toàn).
{
  const { actionFor, indexTerms } = await import('../src/lib/action.ts');
  const cfg = { idx: indexTerms([{ vendor_id: 'VD', brand: null, product_id: null, action: 'watch', days: 10, raw_text: null, needs_review: false }]), discountDays: 45, returnBuffer: 5 };
  const p = { id: 'x', brand: null, vendor_id: 'VD', no_return: false, sanh_dieu: false, vendors: { code: 'LS3029' } };
  const a = actionFor({ expiry_date: '2027-01-14', expiry_note: null }, p, cfg);
  assert.ok(a.kind === 'watch' && a.date === '2027-01-04', 'watch: nhắc trước HSD 10 ngày');
  assert.equal(actionFor({ expiry_date: '2027-01-14', expiry_note: null, no_return: true }, p, cfg).kind, 'discount');
  const milk = { ...p, id: 'm', vendor_id: 'OTHER', category: 'POWDER MILK' };
  const b = actionFor({ expiry_date: '2026-12-30', expiry_note: null }, milk, cfg);
  assert.ok(b.kind === 'watch' && b.date === '2026-12-20', 'sữa bột mọi NCC: chỉ nhắc 10 ngày');
  console.log('watch ok');
}
// Bộ đọc EAN dự phòng: mã thật in sát mép nhãn (không có vạch kết thúc, vạch mảnh), đọc từ ảnh chụp camera.
{
  const { decodeRuns } = await import('../src/lib/ean.ts');
  const r = [9, 11, 10, 31, 8, 13, 17, 14, 7, 43, 9, 12, 6, 16, 34, 15, 7, 25, 25, 24, 7, 15, 25, 25, 17, 23, 9, 11, 9, 12, 7, 14, 16, 15, 16, 25, 25, 25, 8, 13, 16, 24, 17, 16, 24, 15, 8, 24, 26, 24, 9, 11, 9, 23, 9, 31, 11, 102];
  assert.equal(decodeRuns(r), '8936091201908');
  assert.equal(decodeRuns([...r].reverse()), null);                       // đọc ngược: không ra mã sai
  assert.equal(decodeRuns(r.map((w, i) => i === 20 ? w + 30 : w)), null); // hỏng một vạch: sai số kiểm tra, bỏ
  // Vạch in mảnh / loang (0.5 – 1.3 module): bù theo vạch mở đầu, không đọc ra mã khác.
  const L = [[3, 2, 1, 1], [2, 2, 2, 1], [2, 1, 2, 2], [1, 4, 1, 1], [1, 1, 3, 2], [1, 2, 3, 1], [1, 1, 1, 4], [1, 3, 1, 2], [1, 2, 1, 3], [3, 1, 1, 2]];
  const PAR = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
  const enc = (code: string, bar: number) => {
    const d = [...code].map(Number), w = [1, 1, 1];
    d.slice(1, 7).forEach((x, i) => w.push(...(PAR[d[0]][i] === 'L' ? L[x] : [...L[x]].reverse())));
    w.push(1, 1, 1, 1, 1); d.slice(7).forEach(x => w.push(...L[x])); w.push(1, 1, 1);
    return w.map((x, k) => Math.round((x + (k % 2 ? 1 - bar : bar - 1)) * 10));
  };
  for (const code of ['8734600100007', '8936091201908', '0012044046272']) for (const bar of [0.5, 0.57, 0.8, 1, 1.3]) assert.equal(decodeRuns(enc(code, bar)), code, `ean ${code} vạch ${bar}`);
  // In loang mực (Tai Tai 190g: khe 1 module gần như bị lấp): một dòng điểm ảnh thật, đếm độ rộng không đọc được, chia 95 ô thì ra.
  const { gridRow, rowRuns } = await import('../src/lib/ean.ts');
  const smear = [210,210,210,210,211,212,212,211,210,210,209,210,211,211,210,210,211,211,210,211,211,210,211,211,211,210,209,209,209,208,208,208,209,209,210,208,193,156,103,67,68,95,133,143,129,116,86,70,92,145,190,213,215,208,205,206,208,207,175,124,71,52,70,121,165,157,122,83,58,59,61,68,86,99,124,140,128,98,70,62,90,142,193,218,222,220,219,215,212,213,213,211,203,181,135,90,63,64,85,115,134,144,130,93,54,51,56,59,80,121,171,212,226,225,218,215,218,218,191,138,78,72,87,102,125,141,142,124,73,53,60,68,64,80,122,182,220,231,229,224,178,112,56,44,53,67,74,81,117,181,226,229,215,189,156,130,90,60,56,62,61,62,67,69,72,90,127,157,170,140,83,53,76,130,180,212,226,227,225,222,214,201,187,159,107,62,63,101,160,193,174,112,68,53,58,62,73,96,124,134,140,131,96,69,77,115,144,142,129,107,71,58,90,147,179,157,107,64,69,100,153,206,228,228,205,165,119,76,57,61,60,62,65,66,69,66,80,124,180,197,161,96,72,71,102,166,219,235,226,207,162,117,82,58,57,59,60,66,71,68,66,82,129,169,177,155,102,63,57,62,58,65,98,143,194,230,232,213,179,138,105,72,58,56,57,65,81,116,159,182,160,103,52,49,60,67,68,69,69,69,74,111,167,216,224,216,185,150,126,99,73,70,108,163,188,165,110,64,47,54,61,61,63,66,69,77,108,163,215,232,222,199,165,140,101,58,65,108,141,147,150,117,74,55,56,54,61,95,144,172,166,133,82,56,57,69,67,68,95,157,207,227,219,198,173,147,105,61,65,119,179,189,166,125,88,70,101,153,201,211,218,221,218,214,212,213,214,214,213,214,216,217,217,217,218,218,218,216,215,215,215,214,213,213,213,213,215,214,214,216];
  assert.equal(decodeRuns(rowRuns(smear)), null);
  assert.equal(gridRow(smear), '8935149551002');
  assert.equal(gridRow([...smear].reverse()), null);   // chiều ngược: không đoán
  // Mã in ngược màu (vạch trắng trên nền đỏ, hộp bánh 8906033744350): ảnh đảo màu vẫn ra đúng mã như ảnh thường.
  const { scanBoth, sharpen, toGray } = await import('../src/lib/ean.ts');
  const pic = (code: string, bar: number[], bg: number[]) => {
    const w = [12, ...enc(code, 1).map(x => x / 10), 12].flatMap((n, i) => Array<number[]>(n * 3).fill(i % 2 ? bar : bg)), h = 40;
    const g = toGray({ width: w.length, height: h, data: Uint8ClampedArray.from(Array(h).fill(w.flatMap(c => [...c, 255])).flat()) } as unknown as ImageData);
    const c = scanBoth(g, w.length, h);
    assert.equal(scanBoth(sharpen(g, w.length, h), w.length, h), c, 'làm nét xong vẫn ra cùng mã');
    return c;
  };
  const RED = [184, 0, 30], WHITE = [245, 240, 238], BLACK = [17, 17, 17];
  assert.equal(pic('8906033744350', BLACK, WHITE), '8906033744350');
  assert.equal(pic('8906033744350', WHITE, RED), '8906033744350', 'vạch trắng nền đỏ');
  assert.equal(pic('8936091201908', WHITE, BLACK), '8936091201908', 'vạch trắng nền đen');
  console.log('ean ok');
}
// Dự báo bán kịp hạn + đối soát tồn D365 (migration 040). today cố định để không phụ thuộc ngày chạy.
{
  const T = new Date(2026, 11, 5);                         // 05/12/2026
  const lot = (id: string, qty: number, expiry: string, a: Action, status = 'on_shelf', expiryNote: string | null = null) =>
    ({ l: { id, qty, expiry_date: expiry, status, expiry_note: expiryNote, products: { id: 'P' } }, a });
  const watch = (date: string): Action => ({ kind: 'watch', date });
  const stat = (sold: number | null, span: number | null, stock: number | null = null, stockAt: string | null = null) =>
    new Map([['P', { stock, stockAt, sold, span }]]);

  // a) 1 lô 10 cái, 1/ngày, mốc còn 20 ngày: bán kịp.
  assert.equal(forecast([lot('a', 10, '2026-12-25', watch('2026-12-25'))], stat(14, 14), T).slow.length, 0);
  // b) 30 cái: dư 10.
  {
    const r = forecast([lot('b', 30, '2026-12-25', watch('2026-12-25'))], stat(14, 14), T);
    assert.equal(r.slow.length, 1); assert.equal(r.slow[0].left, 10); assert.equal(r.slow[0].rate, 1);
  }
  // c) FEFO: A 10 cái còn 10 ngày, B 10 cái còn 15 ngày, 1/ngày → A bán hết, B dư 5.
  {
    const r = forecast([lot('A', 10, '2026-12-15', watch('2026-12-15')), lot('B', 10, '2026-12-20', watch('2026-12-20'))], stat(14, 14), T);
    assert.deepEqual(r.slow.map(s => [s.l.id, s.left]), [['B', 5]]);
  }
  // d) span 2 ngày: chưa đủ số liệu, không xét sản phẩm.
  assert.equal(forecast([lot('d', 30, '2026-12-25', watch('2026-12-25'))], stat(2, 2), T).slow.length, 0);
  // e) đối soát: lô ghi 13, tồn D365 6 → A (5) có thể đã bán hết, B còn ước tính 6.
  {
    const r = forecast([lot('A', 5, '2026-12-10', watch('2026-12-10')), lot('B', 8, '2026-12-20', watch('2026-12-20'))],
      stat(null, null, 6, '2026-12-05T00:00:00'), T);
    assert.deepEqual(r.recon.map(x => [x.l.id, x.maybeSold, x.est ?? null]), [['A', true, null], ['B', false, 6]]);
    assert.equal(r.recon[0].lotSum, 13); assert.equal(r.recon[0].stock, 6);
  }
  // f) file tồn cách 5 ngày: không đối soát.
  {
    const r = forecast([lot('A', 5, '2026-12-10', watch('2026-12-10')), lot('B', 8, '2026-12-20', watch('2026-12-20'))],
      stat(null, null, 6, '2026-11-30T00:00:00'), T);
    assert.equal(r.recon.length, 0);
  }
  // g) reminder bỏ qua; mốc đã qua bỏ qua; còn 61 ngày không báo; lô đã giảm giá dùng HSD làm mốc.
  assert.equal(forecast([lot('r', 30, '2026-12-10', { kind: 'reminder', date: '2026-12-10' }, 'on_shelf', 'action_date')], stat(14, 14), T).slow.length, 0);
  assert.equal(forecast([lot('p', 30, '2026-12-01', watch('2026-12-01'))], stat(14, 14), T).slow.length, 0);
  assert.equal(forecast([lot('h', 100, '2027-02-04', watch('2027-02-04'))], stat(14, 14), T).slow.length, 0);
  {
    const r = forecast([lot('s', 40, '2027-01-04', { kind: 'return', date: '2026-12-20' }, 'discounted')], stat(14, 14), T);
    assert.equal(r.slow.length, 1); assert.equal(r.slow[0].target, '2027-01-04');
    assert.equal(r.slow[0].targetKind, 'hsd'); assert.equal(r.slow[0].left, 10);
  }
  // 1) đánh giá sau review: lô trước rời kệ theo ngày giảm giá (đã qua) nhưng cộng dồn tới HSD.
  {
    const r = forecast([lot('A', 10, '2027-01-18', { kind: 'discount', date: '2026-12-04' }), lot('B', 10, '2027-02-03', { kind: 'discount', date: '2026-12-20' })], stat(14, 14), T);
    assert.deepEqual(r.slow.map(s => [s.l.id, s.left]), [['B', 5]]);
  }
  // 2) lô đã giảm giá dùng HSD làm mốc: D còn 70 ngày không báo nhưng cộng dồn 30 cho N.
  {
    const r = forecast([lot('D', 30, '2027-02-13', { kind: 'return', date: '2026-12-01' }, 'discounted'), lot('N', 30, '2027-03-05', { kind: 'discount', date: '2027-01-19' })], stat(14, 14), T);
    assert.deepEqual(r.slow.map(s => [s.l.id, s.left]), [['N', 15]]);
  }
  // 3) lô trước chỉ bán được 10 cái trong 10 ngày: dư 20; lô sau không dư.
  {
    const r = forecast([lot('A', 30, '2026-12-15', watch('2026-12-15')), lot('B', 10, '2026-12-30', watch('2026-12-30'))], stat(14, 14), T);
    assert.deepEqual(r.slow.map(s => [s.l.id, s.left]), [['A', 20]]);
  }
  // 4) báo trả: cộng dồn tới ngày báo trả, không phải tới HSD.
  {
    const r = forecast([lot('A', 30, '2027-01-30', { kind: 'return', date: '2026-12-15' }), lot('B', 25, '2027-02-05', { kind: 'return', date: '2026-12-30' })], stat(14, 14), T);
    assert.deepEqual(r.slow.map(s => [s.l.id, s.left]), [['A', 20], ['B', 10]]);
  }
  // 5) lô chưa có HSD thật (action_date) không báo và không cộng dồn.
  assert.equal(forecast([lot('R', 30, '2026-12-10', { kind: 'reminder', date: '2026-12-10' }, 'discounted', 'action_date'), lot('B', 10, '2026-12-15', watch('2026-12-15'))], stat(14, 14), T).slow.length, 0);
  // 6) lô đã quá HSD không cộng dồn.
  assert.equal(forecast([lot('X', 30, '2026-12-01', watch('2026-12-01')), lot('B', 10, '2026-12-15', watch('2026-12-15'))], stat(14, 14), T).slow.length, 0);
  // 7) đối soát rồi dự báo cùng sản phẩm.
  {
    const r1 = forecast([lot('A', 5, '2026-12-10', watch('2026-12-10')), lot('B', 20, '2026-12-15', watch('2026-12-15'))],
      stat(14, 14, 12, '2026-12-05T00:00:00'), T);
    assert.deepEqual(r1.recon.map(x => [x.l.id, x.maybeSold, x.est ?? null]), [['A', true, null], ['B', false, 12]]);
    assert.equal(r1.slow.length, 0);
    const r2 = forecast([lot('A', 5, '2026-12-10', watch('2026-12-10')), lot('B', 20, '2026-12-15', watch('2026-12-15')), lot('C', 5, '2026-12-20', watch('2026-12-20'))],
      stat(14, 14, 17, '2026-12-05T00:00:00'), T);
    assert.deepEqual(r2.recon.map(x => [x.l.id, x.maybeSold, x.est ?? null]), [['A', true, null], ['B', false, 12]]);
    assert.equal(r2.slow.length, 0);                         // before = 10, C không bị báo
    const r3 = forecast([lot('A', 5, '2026-12-10', watch('2026-12-10')), lot('B', 20, '2026-12-15', watch('2026-12-15')), lot('C', 8, '2026-12-20', watch('2026-12-20'))],
      stat(14, 14, 20, '2026-12-05T00:00:00'), T);
    assert.deepEqual(r3.slow.map(s => [s.l.id, s.left]), [['C', 3]]);
  }
  // 8) lô đã hiện ở nhóm khác (shown): không báo nhưng vẫn cộng dồn cho lô sau.
  {
    const r = forecast([lot('A', 30, '2026-12-15', watch('2026-12-15')), lot('B', 10, '2026-12-20', watch('2026-12-20'))],
      stat(14, 14), T, new Set(['A']));
    assert.deepEqual(r.slow.map(s => [s.l.id, s.left]), [['B', 5]]);
  }
  // 9) biên: 0 và 60 ngày vẫn báo, 61 ngày không.
  assert.equal(forecast([lot('x0', 100, '2026-12-05', watch('2026-12-05'))], stat(14, 14), T).slow.length, 1);
  assert.equal(forecast([lot('x60', 100, '2027-02-03', watch('2027-02-03'))], stat(14, 14), T).slow.length, 1);
  assert.equal(forecast([lot('x61', 100, '2027-02-04', watch('2027-02-04'))], stat(14, 14), T).slow.length, 0);
  // 10) 0 cái bán: ghi đúng số ngày có số liệu.
  {
    const r = forecast([lot('z', 10, '2027-01-18', watch('2027-01-18'))], stat(0, 3), T);
    assert.equal(r.slow.length, 1);
    assert.ok(slowMeta(r.slow[0]).includes('3 ngày không bán được cái nào'));
  }
  // 11) lô qty 0 không vào nhóm đối soát.
  {
    const r = forecast([lot('A', 0, '2026-12-10', watch('2026-12-10')), lot('B', 8, '2026-12-20', watch('2026-12-20'))],
      stat(null, null, 6, '2026-12-05T00:00:00'), T);
    assert.deepEqual(r.recon.map(x => x.l.id), ['B']);
    assert.equal(r.recon[0].est, 6);
  }
  console.log('forecast ok');
}
// Kiểm kệ: quá 14 ngày chưa kiểm (ngày địa phương) thì cảnh báo
{
  const now = new Date(2026, 5, 20, 10), ago = (d: number) => new Date(2026, 5, 20 - d, 23, 0).toISOString();
  const lot = (o: object) => ({ status: 'on_shelf', ...o });
  assert.equal(needsCheck(lot({ last_checked_at: ago(13) }), now), false);
  assert.equal(needsCheck(lot({ last_checked_at: ago(15) }), now), true);
  assert.equal(needsCheck(lot({ last_checked_at: ago(14) }), now), false);
  assert.equal(needsCheck(lot({}), now), true);
  assert.equal(needsCheck(lot({ created_at: ago(3) }), now), false);
  assert.equal(needsCheck({ status: 'return_notified' }, now), false);
}

assert.deepEqual(lastMonths(3, new Date(2026, 0, 15)), ['2026-01-01', '2025-12-01', '2025-11-01']);
assert.deepEqual(lastMonths(1, new Date(2026, 11, 31)), ['2026-12-01']);

// Đã nhập hàng mà chưa ghi lô (migration 044). today cố định 07/12/2026 để không phụ thuộc ngày chạy.
{
  assert.equal(MIN_RISE, 3);
  const T = new Date(2026, 11, 7);
  const row = (id: string, rises: [string, string, number][] | null, lotsQty: number | null, nameVi: string | null = null): RestockRow =>
    [id, 'AX-' + id, 'SP ' + id, nameVi, rises, lotsQty];
  // a) tăng 10 ngày 06/12, lô mới 0 → báo, gap = 10.
  const ga = restockGaps([row('a', [['2026-12-06', '2026-12-05', 10]], 0, 'Bánh A')], T);
  assert.equal(ga.length, 1);
  assert.equal(ga[0].gap, 10);
  assert.equal(ga[0].name, 'Bánh A');
  assert.equal(restockMeta(ga[0]), 'Tồn D365 tăng 10 (từ 06/12/2026) · đã ghi lô 0 · còn thiếu ~10');
  // b) tăng 10, lô mới qty 10 → không báo.
  assert.equal(restockGaps([row('b', [['2026-12-06', '2026-12-05', 10]], 10)], T).length, 0);
  // c) tăng 10, lô mới qty 4 → báo, gap = 6.
  assert.equal(restockGaps([row('c', [['2026-12-06', '2026-12-05', 10]], 4)], T)[0].gap, 6);
  // d) tăng 2 → không báo (dưới ngưỡng).
  assert.equal(restockGaps([row('d', [['2026-12-06', '2026-12-05', 2]], 0)], T).length, 0);
  // e) tăng 10 ngày 25/11 (quá 7 ngày) → không báo.
  assert.equal(restockGaps([row('e', [['2026-11-25', '2026-11-24', 10]], 0)], T).length, 0);
  // f) 2 lần tăng 5 + 4 trong 7 ngày, lô mới 5 → báo, gap = 4.
  const gf = restockGaps([row('f', [['2026-12-03', '2026-12-02', 5], ['2026-12-06', '2026-12-05', 4]], 5)], T);
  assert.equal(gf.length, 1);
  assert.equal(gf[0].total, 9);
  assert.equal(gf[0].gap, 4);
  assert.equal(gf[0].lastDay, '2026-12-06');
  // g) rises rỗng hoặc lots_qty null → không lỗi, không báo.
  assert.equal(restockGaps([
    row('g1', [], 0),
    row('g2', null, 0),
    row('g3', [['2026-12-06', '2026-12-05', 10]], null),
  ], T).length, 0);
  // Sắp xếp gap giảm dần.
  assert.deepEqual(restockGaps([
    row('s1', [['2026-12-06', '2026-12-05', 4]], 0),
    row('s2', [['2026-12-06', '2026-12-05', 10]], 0),
  ], T).map(x => x.id), ['s2', 's1']);
  console.log('restock ok');
}

// Dòng trạng thái kiểm kệ ở màn Kệ: không thừa " · " khi không rõ người; lô mới ghi ngày thêm.
{
  const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 10).toISOString();
  assert.equal(checkLine({ last_checked_at: at(2026, 12, 5) }, 'An'), 'Kiểm lần cuối 05/12 · An');
  assert.equal(checkLine({ last_checked_at: at(2026, 12, 5) }, null), 'Kiểm lần cuối 05/12');
  assert.equal(checkLine({ last_checked_at: at(2026, 12, 5), created_at: at(2026, 12, 1) }, 'người cũ'), 'Kiểm lần cuối 05/12 · người cũ');
  assert.equal(checkLine({ created_at: at(2026, 12, 1) }, null), 'Chưa kiểm · thêm ngày 01/12');
  assert.equal(checkLine({}, null), 'Chưa kiểm');
  assert.equal(checkLine({ last_checked_at: null, created_at: null }, null), 'Chưa kiểm');
  console.log('check ok');
}

// Tồn kho cạnh từng lô: hết hàng thì tô đỏ, số liệu cũ thì kèm ngày, bản sao cũ trên máy (thiếu cột) thì không hiện.
{
  const T = new Date(2026, 11, 12, 15), at = (d: number) => new Date(2026, 11, d, 10).toISOString();
  assert.deepEqual(stockText({ stock_qty: 5, stock_at: at(12) }, T), { text: 'Tồn 5', out: false });
  assert.deepEqual(stockText({ stock_qty: 0, stock_at: at(11) }, T), { text: 'Tồn 0', out: true });
  assert.deepEqual(stockText({ stock_qty: 5, stock_at: at(5) }, T), { text: 'Tồn 5 (05/12)', out: false });
  assert.deepEqual(stockText({ stock_qty: null, stock_at: null }, T), { text: 'Tồn —', out: false });
  assert.equal(stockText({}, T), null);
  console.log('tồn cạnh lô ok');
}

// Hộp quà: cộng dồn món quét lại, tiền mỗi hộp × số hộp, phí tính mỗi hộp, giảm giá trừ một lần trên cả đơn.
{
  const it = (key: string, price: number | null, o: Partial<GiftItem> = {}): GiftItem => ({ key, ax: key, name: 'Món ' + key, price, unit: null, qty: 1, at: '2026-12-12', ...o });
  let b = newBox('1', 'Chị Lan', '2026-12-12');
  assert.deepEqual([giftSum(b).total, sumLines(b)], [0, []]);
  b = addItem(addItem(addItem(b, it('A', 45000)), it('B', 120000)), it('A', 45000));
  assert.deepEqual(b.items.map(i => [i.key, i.qty]), [['A', 2], ['B', 1]]);                          // quét lại: cộng 1, không thêm dòng
  assert.equal(giftSum(b).total, 210000); assert.deepEqual(sumLines(b), []);                         // một hộp, không phí: chỉ hiện tổng
  const big = { ...b, boxes: 10, wrap: 30000, work: 10000, discount: 100000 };
  assert.deepEqual(giftSum(big), { goods: 210000, perBox: 250000, sub: 2500000, total: 2400000, noPrice: 0, tooMuch: false });
  assert.deepEqual(sumLines(big), [['Tiền hàng', 210000], ['Vỏ hộp', 30000], ['Công gói', 10000], ['Tiền 1 hộp', 250000], ['10 hộp', 2500000], ['Giảm giá', -100000]]);
  assert.deepEqual(sumLines({ ...b, discount: 10000 }), [['Tiền hàng', 210000], ['Giảm giá', -10000]]);
  assert.deepEqual(sumLines({ ...b, wrap: 5000, discount: 10000 }).slice(2), [['Cộng', 215000], ['Giảm giá', -10000]]);
  const over = giftSum({ ...b, discount: 999999 }); assert.deepEqual([over.total, over.tooMuch], [0, true]);   // không bao giờ ra tiền âm
  assert.equal(giftSum(addItem(b, it('C', null))).noPrice, 1);
  assert.equal(addItem(b, it('A', 50000)).items[0].price, 50000);                                    // quét lại lấy giá mới
  const ed = { ...b, items: b.items.map(i => ({ ...i, price: 40000, edited: true })) };
  assert.equal(addItem(ed, it('A', 50000)).items[0].price, 40000);                                   // giá tự nhập không bị ghi đè
  assert.equal(addItem(b, it('A', null)).items[0].price, 45000);                                     // lần này không tra được giá: giữ giá cũ
  assert.equal(giftSum(addItem(newBox('2', '', ''), it('K', 185000, { unit: 'KG', qty: 0.35 }))).total, 64750);
  assert.ok(shortOf(it('A', 1, { qty: 2, stock_qty: 15 }), 10)); assert.ok(!shortOf(it('A', 1, { qty: 2, stock_qty: 20 }), 10)); assert.ok(!shortOf(it('A', 1), 10));
  assert.match(giftText(big, '12/12/2026'), /1\. Món A\n   2 × 45\.000đ = 90\.000đ\n2\. [\s\S]*Giảm giá: -100\.000đ\nTỔNG CỘNG: 2\.400\.000đ/);
  console.log('hộp quà ok');
}

// Gợi ý hộp quà: xếp loại theo nhóm hàng + tên; chỉ món còn tồn, không gần hạn; tổng trong mức lệch; đổi món giữ đúng loại và tầm tiền.
{
  const BIS = 'BISCUITS', CAN = 'CANDIES / GUMS AND CHOCOLATE', NUT = 'SNACK / NUTS / DRIED FRUITS / DRIED MEAT', HOT = 'HOT AND COLD DRINK (Tea/Coffee/Drinking powder)', BRK = 'BREAKFAST';
  const k = (c: string, n: string) => kindOf(c, n);
  assert.deepEqual([k(BIS, 'Loacker Gift Box Bánh xốp 250g'), k(BIS, 'Vị Fish sauce rice paper'), k(CAN, 'Lindt Sô-cô-la đen 100g'), k(CAN, 'Xylitol Chewing Gum'), k(CAN, 'Milka Chocolate Pere Noel')], ['cake', null, 'choco', null, null]);
  assert.deepEqual([k(NUT, 'Hạt điều rang muối'), k(NUT, "Lay's Snack Classic"), k(HOT, 'Twinings Trà Earl Grey'), k(HOT, 'Lavazza Cà phê hạt'), k(HOT, 'G7 3in1 Coffee'), k(BRK, 'Bonne Maman Mứt mơ 370g'), k(BRK, 'Granola Mix Almond & Honey')], ['nut', null, 'tea', 'coffee', null, 'honey', null]);
  assert.deepEqual([k('WINE', 'Mateus Rose (375ml)'), k('WINE', 'Merlot 750ml'), k('WINE', 'Art de Vivre Rouge'), k('SPIRITS', 'Jinro Soju (360ml)'), k('SPIRITS', 'Whisky 40% (70cl)'), k('CHAMPAGNE', 'Mumm (0.75L)'), k('PASTA', 'Barilla')], [null, 'wine', 'wine', null, 'spirits', 'champagne', null]);

  const p = (ax: string, category: string, name: string, price: number | null, stock_qty: number | null = 9) => ({ ax_code: ax, name, name_vi: null, brand: ax, price, category, stock_qty, stock_at: null });
  const lot = (ax: string, expiry_date: string, status = 'on_shelf') => ({ expiry_date, status, products: { ax_code: ax } });
  const few = ideaPool([p('A', BIS, 'Cake A', 100), p('B', BIS, 'Cake B', 100, 0), p('C', BIS, 'Cake C', 100, null), p('D', BIS, 'Cake D', 100), p('E', BIS, 'Cake E', 100), p('F', BIS, 'Cake F', 100), p('W', 'WINE', 'Wine', null, null)],
    [{ ...p('W', 'WINE', 'Wine', 500, 3), unit: null }, { ...p('K', 'WINE', 'Wine K', 500), unit: 'KG' }, { ...p('A', BIS, 'Cake A', 120), unit: null }],
    [lot('A', '2027-03-13'), lot('A', '2027-09-01'), lot('D', '2027-03-12'), lot('E', '2027-12-01', 'discounted')], new Set(['F']), '2026-12-13');
  assert.deepEqual(few.map(i => [i.ax, i.price, i.stock_qty, i.exp, i.other]), [['A', 100, 9, '2027-03-13', 120], ['W', 500, 3, null, null]]);   // B hết, C chưa rõ tồn, D dưới 3 tháng, E giảm giá, F bị ẩn, K hàng cân

  let seed = 7; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const many = ideaPool([BIS, CAN, NUT, HOT, BRK].flatMap((c, n) => Array.from({ length: 40 }, (_, i) => p(`${n}-${i}`, c, ['Cake', 'Chocolate', 'Almond', i % 2 ? 'Tea' : 'Coffee', 'Honey'][n], 20000 + i * 11000)))
    .concat(Array.from({ length: 30 }, (_, i) => p('W' + i, 'WINE', 'Wine', 150000 + i * 60000))), [], [], new Set(), '2026-12-13');
  for (const style of ['none', 'some', 'main'] as const) for (const goods of [500000, 1000000, 2000000]) {
    const o = { goods, tol: goods * .05, style, drink: 'wine' as const }, r = suggestMany(many, o, [7, 6, 7], rand);
    assert.deepEqual(r.boxes.map(b => b.length), [7, 6, 7], style + goods);
    for (const b of r.boxes) {
      assert.ok(Math.abs(ideaSum(b) - goods) <= o.tol); assert.equal(new Set(b.map(i => i.key)).size, b.length);
      assert.equal(b.filter(i => i.kind === 'wine').length, style === 'none' ? 0 : 1);
      const to = swapItem(many, b, 1, o, new Set(), rand)!;
      assert.ok(to.kind === b[1].kind && !b.includes(to) && Math.abs(ideaSum(b) - b[1].price + to.price - goods) <= o.tol);
    }
  }
  const no = suggestMany(many, { goods: 9e6, tol: 45e4, style: 'none', drink: 'wine' }, [7], rand); assert.ok(!no.boxes.length && no.nearest! < 9e6);   // tầm tiền quá cao: báo, không đưa hộp sai tiền
  assert.deepEqual(suggestMany(many, { goods: 2e6, tol: 1e5, style: 'main', drink: 'champagne' }, [7], rand), { boxes: [], nearest: null });           // không còn sâm panh nào
  console.log('gợi ý hộp quà ok');
}

const [cadPath, conPath] = process.argv.slice(2);
{ const { byAccent } = await import('../src/lib/cadencia.ts');
  if (byAccent) {
    const L = [{ name: 'Acecook Oyster&Cheese', name_vi: 'Mì vị hàu & phô mai' }, { name: 'Pu-Erh Tea', name_vi: 'Trà Phổ Nhĩ' }, { name: 'Aji Quick Pho Seasoning', name_vi: 'Gia vị phở' }];
    const r = byAccent(L, 'Phở'); if (r.length !== 1 || !r[0].name.startsWith('Aji')) throw new Error('accent ' + JSON.stringify(r));
    if (byAccent(L, 'pho').length !== 3) throw new Error('no accent');
    const M = [{ name: 'Pho Bo Noodle' }, { name: 'X', name_vi: 'Trà hòa an' }, { name: 'Y', name_vi: 'Sữa khoẻ' }, { name: 'Z', name_vi: 'phô mai' }];
    const k = (q: string) => byAccent(M, q).map(p => p.name).join();
    if (k('phở') !== 'Pho Bo Noodle' || k('hoà') !== 'X' || k('hò') !== 'X' || k('khỏe') !== 'Y' || k('thúy') !== k('pho')) throw new Error('accent2 ' + [k('phở'), k('hoà'), k('hò'), k('khỏe')]);
    const N = [{ name: 'Pu-Erh', name_vi: 'Trà Phổ Nhĩ' }, { name: 'Cheese', name_vi: 'Phô mai' }, { name: 'Tomato Sauce' }, { name: 'Tôm khô' }, { name: 'Fresh Milk' }, { name: 'Mì gói' }];
    const g = (q: string) => byAccent(N, q).map(p => p.name).join();
    if (g('phô') !== 'Cheese' || g('tôm') !== 'Tôm khô' || g('mì') !== 'Mì gói') throw new Error('accent3 ' + [g('phô'), g('tôm'), g('mì')]);
    // Tìm theo đầu từ: "quế hồi" không ra bánh que xông khói, đồ chơi, Squeaky.
    const { searchWords, wordsHit, unaccent: ua } = await import('../src/lib/cadencia.ts');
    const S = [{ name: 'Dorkbua Bacon', name_vi: 'Bánh que vị thịt xông khói' }, { name: 'Pet Toy Squeaky Duck', name_vi: 'Đồ chơi vịt' },
      { name: 'Star Anise', name_vi: 'Hoa hồi' }, { name: 'Cinnamon', name_vi: 'Quế (thanh)' }, { name: 'Gia vị', name_vi: 'Quế hồi khô' }, { name: 'Chocolate Bar' }];
    const w = (q: string) => S.filter(p => wordsHit(ua(`${p.name_vi} ${p.name}`), searchWords(q))).map(p => p.name).join();
    assert.equal(w('quế hồi'), 'Gia vị');
    assert.equal(w('hoi'), 'Star Anise,Gia vị');
    assert.equal(w('que'), 'Dorkbua Bacon,Cinnamon,Gia vị');   // "que" là đầu từ của "que", "quế"; không khớp "Squeaky"
    assert.equal(w('thanh'), 'Cinnamon');                       // sau dấu ngoặc vẫn là đầu từ
    assert.equal(w('choco'), 'Chocolate Bar');                  // gõ dở đầu từ vẫn ra
    assert.equal(w('khoi'), 'Dorkbua Bacon');
    assert.deepEqual(searchWords('Quế, hồi*'), ['que', 'hoi']);
    const h = (q: string) => byAccent(S.filter(p => wordsHit(ua(`${p.name_vi} ${p.name}`), searchWords(q))), q).map(p => p.name).join();
    assert.equal(h('hồi'), 'Star Anise,Gia vị');
    assert.equal(h('khô'), 'Gia vị');                           // "khói" bắt đầu bằng "kho" nhưng sai dấu
    assert.equal(h('quế'), 'Cinnamon,Gia vị');                  // bỏ "Bánh que"
    const { masterVi } = await import('../src/lib/cadencia.ts');
    const mv = masterVi([
      { 'Product ID': 'h101111 ', 'Product Name': "E'mos Tissue", 'Product Name Vi Price Tag': 'Giấy E\'Mos 180 Tờ' },
      { 'Product ID': 'F1', 'Product Name': 'Same', 'Product Name Vi Price Tag': 'same' },          // trùng tên Anh: bỏ
      { 'Product ID': 'F2', 'Product Name': 'X', 'Product Name Vi Price Tag': 'INVALID' },         // không có tên: bỏ
      { 'Product ID': 'F3', 'Product Name': 'Y', 'Product Name Vi Price Tag': null, 'Product Name Vi E Invoice': 'Tên hoá đơn' },
    ]);
    assert.deepEqual([...mv], [['H101111', "Giấy E'Mos 180 Tờ"], ['F3', 'Tên hoá đơn']]);
    const { isDry, masterPrices, notDryCat } = await import('../src/lib/cadencia.ts');
    const base = { 'Category Name Level 1': '1 - FOOD', 'Category Name Level 2': '101 - DRY FOOD', 'Category Name Level 3': '10101 - SWEET GROCERY', 'Is Blocked On Pos': 'Not Blocked On POS', 'Hanoi Sales Unit Id': 'PCS' };
    const mp = masterPrices([
      { ...base, 'Product ID': 'F200602', 'Product Name': 'Tai Tai five mix nut (190g)', 'Hanoi Sales Price': 60000.0000001, 'Product Barcode': '8935149551002' },
      { ...base, 'Product ID': 'F1', 'Product Name': 'Thịt', 'Hanoi Sales Price': 1, 'Category Name Level 2': '102 - FRESH FOOD' },   // hàng tươi: bỏ
      { ...base, 'Product ID': 'F2', 'Product Name': 'Khóa', 'Hanoi Sales Price': 1, 'Is Blocked On Pos': 'Blocked On POS' },     // khóa POS: bỏ
      { ...base, 'Product ID': 'P1', 'Product Name': 'POSM', 'Hanoi Sales Price': 1, 'Category Name Level 1': '11 - POSM' },          // không bán: bỏ
      { ...base, 'Product ID': 'F3', 'Product Name': 'Chưa giá', 'Hanoi Sales Price': null },                                       // chưa có giá: bỏ
      { ...base, 'Product ID': 'F4', 'Product Name': 'Cân ký', 'Hanoi Sales Price': 900, 'Hanoi Sales Unit Id': 'G', 'Product Barcode': '036000291452' },
    ]);
    assert.deepEqual(mp.map(x => [x.ax_code, x.price, x.unit, x.category]), [['F200602', 60000, null, 'SWEET GROCERY'], ['F4', 900, 'G', 'SWEET GROCERY']]);
    assert.ok(mp[1].codes.includes('0036000291452'));
    // Hàng của quầy có mã vạch: giữ cả món đã ngừng, bị khóa POS, chưa có giá (ghi 0) để quét là ra. Quầy khác thì vẫn bỏ.
    const code = { 'Product Barcode': '5000111041836' };
    assert.deepEqual(masterPrices([
      { ...base, ...code, 'Product ID': 'F5', 'Product Name': 'Ngừng', 'Hanoi Sales Price': 169000, 'Purchasing Status': 'Discontinued' },
      { ...base, ...code, 'Product ID': 'F6', 'Product Name': 'Khóa', 'Hanoi Sales Price': 5, 'Is Blocked On Pos': 'Blocked On POS' },
      { ...base, ...code, 'Product ID': 'H6', 'Product Name': 'Chưa giá', 'Hanoi Sales Price': null, 'Category Name Level 1': '3 - DHP', 'Category Name Level 2': '303 - PERFUME' },
      { ...base, ...code, 'Product ID': 'W6', 'Product Name': 'Rượu', 'Hanoi Sales Price': null, 'Category Name Level 1': '2 - BEVERAGE', 'Category Name Level 2': '201 - ALCOHOL AND SPIRITS' },
      { ...base, ...code, 'Product ID': 'F7', 'Product Name': 'Phô mai', 'Hanoi Sales Price': 5, 'Category Name Level 2': '102 - FRESH FOOD' },
    ]).map(x => [x.ax_code, x.price]), [['F5', 169000], ['F6', 5], ['H6', 0]]);
    // Phạm vi quầy chốt 15/12: Paseo (DHP), đồ nhà 402 là của quầy; hộp quà 401, nước uống, hàng tươi thì không.
    assert.deepEqual([['1 - FOOD', '101 - DRY FOOD'], ['3 - DHP', '302 - HYGIENE'], ['4 - NON FOOD', '402 - HOMELINE'], ['4 - NON FOOD', '401 - HAMPER/ BOX/ BAG'], ['2 - BEVERAGE', '202 - NON ALCOHOL'], ['1 - FOOD', '102 - FRESH FOOD']]
      .map(([a, b]) => isDry(a, b)), [true, true, true, false, false, false]);
    assert.deepEqual(['WINE', 'STILL SOFT DRINK', 'HAMPER BOX', 'PERMANENT BAG', 'SALTY GROCERY', 'TISSUE', 'HOUSEWARE', null].map(notDryCat), [true, true, true, true, false, false, false, false]);
    const { classify, orderFile, vendorHints } = await import('../src/lib/order.ts');
    assert.equal(orderFile('Công Ty Cổ Phần Hồ Tiêu Việt', 'LS0843', '20261213'), 'Ho-Tieu-Viet-LS0843-dat-hang-20261213.xlsx');
    assert.equal(orderFile('Cty TNHH Sản Xuất & Thương Mại Hato', 'LS2006', '20261213'), 'Hato-LS2006-dat-hang-20261213.xlsx');
    assert.equal(orderFile('Chưa có NCC', '', '20261213'), 'Chua-Co-Ncc-dat-hang-20261213.xlsx');
    assert.equal(orderFile('Công ty TNHH', 'LS1', '20261213'), 'Tnhh-LS1-dat-hang-20261213.xlsx');   // chỉ có chữ chung: không để trống tên
    const c = (stock: number | null, sold?: number, span?: number) => classify(stock, sold == null ? undefined : { sold, span: span! }, 14);
    assert.deepEqual(c(0, 28, 14), { stock: 0, rate: 2, days: 0, tag: 'out', suggest: 28 });            // hết hàng: đủ 14 ngày × 2/ngày
    assert.deepEqual(c(null, 5, 2), { stock: 0, rate: null, days: 0, tag: 'out', suggest: null });       // hết, chưa đủ số liệu để gợi ý
    assert.equal(c(10, 28, 14).tag, 'low'); assert.equal(c(10, 28, 14).suggest, 18);                    // 2/ngày, tồn đủ 5 ngày
    assert.equal(c(40, 28, 14).tag, 'fast'); assert.equal(c(40, 28, 14).suggest, 0);                    // bán chạy nhưng còn đủ hàng
    assert.equal(c(30, 0, 14).tag, 'slow'); assert.equal(c(30, 0, 14).suggest, 0);
    assert.equal(c(30, 3, 2).tag, 'new');                                                              // 2 ngày số liệu: chưa xếp loại
    assert.equal(c(5, 7, 14).suggest, 2);                                                              // 0,5/ngày × 14 − 5
    assert.equal(c(5).tag, null);                                                                      // không có số bán
    const vh = vendorHints([{ id: 'a', vendor_id: 'V', stock_qty: 0 }, { id: 'b', vendor_id: 'V', stock_qty: 10 }, { id: 'c', vendor_id: 'W', stock_qty: 40 }, { id: 'd', vendor_id: null, stock_qty: 0 }],
      new Map([['a', { sold: 5, span: 10 }], ['b', { sold: 28, span: 14 }], ['c', { sold: 28, span: 14 }], ['d', { sold: 9, span: 9 }]]), 14);
    assert.deepEqual(vh, [{ vendorId: 'V', out: 1, low: 1, fast: 0 }, { vendorId: 'W', out: 0, low: 0, fast: 1 }]);
    console.log('accent ok');
  } }

if (!cadPath) process.exit(0);
const cad: Record<string, unknown>[] = JSON.parse(readFileSync(cadPath, 'utf8')).filter((r: any) => r['AX Code']);
const con: Record<string, unknown>[] = JSON.parse(readFileSync(conPath, 'utf8')).filter((r: any) => r['VENDOR CODE']);

const first = diffCatalog(cad, []);
console.log(`Cadencia lần đầu: thêm ${first.added.length}, lỗi ${first.errors.length}`, first.errors.slice(0, 5));
const items = cad.map(mapRow);
const again = diffCatalog(cad, items.map(i => ({ ax: i.ax, name: i.name, price: i.price, vendorCode: i.vendorCode, active: true })));
assert.equal(again.added.length + again.updated.length + again.hidden.length, 0, 'nhập lại cùng file phải không đổi');
console.log(`Nhập lại cùng file: không đổi ${again.unchanged}`);
console.log(`Không có mã vạch: ${items.filter(i => !i.barcodes.length).length}, có bản thêm số 0 (UPC): ${items.filter(i => i.barcodes.length > 1).length}`);

const vendors = resolveVendors(con.map(r => ({ code: r['VENDOR CODE'], name: r['VENDOR NAME'], category: r['CATEGORY'], term: r['Đổi trả hàng'] })));
const known = new Set(vendors.map(v => v.code));
const missing = new Set(items.map(i => i.vendorCode).filter(c => !known.has(c)));
const review = vendors.filter(v => v.review);
console.log(`NCC trong Contact List: ${vendors.length} — báo trả ${vendors.filter(v => !v.review && v.action === 'return').length}, giảm giá ${vendors.filter(v => !v.review && v.action === 'discount').length}, cần xem ${review.length}`);
console.log(`NCC của Cadencia không có điều khoản: ${missing.size} (${items.filter(i => missing.has(i.vendorCode)).length} SP)`);
console.log('\nCẦN XEM:\n' + review.map(v => `- ${v.code} | ${v.raw.replace(/\n/g, ' / ')}`).join('\n'));


