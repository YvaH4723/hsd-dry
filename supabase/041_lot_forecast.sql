-- Dự báo bán kịp hạn: tồn D365 + số bán của các sản phẩm đang có lô trên kệ, 1 lần gọi.
-- Mỗi dòng: [product_id, stock_qty, stock_at, sold, span]. Chạy lại nhiều lần được (create or replace).
create or replace function lot_forecast(p_store uuid, p_days int) returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_array(p.id, p.stock_qty, p.stock_at, c.sold, c.span)), '[]'::json)
  from products p
  left join sales_calc(p_store, least(greatest(p_days, 1), 90)) c on c.product_id = p.id
  where is_member(p_store) and p.store_id = p_store and p.deleted_at is null
    and exists (select 1 from batches b where b.store_id = p_store and b.product_id = p.id
                and b.deleted_at is null and b.status in ('on_shelf', 'discounted'));
$$;
revoke execute on function lot_forecast(uuid, int) from public, anon;
grant execute on function lot_forecast(uuid, int) to authenticated;
