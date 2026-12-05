-- Thêm lô cho hàng đang nằm ngoài danh mục quầy Dry (chỉ có trong bảng tra giá price_items, từ Master Data).
-- Chép món đó vào danh mục (products) + gắn mã vạch, trả id. Món đã có (bị ẩn / xóa mềm) thì mở lại.
-- Mở lại món đã xóa mềm vẫn qua trigger guard_soft_delete: người không có quyền xóa/khôi phục sẽ được báo nhờ quản lý.
-- Đặt nhóm "Tạo trong app" để lần nhập Cadencia sau không ẩn lại. Ai có quyền ghi (can_write) đều dùng được.
create or replace function adopt_price_item(p_store uuid, p_ax text, p_codes text[] default '{}') returns uuid
language plpgsql security definer set search_path = public as $$
declare pi price_items; pid uuid;
begin
  if not can_write(p_store) then raise exception 'Bạn chưa có quyền thêm lô'; end if;
  select * into pi from price_items where store_id = p_store and ax_code = p_ax;
  if not found then raise exception 'Không thấy mã % trong bảng giá', p_ax; end if;
  select id into pid from products where store_id = p_store and ax_code = p_ax order by deleted_at nulls first limit 1;
  if pid is null then
    insert into products (store_id, ax_code, name, name_vi, price, active, category)
    values (p_store, pi.ax_code, pi.name, pi.name_vi, pi.price, true, 'Tạo trong app') returning id into pid;
  else
    update products set deleted_at = null,
      category = case when active and deleted_at is null then category else 'Tạo trong app' end,
      active = true, name_vi = coalesce(name_vi, pi.name_vi), price = coalesce(price, pi.price)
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
