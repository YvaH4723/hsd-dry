-- Gợi ý hộp quà: món quầy bấm "Ẩn" thì không gợi ý nữa, cả quầy dùng chung. Chạy trong Supabase SQL Editor; chạy lại nhiều lần được.
-- Bỏ ẩn = xóa mềm (deleted_at). Khóa theo mã AX vì món có thể nằm ở danh mục quầy (products) hoặc bảng giá chung (price_items).
create table if not exists gift_hidden (
  store_id uuid not null references stores(id) on delete cascade,
  ax_code text not null,
  name text not null default '',
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (store_id, ax_code)
);
alter table gift_hidden enable row level security;
drop policy if exists gift_hidden_read on gift_hidden;
create policy gift_hidden_read on gift_hidden for select using (is_member(store_id));
drop policy if exists gift_hidden_ins on gift_hidden;
create policy gift_hidden_ins on gift_hidden for insert with check (can_write(store_id));
drop policy if exists gift_hidden_upd on gift_hidden;
create policy gift_hidden_upd on gift_hidden for update using (can_write(store_id)) with check (can_write(store_id));
drop trigger if exists gift_hidden_touch on gift_hidden;
create trigger gift_hidden_touch before update on gift_hidden for each row execute function touch_updated_at();
grant select, insert, update on gift_hidden to authenticated;
revoke all on gift_hidden from anon;
