-- Gắn mã vạch từ bảng giá (Master Data) cho sản phẩm của quầy chưa có mã, khớp theo mã AX. Không đè mã đã có, mã đã thuộc món khác thì bỏ qua.
-- Chạy với quyền người gọi (RLS barcodes_ins: can_write). Lần đầu chạy tay ngày 29/11/2026: gắn cho 1.986 sản phẩm.
create or replace function fill_barcodes(p_store uuid) returns int
language plpgsql security invoker set search_path = public as $$
declare n int;
begin
  insert into barcodes (store_id, product_id, code)
  select distinct p.store_id, p.id, c.code
  from products p join price_items pi on pi.store_id = p.store_id and pi.ax_code = p.ax_code, unnest(pi.codes) c(code)
  where p.store_id = p_store and p.deleted_at is null
    and not exists (select 1 from barcodes b where b.product_id = p.id and b.deleted_at is null)
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function fill_barcodes(uuid) from public, anon;
grant execute on function fill_barcodes(uuid) to authenticated;
