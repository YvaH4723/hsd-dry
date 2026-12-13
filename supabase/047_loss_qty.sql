-- Hao hụt theo tháng: tính số lượng LÚC hủy / dán giảm giá, không phải số lượng hiện tại.
-- Chạy trong Supabase SQL Editor; chạy lại nhiều lần được (create or replace). Không đổi dữ liệu, các tháng cũ cũng tính lại đúng.
--
-- Ví dụ lô 30 cái dán giảm giá, bán dần rồi sửa còn 12: bản 045 tính 12, bản này tính 30.
-- Cách lấy: mỗi lần sửa / cộng dồn lô, nhật ký ghi số lượng trước khi sửa (before.qty). Số lượng lúc hủy / dán
-- = before.qty của dòng đầu tiên SAU lúc đó; sau đó không ai sửa thì chính là số hiện tại. Quy tắc khác giữ như 045.
-- ponytail: dán xong mới sửa số gõ nhầm thì vẫn tính số cũ; cần thì cho sửa riêng số lượng hao hụt.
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
    select l.kind, coalesce(q.qty, b.qty) as qty, p.price
    from last l
    join batches b on b.id = l.batch_id and b.store_id = p_store and b.deleted_at is null
    left join lateral (
      select (u.before->>'qty')::int as qty from audit_log u
      where u.store_id = p_store and u.batch_id = l.batch_id and u.at > l.at and u.before->>'qty' is not null
      order by u.at, u.id limit 1
    ) q on true
    left join products p on p.id = b.product_id
    where not exists (
      select 1 from audit_log u
      where u.store_id = p_store and u.batch_id = l.batch_id and u.action in ('undo', 'restore') and u.at > l.at)
      or b.status::text = case l.kind when 'discarded' then 'discarded' else 'discounted' end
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
