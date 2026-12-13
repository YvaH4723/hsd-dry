-- Tồn kho của món ngoài quầy Dry: ghi vào bảng giá chung (price_items), lấy từ chính file tồn kho D365 đang nhập hằng ngày.
-- Không đụng số tồn, lịch sử bán, đặt hàng của quầy Dry (products, stock_history, order_lines). Chạy lại nhiều lần được.
-- Chạy file này TRƯỚC khi đưa bản app mới lên, rồi nhập lại file tồn một lần.
alter table price_items add column if not exists stock_qty numeric, add column if not exists stock_at timestamptz;

-- Ghi tồn hàng loạt theo mã AX: [{ax, q}]. Chạy theo quyền người gọi (RLS: chỉ quản lý). Món không có trong bảng giá (hàng tươi) thì bỏ qua.
create or replace function set_price_stock(p_store uuid, p_rows jsonb) returns int
language plpgsql security invoker set search_path = public as $$
declare n int;
begin
  update price_items p set stock_qty = (x->>'q')::numeric, stock_at = now()
  from jsonb_array_elements(p_rows) x
  where p.store_id = p_store and p.ax_code = x->>'ax';
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function set_price_stock(uuid, jsonb) from public, anon;
grant execute on function set_price_stock(uuid, jsonb) to authenticated;

-- File đủ mà món không còn dòng nào: bỏ số tồn cũ. Quá 20% số món đang có tồn (tối thiểu 30) thì không làm gì, trả số âm
-- (thường do file chỉ xuất một quầy), giống clear_stock.
create or replace function clear_price_stock(p_store uuid, p_before timestamptz) returns int
language plpgsql security invoker set search_path = public as $$
declare n int; m int;
begin
  select count(*) filter (where stock_at < p_before), count(*) into n, m
  from price_items where store_id = p_store and stock_at is not null;
  if n > greatest(30, m * 0.2) then return -n; end if;
  update price_items set stock_qty = null, stock_at = null where store_id = p_store and stock_at < p_before;
  return n;
end $$;
revoke execute on function clear_price_stock(uuid, timestamptz) from public, anon;
grant execute on function clear_price_stock(uuid, timestamptz) to authenticated;

-- Như 040, thêm: đưa món vào danh mục quầy thì mang theo số tồn, không phải đợi lần nhập file tồn sau.
create or replace function adopt_price_item(p_store uuid, p_ax text, p_codes text[] default '{}') returns uuid
language plpgsql security definer set search_path = public as $$
declare pi price_items; pid uuid;
begin
  if not can_write(p_store) then raise exception 'Bạn chưa có quyền thêm lô'; end if;
  select * into pi from price_items where store_id = p_store and ax_code = p_ax;
  if not found then raise exception 'Không thấy mã % trong bảng giá', p_ax; end if;
  select id into pid from products where store_id = p_store and ax_code = p_ax order by deleted_at nulls first limit 1;
  if pid is null then
    insert into products (store_id, ax_code, name, name_vi, price, active, category, stock_qty, stock_at)
    values (p_store, pi.ax_code, pi.name, pi.name_vi, pi.price, true, 'Tạo trong app', pi.stock_qty, pi.stock_at) returning id into pid;
  else
    update products set deleted_at = null,
      category = case when active and deleted_at is null then category else 'Tạo trong app' end,
      active = true, name_vi = coalesce(name_vi, pi.name_vi), price = coalesce(price, pi.price),
      stock_qty = case when stock_qty is null then pi.stock_qty else stock_qty end,
      stock_at = case when stock_qty is null then pi.stock_at else stock_at end
    where id = pid;
  end if;
  insert into barcodes (store_id, product_id, code)
  select p_store, pid, c from unnest(pi.codes || coalesce(p_codes, '{}')) c where c <> ''
  on conflict do nothing;
  insert into audit_log(store_id, action, after) values (p_store, 'adopt_price_item', jsonb_build_object('ax_code', p_ax, 'product_id', pid));
  return pid;
end $$;
revoke execute on function adopt_price_item(uuid, text, text[]) from public, anon;
grant execute on function adopt_price_item(uuid, text, text[]) to authenticated;
