-- Sửa 2 lỗi nhỏ sau rà soát. Chạy trong Supabase SQL Editor; chạy lại nhiều lần được (create or replace).
--
-- 1) loss_month (bản 043): lô đã bị "Hoàn tác" / "Khôi phục" nhưng trạng thái HIỆN TẠI vẫn đúng loại
--    thì vẫn tính. Ví dụ lô dán giảm giá → Bán hết → Hoàn tác: dòng 'undo' muộn hơn 'discounted'
--    nhưng lô đang là 'discounted', nên không bị loại. Các quy tắc khác giữ nguyên như 043.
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
    select l.kind, b.qty, p.price, b.status::text as status
    from last l
    join batches b on b.id = l.batch_id and b.store_id = p_store and b.deleted_at is null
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

-- 2) restock_gap (bản 044): chỉ lấy lần tồn tăng >= 3 cái (bằng MIN_RISE) khi tính mốc đếm lô mới.
--    Lần tăng dưới 3 (kiểm kê, hoàn trả lẻ) không báo, cũng không được kéo mốc sớm làm đếm dư lô.
--    3 = MIN_RISE trong src/lib/restock.ts, đổi một nơi phải đổi cả hai.
-- Mỗi dòng: [product_id, ax_code, name, name_vi, rises, lots_qty], rises = [[day, prev_day, rise], ...].
create or replace function restock_gap(p_store uuid, p_days int) returns json
language sql stable security definer set search_path = public as $$
  with t as (
    select (now() at time zone 'Asia/Ho_Chi_Minh')::date as d,
           least(greatest(coalesce(p_days, 7), 1), 30) as days
    where is_member(p_store)
  ),
  h as (
    select s.product_id, s.day, s.qty,
           lag(s.day) over w as pd,
           lag(s.qty) over w as pq
    from stock_history s, t
    where s.store_id = p_store and s.day >= t.d - t.days - 14
    window w as (partition by s.product_id order by s.day)
  ),
  r as (
    select h.product_id,
           json_agg(json_build_array(h.day, h.pd, h.qty - h.pq) order by h.day desc) as rises,
           min(h.pd) as min_pd
    from h, t
    where h.pd is not null
      and h.day >= t.d - t.days
      and h.qty - h.pq >= 3
    group by h.product_id
  )
  select coalesce(json_agg(json_build_array(
    p.id,
    p.ax_code,
    p.name,
    p.name_vi,
    r.rises,
    coalesce((
      select sum(b.qty)
      from batches b
      where b.store_id = p_store
        and b.product_id = p.id
        and b.deleted_at is null
        and (b.created_at at time zone 'Asia/Ho_Chi_Minh')::date >= r.min_pd
    ), 0)
  )), '[]'::json)
  from r
  join products p on p.id = r.product_id and p.store_id = p_store and p.deleted_at is null
    -- chỉ hàng quầy từng ghi lô (có theo dõi HSD); túi giấy, đồ không HSD… không bao giờ có lô nên không báo
    and exists (select 1 from batches b0 where b0.store_id = p_store and b0.product_id = p.id and b0.deleted_at is null);
$$;
revoke execute on function restock_gap(uuid, int) from public, anon;
grant execute on function restock_gap(uuid, int) to authenticated;
