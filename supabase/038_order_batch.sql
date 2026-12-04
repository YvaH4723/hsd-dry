-- Đánh giá 8 (2.4, 2.5): chuyển trạng thái cả đợt đặt hàng trong 1 lệnh (không dở dang khi rớt mạng, không 50 lượt gọi).
-- Chạy với quyền người gọi (RLS order_lines: ghi can_write).
create or replace function order_mark(p_store uuid, p_ids uuid[], p_when timestamptz) returns int
language sql security invoker set search_path = public as $$
  with u as (
    update order_lines o set status = 'ordered', ordered_at = p_when, vendor_id = p.vendor_id, stock_at_order = coalesce(p.stock_qty, 0)
    from products p where p.id = o.product_id and o.store_id = p_store and o.id = any(p_ids) and o.status = 'draft'
    returning 1)
  select count(*)::int from u;
$$;
-- Đưa đợt đã xuất về danh sách. Món đã có dòng nháp mới thì giữ dòng nháp đó (không đụng). Trả [số đưa về, số giữ nguyên].
create or replace function order_undo(p_store uuid, p_ids uuid[]) returns int[]
language plpgsql security invoker set search_path = public as $$
declare n int; k int;
begin
  select count(*) into k from order_lines o where o.store_id = p_store and o.id = any(p_ids) and o.status = 'ordered'
    and exists (select 1 from order_lines d where d.product_id = o.product_id and d.status = 'draft');
  update order_lines o set status = 'draft', ordered_at = null, stock_at_order = null,
    vendor_id = (select vendor_id from products where id = o.product_id)
  where o.store_id = p_store and o.id = any(p_ids) and o.status = 'ordered'
    and not exists (select 1 from order_lines d where d.product_id = o.product_id and d.status = 'draft');
  get diagnostics n = row_count;
  return array[n, k];
end $$;
-- Đặt lại: chép các món của đợt cũ vào danh sách (cùng SL, ghi chú). Món đang có dòng nháp thì bỏ qua.
create or replace function order_reorder(p_store uuid, p_ids uuid[]) returns int
language sql security invoker set search_path = public as $$
  with i as (
    insert into order_lines (store_id, product_id, vendor_id, qty, note)
    select o.store_id, o.product_id, p.vendor_id, o.qty, o.note
    from order_lines o join products p on p.id = o.product_id
    where o.store_id = p_store and o.id = any(p_ids)
    on conflict do nothing
    returning 1)
  select count(*)::int from i;
$$;
revoke execute on function order_mark(uuid, uuid[], timestamptz), order_undo(uuid, uuid[]), order_reorder(uuid, uuid[]) from public, anon;
grant execute on function order_mark(uuid, uuid[], timestamptz), order_undo(uuid, uuid[]), order_reorder(uuid, uuid[]) to authenticated;
