-- Đặt hàng: danh sách chung của cửa hàng, chia theo NCC, xuất Excel từng NCC.
-- Một dòng = một sản phẩm. draft: đang trong danh sách · ordered: đã xuất file (đã đặt) · received: hàng đã về · cancelled: hủy.
create table if not exists order_lines (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  product_id uuid not null references products(id),
  vendor_id uuid references vendors(id),          -- chốt NCC lúc xuất file (sản phẩm đổi NCC sau đó vẫn đúng đơn cũ)
  qty integer not null check (qty > 0),
  note text,
  status text not null default 'draft' check (status in ('draft', 'ordered', 'received', 'cancelled')),
  stock_at_order numeric,                         -- tồn lúc xuất file: nhập file tồn thấy tồn tăng thì coi là hàng đã về
  ordered_at timestamptz,
  received_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Mỗi sản phẩm chỉ một dòng nháp: quét lại thì sửa dòng đó, không thêm dòng mới.
create unique index if not exists order_lines_one_draft on order_lines (store_id, product_id) where status = 'draft';
create index if not exists order_lines_store on order_lines (store_id, status);
create index if not exists order_lines_product on order_lines (product_id);
alter table order_lines enable row level security;
create policy order_lines_read on order_lines for select using (is_member(store_id));
create policy order_lines_ins on order_lines for insert with check (can_write(store_id));
create policy order_lines_upd on order_lines for update using (can_write(store_id)) with check (can_write(store_id));
create policy order_lines_del on order_lines for delete using (can_write(store_id));
revoke all on order_lines from anon;
grant select, insert, update, delete on order_lines to authenticated;
create trigger order_lines_touch before update on order_lines for each row execute function touch_updated_at();
create trigger order_lines_created_by before insert or update on order_lines for each row execute function stamp_created_by();

-- Số ngày cần đủ hàng khi gợi ý số lượng đặt (sửa ở Cài đặt).
alter table stores add column if not exists order_cover_days integer not null default 14 check (order_cover_days between 1 and 90);

-- Số bán từng sản phẩm trong p_days ngày, gọn một lần gọi: [[product_id, sold, span], …] (span: số ngày có số liệu).
create or replace function sales_stats(p_store uuid, p_days int) returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_array(c.product_id, c.sold, c.span)), '[]'::json)
  from sales_calc(p_store, least(greatest(p_days, 1), 90)) c where is_member(p_store);
$$;
revoke execute on function sales_stats(uuid, int) from public, anon;
grant execute on function sales_stats(uuid, int) to authenticated;

-- Nhập file tồn: món đã đặt mà tồn tăng so với lúc đặt thì tự chuyển "đã nhận".
create or replace function set_stock(p_store uuid, p_rows jsonb, p_day date default null) returns int
language plpgsql security invoker set search_path = public as $$
declare n int; d date := coalesce(p_day, (now() at time zone 'Asia/Ho_Chi_Minh')::date);
begin
  update products p set stock_qty = (x->>'q')::numeric, stock_at = now()
  from jsonb_array_elements(p_rows) x
  where p.store_id = p_store and p.ax_code = x->>'ax' and p.deleted_at is null;
  get diagnostics n = row_count;
  insert into stock_history (store_id, product_id, day, qty)
  select p_store, p.id, d, (x->>'q')::numeric
  from products p join jsonb_array_elements(p_rows) x on p.ax_code = x->>'ax'
  where p.store_id = p_store and p.deleted_at is null
  on conflict (product_id, day) do update set qty = excluded.qty;
  delete from stock_history where store_id = p_store and day < d - 120;
  update order_lines o set status = 'received', received_at = now()
  from products p join jsonb_array_elements(p_rows) x on p.ax_code = x->>'ax'
  where o.product_id = p.id and p.store_id = p_store and o.store_id = p_store and o.status = 'ordered'
    and (x->>'q')::numeric > coalesce(o.stock_at_order, 0);
  return n;
end $$;
