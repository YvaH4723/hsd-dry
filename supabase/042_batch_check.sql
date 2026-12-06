-- Kiểm kệ định kỳ: nút "Còn trên kệ" ghi last_checked_at / last_checked_by.
-- Chạy lại nhiều lần được.
-- Kiểm kệ KHÔNG đổi updated_at (để không gây xung đột với người đang sửa lô, nhất là lúc mất mạng).

create or replace function touch_batches() returns trigger language plpgsql set search_path = public as $$
declare skip text[] := array['last_checked_at', 'last_checked_by', 'updated_at', 'updated_by'];
begin
  if to_jsonb(new) - skip = to_jsonb(old) - skip then
    new.updated_at := old.updated_at;
    new.updated_by := old.updated_by;
  else
    new.updated_at := now();
  end if;
  return new;
end $$;
revoke execute on function touch_batches() from public, anon, authenticated;

-- Giữ tên batches_touch: chạy SAU batches_by (theo thứ tự tên) nên khôi phục được updated_by.
drop trigger if exists batches_touch on batches;
create trigger batches_touch before update on batches for each row execute function touch_batches();

create or replace function check_batches(p_store uuid, p_ids uuid[]) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not can_write(p_store) then raise exception 'Bạn chưa có quyền'; end if;
  update batches set last_checked_at = now(), last_checked_by = auth.uid()
   where store_id = p_store and id = any(p_ids) and deleted_at is null and status in ('on_shelf', 'discounted');
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function check_batches(uuid, uuid[]) from public, anon;
grant execute on function check_batches(uuid, uuid[]) to authenticated;
