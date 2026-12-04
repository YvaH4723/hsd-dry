-- Đánh giá 8.
-- 1.1 Đặt lại mật khẩu: thoát luôn các máy đang đăng nhập (mất máy / lộ tài khoản), bcrypt cost 10 như Supabase Auth,
--     không nhận mật khẩu toàn dấu cách hay dài quá 72 byte (bcrypt tự cắt).
create or replace function admin_set_password(p_store uuid, p_user uuid, p_password text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if not is_admin(p_store) then raise exception 'Chỉ quản trị viên được đặt lại mật khẩu'; end if;
  if p_user = auth.uid() then raise exception 'Đổi mật khẩu của mình ở mục Tài khoản'; end if;
  if not exists (select 1 from members where store_id = p_store and user_id = p_user) then raise exception 'Không phải thành viên cửa hàng này'; end if;
  if length(trim(coalesce(p_password, ''))) < 6 then raise exception 'Mật khẩu ít nhất 6 ký tự (không tính dấu cách)'; end if;
  if octet_length(p_password) > 72 then raise exception 'Mật khẩu quá dài (tối đa 72 ký tự không dấu)'; end if;
  update auth.users set encrypted_password = crypt(p_password, gen_salt('bf', 10)), updated_at = now() where id = p_user;
  delete from auth.sessions where user_id = p_user;   -- xóa theo cả refresh token: máy cũ bị thoát khi phiên hiện tại hết hạn (≤ 1 giờ)
  insert into audit_log(store_id, action, after) values (p_store, 'reset_password', jsonb_build_object('user_id', p_user));
end $$;
revoke all on function admin_set_password(uuid, uuid, text) from public, anon;
grant execute on function admin_set_password(uuid, uuid, text) to authenticated;

-- 2.2 Chỉ tự "Đã nhận" khi file tồn là của ngày đặt hàng trở về sau (nhập file cũ không đánh dấu nhầm); chặn ngày tương lai.
create or replace function set_stock(p_store uuid, p_rows jsonb, p_day date default null) returns int
language plpgsql security invoker set search_path = public as $$
declare n int; t date := (now() at time zone 'Asia/Ho_Chi_Minh')::date; d date := least(coalesce(p_day, t), t);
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
    and d >= (o.ordered_at at time zone 'Asia/Ho_Chi_Minh')::date
    and (x->>'q')::numeric > coalesce(o.stock_at_order, 0);
  return n;
end $$;

-- 2.6 Tính bán hàng đọc theo (cửa hàng, sản phẩm, ngày).
create index if not exists stock_history_store_prod_day_ix on stock_history (store_id, product_id, day) include (qty);
