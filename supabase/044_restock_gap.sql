-- Báo "đã nhập hàng mà chưa ghi lô": sản phẩm có tồn D365 tăng trong p_days ngày qua nhưng tổng lô mới ít hơn.
-- Mỗi dòng: [product_id, ax_code, name, name_vi, rises, lots_qty], rises = [[day, prev_day, rise], ...].
-- Chạy lại nhiều lần được (create or replace).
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
      and h.qty - h.pq > 0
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
