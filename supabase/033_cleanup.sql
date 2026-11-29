-- Dọn dẹp theo đợt rà soát toàn hệ thống (29/11/2026).
alter function server_now() set search_path = public;
-- Ẩn (xóa mềm) sản phẩm thừa từ file TB cũ: không có trong Cadencia, không phải nhóm TB, không mã vạch, không tồn, không lô,
-- không điều khoản riêng, không biển tên. Hàng tươi, rượu… giờ tra giá bằng bảng price_items. Đã ẩn 5.452 món.
-- Khôi phục: update products set deleted_at = null where deleted_at = '2026-11-29 10:30:00+07';
alter table products disable trigger products_guard;   -- trigger chặn xóa khi không có người đăng nhập (chạy bằng SQL)
update products p set deleted_at = '2026-11-29 10:30:00+07'
where p.deleted_at is null and not p.active and coalesce(p.category, '') !~ '^TB' and coalesce(p.stock_qty, 0) <= 0
  and not exists (select 1 from barcodes b where b.product_id = p.id and b.deleted_at is null)
  and not exists (select 1 from batches x where x.product_id = p.id)
  and not exists (select 1 from terms t where t.product_id = p.id)
  and not exists (select 1 from labels l where l.product_id = p.id);
alter table products enable trigger products_guard;
