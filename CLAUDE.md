# CLAUDE.md – hsd-dry

Quy tắc cho mọi AI sửa repo này (Claude, Antigravity, Codex, OpenCode…). `AGENTS.md` trỏ về file này.
Yêu cầu của chủ dự án trong chat > file này > quy tắc chung của máy.

## App là gì
- PWA quản lý hạn sử dụng (HSD) cho quầy Dry của một cửa hàng, nhiều nhân viên cùng dùng trên điện thoại (nhiều máy là iPhone).
- Bản chạy thật: https://yvah4723.github.io/hsd-dry/. **Push lên `main` = cả quầy dùng bản mới ngay.**
- Stack: Vite + React 19 + TypeScript (strict), Supabase (Postgres + Auth + RLS + Storage), IndexedDB tự viết cho chạy khi mất mạng, quét mã vạch bằng `public/thu-quet/lib` (barcode-detector + zxing wasm tự host), đọc/ghi Excel bằng `xlsx`.
- Không có backend riêng: app gọi thẳng Supabase. Quyền nằm ở RLS và các hàm Postgres.

## Bản đồ code
| Chỗ | Nội dung |
|---|---|
| `src/pages/` | Các màn: Today (Hôm nay cần làm), AddBatch (thêm lô), Products, Shelves (kệ), Terms (điều khoản NCC), Orders (đặt hàng), Sales (hàng bán chạy), Labels (in biển tên), Import, History, Members, Settings, Login |
| `src/lib/action.ts` | Quy tắc nghiệp vụ chính: lô nào báo trả NCC / dán giảm giá / chỉ nhắc, ngày nào. Điều khoản 3 cấp: sản phẩm > nhãn hàng > NCC |
| `src/lib/order.ts` | Tốc độ bán, xếp loại hết hàng / sắp hết / bán chạy / bán chậm, gợi ý số lượng đặt |
| `src/lib/offline.ts` | Bản sao trên máy + hàng đợi thay đổi (outbox), chống ghi đè, `BATCH_COLS` |
| `src/lib/cadencia.ts`, `terms.ts`, `stock.ts` | Đọc file Excel xuất từ hệ thống cửa hàng (Cadencia, Contact List, tồn kho D365, Master Data) |
| `src/lib/dates.ts` | Ngày dạng `'YYYY-MM-DD'` theo giờ địa phương (không dùng Date UTC): `daysLeft`, `fmt`, `addShelfLife` |
| `scripts/push.ts` | Thông báo hằng ngày (GitHub Actions `push.yml`), **dùng lại `action.ts`** để đếm việc |
| `scripts/check-import.ts` | Các assert quy tắc nghiệp vụ; CI chạy trước khi build |
| `supabase/` | `schema.sql` = lược đồ ban đầu; trạng thái thật = schema + migration `002…045` chạy theo thứ tự |
| `src/style.css`, `src/ios-theme.css` | 2 kiểu giao diện: Cổ điển (mặc định) và kiểu iPhone (`data-ui="ios"`), mỗi kiểu có sáng/tối |

## Lệnh (PowerShell)
```powershell
cd F:\hsd-dry
npm install
npm run dev      # chạy thử ở máy
npm run check    # assert quy tắc nghiệp vụ (CI chạy lệnh này, lỗi thì không deploy)
npm run build    # tsc --noEmit + vite build
```
`node scripts/check-import.ts <cadencia.json> <contact.json>` kiểm thêm trên file thật. File thật để NGOÀI repo.

## Quy tắc bắt buộc
**Trước khi giao việc hoặc commit:** chạy `git pull` (có người khác cũng push vào repo). Trước khi commit chạy `git fetch` xem `main` có gì mới, tránh trùng số migration.

**Repo public, bản thật dùng chung**
- Không commit `.xlsx/.csv`, danh mục, Contact List, thông tin NCC, email hay tên nhân viên thật.
- Không đưa bí mật vào repo: service role key, `PUSH_TOKEN`, khóa VAPID riêng. Khóa publishable và VAPID public đã có trong code là được phép (dữ liệu được RLS bảo vệ).
- Chỉ commit hoặc push khi chủ dự án bảo. Trước khi push: `npm run check` và `npm run build` phải qua.

**Cơ sở dữ liệu**
- Thay đổi DB = file mới `supabase/NNN_ten.sql`, số kế tiếp (hiện tại số tiếp theo là `046`). Không sửa migration cũ hay thân `schema.sql`.
- AI không có quyền vào DB: chủ dự án tự chạy file trong Supabase SQL Editor. Ghi rõ trong báo cáo file nào cần chạy. Ghi chú trong file nếu nó chỉ được chạy một lần.
- Bảng dữ liệu mới: có `store_id`, `updated_at` (trigger `touch_updated_at`), `deleted_at` (xóa mềm), bật RLS dùng `is_member / can_write / can_delete / is_admin`. Không có policy DELETE cho dữ liệu nghiệp vụ: chỉ xóa mềm.
- Hàm RPC: `set search_path = public`. Chỉ dùng `security definer` khi cần, và khi đó tự kiểm `is_member(p_store)`. Luôn `revoke execute … from public, anon` + `grant … to authenticated`.
- Cộng / trừ số lượng làm trên máy chủ (`qty = qty + n`), không đọc về rồi ghi đè.

**Chạy khi mất mạng (quầy hay rớt mạng)**
- Xem lô, thêm/sửa lô, đánh dấu trạng thái phải chạy khi mất mạng qua `lib/offline.ts`: id lô tạo trên máy, sửa kèm `updated_at` gốc để phát hiện xung đột.
- Không đổi `BATCH_COLS` hay hình dạng bản sao trên máy nếu chưa tính cách xử lý dữ liệu cũ đã lưu ở máy người dùng.
- Tính năng cần mạng (nhập file, điều khoản, đặt hàng, hàng bán chạy…): lỗi mạng thì báo nhẹ hoặc ẩn phần đó. Không làm hỏng màn Hôm nay.
- Lỗi phải hiện cho người dùng. Không báo "đã lưu" khi chưa lưu thật.

**Quy tắc nghiệp vụ**
- Logic tính toán để trong `src/lib/*.ts` dạng hàm thuần, không gọi mạng, không React. Màn hình chỉ gọi.
- Một quy tắc chỉ ở một chỗ: `scripts/push.ts` và app dùng chung `action.ts` / `order.ts`, không chép logic sang chỗ khác.
- Logic mới hoặc sửa logic thì thêm assert vào `scripts/check-import.ts`, đặt trước phần đọc file theo tham số, để CI chạy.
- App chỉ gợi ý, người bấm mới đổi dữ liệu. Không tự trừ tồn, tự hủy hay tự đổi trạng thái lô.

**Điện thoại và giao diện**
- Phải chạy trên iPhone iOS cũ: không dùng regex lookbehind `(?<=` / `(?<!` (iOS < 16.4 trắng trang). Thận trọng với API web mới.
- Lưu Excel dùng `saveXlsx` (`lib/xlsxSave.ts`): trên iPhone nó mở bảng Chia sẻ.
- Sửa giao diện thì kiểm cả 2 kiểu (Cổ điển, iPhone) × sáng/tối, màn hẹp ~375px.
- Đổi file không có mã băm trong `public/` (icon, `thu-quet/lib`) thì tăng `CACHE` trong `public/sw.js` (hiện `hsd-v2`). Không đổi tên `public/thu-quet/lib` (`lib/scanner.ts` dùng).

## Cách viết
- Chữ trên giao diện, comment và commit message bằng tiếng Việt, câu ngắn, dễ hiểu với nhân viên quầy.
- Commit message mô tả thay đổi người dùng thấy, ví dụ: `Hôm nay: … ; Đặt hàng: …`. Đợt sửa theo rà soát ghi `Sửa theo đánh giá lần N: …`.
- Sửa nhỏ nhất đủ giải quyết việc. Không thêm thư viện nếu chưa hỏi chủ dự án.
- Chỗ cố ý làm đơn giản có giới hạn biết trước thì đánh dấu `// ponytail: <giới hạn>, <khi nào nâng cấp>`.

## Kiểm tra trước khi báo xong
1. `npm run check` và `npm run build` qua.
2. Có sửa giao diện: `npm run dev`, xem màn liên quan. Nếu có thể, thử thêm DevTools → Offline.
3. Báo lại: file đã sửa, tóm tắt `git diff`, migration cần chạy, phần chưa thử (ví dụ chưa thử trên iPhone thật).
