// Hộp quà: gom nhiều món khách chọn vào một giỏ rồi tính tiền. Hàm thuần: không gọi mạng, không React.
// Chỉ để báo giá cho khách: không trừ tồn, không thay hóa đơn bán hàng.
import { money } from './db.ts';

export interface GiftItem {
  key: string;                     // mã AX (không có thì id sản phẩm / id tự tạo): quét lại cùng món thì cộng dồn
  ax: string | null; name: string;
  price: number | null;            // null: chưa có giá, phải nhập tay trước khi cho khách xem
  unit: string | null;             // null: tính theo cái. Có đơn vị (KG, G…): số lượng được lẻ
  qty: number;                     // số lượng trong MỘT hộp
  at: string;                      // ngày lấy giá, 'YYYY-MM-DD'
  edited?: boolean;                // giá do nhân viên tự nhập: quét lại / cập nhật giá không ghi đè
  other?: number | null;           // bảng giá chung của cửa hàng ghi khác giá này
  stock_qty?: number | null; stock_at?: string | null;
}
export interface GiftBox {
  id: string; name: string; at: string; items: GiftItem[];
  boxes: number;                   // số hộp giống nhau
  wrap: number; work: number;      // vỏ hộp, công gói: tính cho MỖI hộp
  discount: number;                // giảm giá: trừ một lần trên CẢ đơn
}

export const newBox = (id: string, name: string, at: string): GiftBox => ({ id, name, at, items: [], boxes: 1, wrap: 0, work: 0, discount: 0 });

// Thêm món vào hộp. Món đã có: cộng số lượng, lấy giá mới nhất (trừ giá tự nhập).
export function addItem(b: GiftBox, it: GiftItem): GiftBox {
  const old = b.items.find(x => x.key === it.key);
  if (!old) return { ...b, items: [...b.items, it] };
  return { ...b, items: b.items.map(x => x !== old ? x : { ...repriced(old, it), qty: old.qty + it.qty }) };
}
// Lấy giá, tồn mới cho món đã có trong hộp. Không tìm được giá mới thì giữ giá cũ.
export const repriced = (old: GiftItem, now: GiftItem): GiftItem =>
  ({ ...old, stock_qty: now.stock_qty, stock_at: now.stock_at, ...(old.edited || now.price == null ? {} : { price: now.price, unit: now.unit, other: now.other, at: now.at }) });

export const lineTotal = (i: GiftItem) => Math.round((i.price ?? 0) * i.qty);
export function giftSum(b: GiftBox) {
  const goods = b.items.reduce((n, i) => n + lineTotal(i), 0);
  const perBox = goods + b.wrap + b.work, sub = perBox * b.boxes;
  return { goods, perBox, sub, total: Math.max(0, sub - b.discount), noPrice: b.items.filter(i => !i.price).length, tooMuch: b.discount > sub };
}
// Cần nhiều hơn số tồn: 2 cái mỗi hộp × 10 hộp mà tồn 15. Hàng cân và món không có số tồn thì bỏ qua.
export const shortOf = (i: GiftItem, boxes: number) => i.unit == null && i.stock_qty != null && i.qty * boxes > Number(i.stock_qty);

export const qtyText = (i: GiftItem) => i.qty.toLocaleString('vi-VN', { maximumFractionDigits: 3 }) + (i.unit ? ' ' + i.unit.toLowerCase() : '');
export const priceText = (i: GiftItem) => i.price ? money(i.price) + (i.unit ? '/' + i.unit.toLowerCase() : '') : 'Chưa có giá';

// Các dòng cộng tiền dưới danh sách món, dùng chung cho màn khách xem và tin nhắn. Khoản để trống thì không hiện.
export function sumLines(b: GiftBox): [string, number][] {
  const s = giftSum(b), fee = b.wrap > 0 || b.work > 0, many = b.boxes > 1, out: [string, number][] = [];
  if (fee) out.push(['Tiền hàng', s.goods]);
  if (b.wrap > 0) out.push(['Vỏ hộp', b.wrap]);
  if (b.work > 0) out.push(['Công gói', b.work]);
  if (many) out.push(['Tiền 1 hộp', s.perBox], [`${b.boxes.toLocaleString('vi-VN')} hộp`, s.sub]);
  else if (fee && b.discount > 0) out.push(['Cộng', s.sub]);
  else if (b.discount > 0) out.push(['Tiền hàng', s.goods]);
  if (b.discount > 0) out.push(['Giảm giá', -b.discount]);
  return out;
}
export const GIFT_NOTE = 'Giá tham khảo, thanh toán theo hóa đơn tại quầy.';
export function giftText(b: GiftBox, day: string): string {
  return [
    `HỘP QUÀ: ${b.name}`, `Ngày ${day}`, '',
    ...b.items.map((i, n) => `${n + 1}. ${i.name}\n   ${qtyText(i)} × ${priceText(i)} = ${money(lineTotal(i))}`), '',
    ...sumLines(b).map(([t, v]) => `${t}: ${money(v)}`),
    `TỔNG CỘNG: ${money(giftSum(b).total)}`, '', GIFT_NOTE,
  ].join('\n');
}
