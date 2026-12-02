-- Quản trị viên đặt mật khẩu tạm cho thành viên quên mật khẩu (email đặt lại của Supabase không gửi tới được nhân viên).
create or replace function admin_set_password(p_store uuid, p_user uuid, p_password text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if not is_admin(p_store) then raise exception 'Chỉ quản trị viên được đặt lại mật khẩu'; end if;
  if p_user = auth.uid() then raise exception 'Đổi mật khẩu của mình ở mục Tài khoản'; end if;
  if not exists (select 1 from members where store_id = p_store and user_id = p_user) then raise exception 'Không phải thành viên cửa hàng này'; end if;
  if length(coalesce(p_password, '')) < 6 then raise exception 'Mật khẩu ít nhất 6 ký tự'; end if;
  update auth.users set encrypted_password = crypt(p_password, gen_salt('bf')), updated_at = now() where id = p_user;
  insert into audit_log(store_id, action, after) values (p_store, 'reset_password', jsonb_build_object('user_id', p_user));
end $$;
revoke all on function admin_set_password(uuid, uuid, text) from public, anon;
grant execute on function admin_set_password(uuid, uuid, text) to authenticated;
