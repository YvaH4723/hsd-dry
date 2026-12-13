import { useState } from 'react';

// Ô số: đang gõ thì để nguyên chữ số, rời ô thì hiện có dấu chấm. Tiền tổng nhảy theo ngay khi gõ. Để trống = min.
export default function NumIn({ label, value, set, min = 0, max = 999_999_999, dec, hint = '0', auto, done }: { label: string; value: number; set: (n: number) => void; min?: number; max?: number; dec?: boolean; hint?: string; auto?: boolean; done?: () => void }) {
  const [t, setT] = useState<string | null>(null);
  return <input inputMode={dec ? 'decimal' : 'numeric'} autoComplete="off" aria-label={label} placeholder={hint} autoFocus={auto}
    value={t ?? (value ? value.toLocaleString('vi-VN', { maximumFractionDigits: 3 }) : '')}
    onFocus={e => { setT(value ? String(value).replace('.', ',') : ''); const el = e.currentTarget; requestAnimationFrame(() => el.select()); }}
    onChange={e => {
      const v = dec ? e.target.value.replace(/\./g, ',').replace(/[^\d,]/g, '') : e.target.value.replace(/\D/g, '');
      setT(v); set(Math.min(max, Math.round((parseFloat(v.replace(',', '.')) || 0) * 1000) / 1000 || min));
    }}
    onKeyDown={e => e.key === 'Enter' && e.currentTarget.form == null && e.currentTarget.blur()}
    onBlur={() => { setT(null); done?.(); }} />;
}
