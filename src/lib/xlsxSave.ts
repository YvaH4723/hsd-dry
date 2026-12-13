import { ask } from '../components/Ask.tsx';

// Lưu file Excel. iPhone (app trên màn hình chính): mở bảng Chia sẻ (Lưu vào Tệp, Zalo, Mail) vì kiểu tải
// bằng <a download> hay bị chặn hoặc mở trang xem trước không có nút quay lại. Máy khác: tải về như thường.
// title: dòng chữ đi kèm file (Zalo gửi thành một tin nhắn, Mail lấy làm tiêu đề).
// Trả về false khi chưa lưu được file (bấm Hủy trên bảng Chia sẻ).
export async function saveXlsx(wb: unknown, name: string, title = name): Promise<boolean> {
  const XLSX = await import('xlsx');
  const file = new File([XLSX.write(wb as any, { bookType: 'xlsx', type: 'array' })], name,
    { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  if (/iPhone|iPad|iPod/.test(navigator.userAgent) && navigator.canShare?.({ files: [file] })) {
    const share = () => navigator.share({ files: [file], title }).then(() => true, (e: any) => e?.name === 'AbortError' ? false : Promise.reject(e));
    try { return await share(); }
    catch (e: any) {
      // Mạng chậm làm quá thời gian sau lần bấm: iPhone chặn bảng Chia sẻ. Cho bấm lại một lần (lượt bấm mới).
      if (e?.name !== 'NotAllowedError') throw e;
      if (!await ask({ title: 'File đã sẵn sàng', body: name, ok: 'Lưu file' })) return false;
      try { return await share(); } catch { return false; }
    }
  }
  XLSX.writeFile(wb as any, name);
  return true;
}
