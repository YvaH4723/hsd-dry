// Gợi ý hộp quà theo số tiền: chọn món còn hàng, nhiều loại khác nhau, tổng vừa tầm tiền khách đưa. Hàm thuần: không gọi mạng, không React.
import { unaccent } from './cadencia.ts';
import { addShelfLife } from './dates.ts';

export type Drink = 'wine' | 'champagne' | 'spirits';
export type Kind = 'cake' | 'choco' | 'tea' | 'coffee' | 'nut' | 'honey' | Drink;
export const KIND: Record<Kind, string> = { cake: 'Bánh', choco: 'Chocolate', tea: 'Trà', coffee: 'Cà phê', nut: 'Hạt, trái cây sấy', honey: 'Mật ong, mứt', wine: 'Rượu vang', champagne: 'Sâm panh', spirits: 'Rượu mạnh' };
// none: không rượu. some: có rượu vừa phải, dồn tiền cho bánh. main: rượu ngon là chính.
export type Style = 'none' | 'some' | 'main';
const SHARE: Record<Exclude<Style, 'none'>, [number, number]> = { some: [.18, .33], main: [.45, .65] };   // rượu chiếm bao nhiêu phần tiền hàng

export interface IdeaItem {
  key: string; ax: string; name: string; price: number; kind: Kind; brand: string;
  gifty: boolean;                                      // tên có chữ hộp thiếc, gift box…: ưu tiên
  stock_qty: number; stock_at: string | null;
  exp: string | null;                                  // HSD gần nhất trong các lô đã ghi; null: chưa ghi lô nào
  other: number | null;                                // bảng giá chung ghi khác giá này
}
interface P { ax_code: string | null; name: string; name_vi?: string | null; brand?: string | null; price: number | null; category: string | null; stock_qty?: number | null; stock_at?: string | null }
interface X extends P { unit: string | null }
interface L { expiry_date: string; status: string; products?: { ax_code: string | null } | null }

// Xếp loại theo nhóm hàng của hệ thống cửa hàng, rồi lọc theo tên những thứ không hợp để trong hộp quà.
// ponytail: lọc theo chữ trong tên nên còn sót món lạ; quầy bấm "Ẩn" để bỏ hẳn món đó.
const ml = (s: string) => { const m = /(\d+(?:[.,]\d+)?) ?(ml|cl|l)\b/.exec(s); return m ? parseFloat(m[1].replace(',', '.')) * (m[2] === 'ml' ? 1 : m[2] === 'cl' ? 10 : 1000) : null; };
const SEASON = /santa|jingle|noel|christmas|xmas|giang sinh|snowman|snow ball|reindeer|advent|easter|phuc sinh|halloween|lunar|tree deco/;   // hàng theo mùa: qua mùa là lạc lõng
const PLAIN = /sugar.?free|no sugar|khong duong|it duong|an kieng|diet\b|refill|ngu ngon|diu hong|tieu hoa|sau bua an|thanh nhiet|co ngot|giam tao|keo ngam|chai bop|lam sua|an sang/;   // đồ dùng hằng ngày, đồ chữa bệnh
export function kindOf(category: string | null | undefined, name: string): Kind | null {
  const c = (category ?? '').toUpperCase(), t = unaccent(name);
  const v = ml(t), bottle = (lo: number, hi: number) => v == null || (v >= lo && v <= hi);
  if (/\bCHAMPAGNE\b/.test(c)) return bottle(700, 800) ? 'champagne' : null;
  if (/\bWINE\b/.test(c)) return bottle(700, 800) && !/cooking|nau an/.test(t) ? 'wine' : null;
  if (/\bSPIRITS\b/.test(c)) return bottle(480, 1000) && !/soju|bitters|creme de|triple sec|cooking|mirin/.test(t) ? 'spirits' : null;
  if (SEASON.test(t) || PLAIN.test(t)) return null;
  if (/BISCUIT/.test(c)) return /snack|rice paper|banh trang|fried rice|com (chay|nam|say)|rice cake|rice cracker|banh gao|gao lut|pork|beef|heo|bo kho|cha bong|ruoc|fish|seaweed|rong bien|chilli|chili|\bot\b|no salt|baby|pain des fleurs|crispbread|ritz|tarall|\btuc\b|cream crackers|banh quy man\b|\bafc\b/.test(t) ? null : 'cake';
  if (/CHOCOLATE/.test(c)) return /chocol|so.?co.?la|cacao|truffle|praline|merci|lindor|marou|ferrero/.test(t)
    && !/gum\b|candy|candies|\bkeo\b(?! (so.?co.?la|chocol))|jelly|gummy|lolly|marshmallow|coin|dispenser|figures|smarties|m&m|kit ?kat|snickers|twix|baking|chips/.test(t) ? 'choco' : null;
  if (/NUTS|DRIED FRUIT/.test(c)) return /almond|hanh nhan|cashew|hat dieu|macadamia|mac ca|pistachio|de cuoi|walnut|oc cho|hazelnut|hat phi|pecan|mixed nuts|hat hon hop|raisin|nho kho|cranberr|nam viet quat|\bdates?\b|cha la|\bfigs?\b|sung say|prune|apricot|dried (mango|fruit|strawberr|cherr|blueberr|persimmon|jackfruit)|(xoai|dau tay|hong|mit|trai cay) (say|deo)/.test(t)
    && !/chips?\b|crisps?\b|snack|popcorn|jerky|seaweed|rong bien|squid|muc\b|pork|beef|crackers?\b|sliced|lat mong|powder|\bbot\b|wasabi|seeds?\b/.test(t) ? 'nut' : null;
  if (/HOT AND COLD DRINK/.test(c)) return /cocoa|cacao|chocolate|protein|collagen|creamer|coffee mate|powder|\bbot\b|soup|\byen\b|bird|pollen|tinh bot|extract|slim|detox|decaf|giam can/.test(t) ? null
    : /coffee|ca phe|cafe|espresso|arabica|robusta/.test(t) ? (/3in1|3 in 1|instant|hoa tan|sua da/.test(t) ? null : 'coffee') : /\bteas?\b|\btra\b|oolong|olong|earl grey|infusion|camomile|chamomile|matcha/.test(t) ? 'tea' : null;
  if (/BREAKFAST/.test(c)) return /\bjams?\b|\bmut\b|honey|mat ong|marmalade|maple syrup|sirup? phong/.test(t)
    && !/cereal|granola|muesli|oat|yen mach|ngu coc|\bbars?\b|\bthanh\b|peanut|dau phong|butter|stick|in tube|cracker|biscuit|\(30g\)/.test(t) ? 'honey' : null;
  return null;
}
const GIFTY = /gift|hop qua|qua tang|\btins?\b|hop thiec|wooden|hop go|selection|collection|assort|thap cam|premium|cao cap|bamboo|bo suu tap|set of|\bset\b/;

const real = (n: unknown) => Number(n) > 0 ? Number(n) : null;
// Danh sách món được phép gợi ý: còn tồn, có giá, bán theo cái, không bị quầy ẩn, không có lô gần hết hạn / đã dán giảm giá / đã báo trả.
export function ideaPool(products: P[], prices: X[], lots: L[], hidden: Set<string>, today: string): IdeaItem[] {
  const soon = addShelfLife(today, 3, 'month'), exp = new Map<string, string>(), bad = new Set<string>();
  for (const l of lots) {
    const ax = l.products?.ax_code?.toUpperCase(); if (!ax) continue;
    if (l.expiry_date < soon || l.status !== 'on_shelf') bad.add(ax);
    if (!exp.has(ax) || l.expiry_date < exp.get(ax)!) exp.set(ax, l.expiry_date);
  }
  const pool: IdeaItem[] = [], seen = new Set<string>();
  const add = (p: P, x: X | undefined) => {
    const ax = p.ax_code?.toUpperCase(); if (!ax || seen.has(ax)) return;
    seen.add(ax);
    if (x?.unit || hidden.has(ax) || bad.has(ax)) return;                        // hàng cân: không tính được tiền một món
    const full = `${p.name} ${p.name_vi ?? ''}`, kind = kindOf(p.category, full) ?? kindOf(x?.category, full), price = real(p.price) ?? real(x?.price);
    if (!kind || !price) return;
    const st = p.stock_qty == null && x?.stock_qty != null ? x : p;             // món quầy khác: số tồn nằm ở bảng giá chung
    if (!(Number(st.stock_qty) >= 1)) return;                                    // hết hàng, hoặc chưa có số tồn
    pool.push({ key: ax, ax: p.ax_code!, name: p.name_vi?.trim() || p.name, price, kind, brand: unaccent(p.brand?.trim() || p.name.trim().split(/\s+/)[0]), gifty: GIFTY.test(unaccent(full)),
      stock_qty: Number(st.stock_qty), stock_at: st.stock_at ?? null, exp: exp.get(ax) ?? null, other: x && real(x.price) !== price ? real(x.price) : null });
  };
  const byAx = new Map(prices.map(x => [x.ax_code!.toUpperCase(), x]));
  for (const p of products) add(p, byAx.get(p.ax_code?.toUpperCase() ?? ''));
  for (const x of prices) add(x, x);
  return pool;
}

export interface IdeaOpt { goods: number; tol: number; count: number; style: Style; drink: Drink }   // goods: tiền hàng cần đạt, đã trừ vỏ hộp và công gói
export const ideaSum = (b: IdeaItem[]) => b.reduce((n, i) => n + i.price, 0);
type Rand = () => number;
const draw = (list: IdeaItem[], rand: Rand) => {
  let r = rand() * list.reduce((n, i) => n + (i.gifty ? 3 : 1), 0);
  return list.find(i => (r -= i.gifty ? 3 : 1) < 0) ?? list[list.length - 1];
};
const near = (list: IdeaItem[], price: number, n: number) => [...list].sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price)).slice(0, n);

// Ghép một hộp: thử nhiều lần, mỗi lần bốc ngẫu nhiên theo tầm giá từng loại rồi đổi một hai món cho tổng sát tiền. Trả hộp sát nhất;
// ok = false: hàng đang có không ghép nổi trong mức lệch cho phép.
// ponytail: bốc ngẫu nhiên 80 lượt, không tìm lời giải tốt nhất; đủ dùng với ~1.000 món.
const WEIGHT: Record<Kind, number> = { cake: 1.3, choco: 1.2, tea: 1.1, coffee: 1.1, nut: 1, honey: 1, wine: 1, champagne: 1, spirits: 1 };
export function suggest(pool: IdeaItem[], o: IdeaOpt, avoid: Set<string> = new Set(), rand: Rand = Math.random): { items: IdeaItem[]; ok: boolean } | null {
  const by = new Map<Kind, IdeaItem[]>();
  for (const i of pool) if (!avoid.has(i.key)) by.set(i.kind, [...(by.get(i.kind) ?? []), i]);
  const of = (k: Kind) => by.get(k) ?? [];
  let best: IdeaItem[] | null = null, gap = Infinity;
  for (let t = 0; t < 80 && gap > o.goods * .003; t++) {
    const box: IdeaItem[] = [];
    if (o.style !== 'none') {
      const [lo, hi] = SHARE[o.style].map(x => x * o.goods), fit = of(o.drink).filter(i => i.price >= lo && i.price <= hi);
      const w = fit.length ? fit : near(of(o.drink).filter(i => i.price <= o.goods * .8), (lo + hi) / 2, 4);
      if (!w.length) return null;
      box.push(draw(w, rand));
    }
    const [hot, hot2]: Kind[] = rand() < .6 ? ['tea', 'coffee'] : ['coffee', 'tea'];
    const kinds = (['cake', 'choco', hot, 'nut', 'cake', 'honey', hot2, 'choco', 'nut'] as Kind[]).slice(0, o.count - box.length);
    const w = kinds.map(k => WEIGHT[k] * (.75 + rand() * .5)), rest = o.goods - ideaSum(box), sum = w.reduce((a, b) => a + b, 0);
    const aim = kinds.map((_, i) => rest * w[i] / sum), from = box.length;
    const free = (k: Kind, skip = -1) => of(k).filter(i => !box.some((b, n) => n !== skip && (b.key === i.key || b.brand === i.brand)));   // mỗi hãng một món cho phong phú
    for (let i = 0; i < kinds.length; i++) {
      const all = free(kinds[i]), fit = all.filter(x => x.price >= aim[i] * .6 && x.price <= aim[i] * 1.5);
      const list = fit.length >= 3 ? fit : near(all, aim[i], 5);
      if (!list.length) break;
      box.push(draw(list, rand));
    }
    if (box.length < o.count) continue;
    for (let r = 0; r < 3; r++) {                                               // đổi một món để phần lệch còn lại nhỏ nhất
      const e = o.goods - ideaSum(box); let at = -1, to: IdeaItem | null = null, left = Math.abs(e);
      for (let i = from; i < box.length; i++) for (const x of free(box[i].kind, i)) {
        if (x.price < aim[i - from] * .4 || x.price > aim[i - from] * 2) continue;
        const l = Math.abs(e - (x.price - box[i].price));
        if (l < left) { left = l; at = i; to = x; }
      }
      if (!to) break;
      box[at] = to;
    }
    const g = Math.abs(o.goods - ideaSum(box));
    if (g < gap) { gap = g; best = box; }
  }
  return best && { items: best, ok: gap <= o.tol };
}
// Nhiều hộp khác món nhau (counts: số món từng hộp). Ít hàng quá thì cho trùng. nearest: tiền hàng sát nhất ghép được.
export function suggestMany(pool: IdeaItem[], o: Omit<IdeaOpt, 'count'>, counts: number[], rand: Rand = Math.random): { boxes: IdeaItem[][]; nearest: number | null } {
  const boxes: IdeaItem[][] = [], used = new Set<string>(); let nearest: number | null = null;
  for (const count of counts) {
    let r = suggest(pool, { ...o, count }, used, rand);
    if (!r?.ok) r = suggest(pool, { ...o, count }, undefined, rand);
    if (!r) continue;
    const s = ideaSum(r.items);
    if (nearest == null || Math.abs(o.goods - s) < Math.abs(o.goods - nearest)) nearest = s;
    if (!r.ok) continue;
    boxes.push(r.items); r.items.forEach(x => used.add(x.key));
  }
  return { boxes, nearest };
}
// Đổi một món lấy món cùng loại, tổng vẫn trong mức lệch cho phép. null: không còn món nào vừa.
export function swapItem(pool: IdeaItem[], box: IdeaItem[], i: number, o: Pick<IdeaOpt, 'goods' | 'tol'>, avoid: Set<string> = new Set(), rand: Rand = Math.random): IdeaItem | null {
  const cur = box[i], other = ideaSum(box) - cur.price;
  const fit = pool.filter(x => x.kind === cur.kind && !avoid.has(x.key) && !box.some(b => b.key === x.key) && Math.abs(o.goods - other - x.price) <= o.tol);
  const list = near(fit, cur.price, 12);
  return list.length ? draw(list, rand) : null;
}
