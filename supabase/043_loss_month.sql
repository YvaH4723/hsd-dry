-- Hao hụt theo tháng (màn Lịch sử): lô Đã hủy / Đã dán giảm giá. Chạy một lần trong Supabase SQL Editor.
-- Tháng tính theo giờ VN. Lô được tính nếu dòng audit_log muộn nhất của kind nằm trong tháng,
-- không có 'undo' / 'restore' muộn hơn, và lô chưa bị xóa.
-- ponytail: dùng qty hiện tại, không phải qty lúc hủy/dán; lưu qty vào audit nếu cần chính xác
create or replace function loss_month(p_store uuid, p_month date) returns json
language sql stable set search_path = public as $$
  with r as (
    select (date_trunc('month', p_month)::timestamp) at time zone 'Asia/Ho_Chi_Minh' as s,
           ((date_trunc('month', p_month) + interval '1 month')::timestamp) at time zone 'Asia/Ho_Chi_Minh' as e
  ), last as (
    select a.batch_id, a.action as kind, max(a.at) as at
    from audit_log a, r
    where a.store_id = p_store and a.action in ('discarded', 'discounted') and a.at >= r.s and a.at < r.e
    group by a.batch_id, a.action
  ), ok as (
    select l.kind, b.qty, p.price
    from last l
    join batches b on b.id = l.batch_id and b.store_id = p_store and b.deleted_at is null
    left join products p on p.id = b.product_id
    where not exists (
      select 1 from audit_log u
      where u.store_id = p_store and u.batch_id = l.batch_id and u.action in ('undo', 'restore') and u.at > l.at)
  )
  select json_agg(json_build_object('kind', t.kind, 'lots', t.lots, 'qty', t.qty, 'money', t.money, 'no_price', t.no_price) order by t.kind)
  from (
    select k.kind,
      count(ok.kind) as lots,
      coalesce(sum(ok.qty), 0) as qty,
      coalesce(sum(ok.qty * ok.price), 0) as money,
      count(*) filter (where ok.kind is not null and ok.price is null) as no_price
    from (values ('discarded'), ('discounted')) k(kind)
    left join ok on ok.kind = k.kind
    group by k.kind
  ) t;
$$;
revoke execute on function loss_month(uuid, date) from public, anon;
grant execute on function loss_month(uuid, date) to authenticated;
