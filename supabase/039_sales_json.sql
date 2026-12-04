-- Hàng bán chạy: trả cả báo cáo trong 1 lần gọi (trước phải phân trang 6–7 lượt, mỗi lượt tính lại sales_calc).
-- Mỗi dòng: [product_id, ax_code, name, name_vi, vendor, stock, sold, span]. sales_report cũ giữ lại cho bản web cũ.
create or replace function sales_report_json(p_store uuid, p_days int) returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_array(c.product_id, p.ax_code, p.name, p.name_vi, v.name, p.stock_qty, c.sold, c.span) order by c.sold desc, p.ax_code), '[]'::json)
  from sales_calc(p_store, least(greatest(p_days, 1), 90)) c join products p on p.id = c.product_id and p.store_id = p_store and p.deleted_at is null
  left join vendors v on v.id = p.vendor_id and v.store_id = p_store
  where is_member(p_store) and (c.sold > 0 or p.stock_qty > 0);
$$;
revoke execute on function sales_report_json(uuid, int) from public, anon;
grant execute on function sales_report_json(uuid, int) to authenticated;
