// Sáng / tối: 'auto' theo cài đặt điện thoại, hoặc chọn tay. index.html đặt sẵn trước khi app chạy để khỏi nháy màu.
export type Theme = 'auto' | 'light' | 'dark';
const KEY = 'hsd.theme';
const mq = matchMedia('(prefers-color-scheme: light)');
export const getTheme = (): Theme => { try { return (localStorage.getItem(KEY) as Theme) || 'auto'; } catch { return 'auto'; } };
export function applyTheme() {
  const m = getTheme(), light = m === 'light' || (m === 'auto' && mq.matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  const ios = getUi() === 'ios';
  if (ios) document.documentElement.dataset.ui = 'ios'; else delete document.documentElement.dataset.ui;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', ios ? (light ? '#f2f2f7' : '#000000') : light ? '#f3f5f9' : '#0b1220');
}
// Kiểu giao diện: 'classic' (mặc định, như cũ) hoặc 'ios' (src/ios-theme.css). Lưu riêng trên máy này.
export type Ui = 'classic' | 'ios';
const UI_KEY = 'hsd.ui';
export const getUi = (): Ui => { try { return localStorage.getItem(UI_KEY) === 'ios' ? 'ios' : 'classic'; } catch { return 'classic'; } };
export function setUi(u: Ui) { try { localStorage.setItem(UI_KEY, u); } catch { /* */ } applyTheme(); }
export function setTheme(m: Theme) { try { localStorage.setItem(KEY, m); } catch { /* */ } applyTheme(); }
mq.addEventListener?.('change', applyTheme);
