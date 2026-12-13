import { negate, scanBoth, sharpen, toGray } from './ean.ts';

// Bộ giải mã: dùng BarcodeDetector có sẵn (Android Chrome), không có thì dùng WASM tự host (iPhone).
// Dùng lại đúng thư viện đã thử ở trang thử quét (public/thu-quet/lib).
// Chỉ mã vạch sản phẩm, cố ý không đọc QR (bao bì hay in QR quảng cáo cạnh mã vạch).
const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39'];
const LIB = import.meta.env.BASE_URL + 'thu-quet/lib/';
interface Found { rawValue: string; format: string; boundingBox: DOMRectReadOnly }
export interface Detector { detect(src: ImageData): Promise<Found[]> }

let lib: Promise<any> | null = null;
const loadLib = () => lib ??= new Promise((ok, fail) => {
  const s = document.createElement('script');
  s.src = LIB + 'barcode-detector.js';
  s.onload = () => {
    const api = (window as any).BarcodeDetectionAPI;
    api.prepareZXingModule({ overrides: { locateFile: (p: string, pre: string) => p.endsWith('.wasm') ? LIB + p : pre + p } });
    ok(api);
  };
  s.onerror = () => { lib = null; fail(new Error('Không tải được bộ quét mã')); };
  document.head.appendChild(s);
});

let det: Promise<Detector> | null = null;
export const getDetector = () => det ??= (async () => {
  const N = (window as any).BarcodeDetector;
  if (N) try {
    const sup: string[] = await N.getSupportedFormats();
    const f = FORMATS.filter(x => sup.includes(x));
    if (f.length) { const d: Detector = new N({ formats: f }); await d.detect(new ImageData(16, 16)); return d; }   // máy có khai báo nhưng chạy lỗi: rơi xuống WASM
  } catch { /* rơi xuống WASM */ }
  return new (await loadLib()).BarcodeDetector({ formats: FORMATS }) as Detector;
})().catch(e => { det = null; throw e; });

// Lấy phần giữa w×h của khung hình W×H, thu nhỏ nếu quá lớn.
const cv = document.createElement('canvas');
function grab(src: CanvasImageSource, W: number, H: number, w = W, h = H, max = 1400): ImageData {
  const k = Math.min(1, max / Math.max(w, h));
  cv.width = Math.round(w * k); cv.height = Math.round(h * k);
  const cx = cv.getContext('2d', { willReadFrequently: true })!;
  cx.drawImage(src, (W - w) / 2, (H - h) / 2, w, h, 0, 0, cv.width, cv.height);
  return cx.getImageData(0, 0, cv.width, cv.height);
}
function fromGray(g: Uint8Array, w: number, h: number): ImageData {
  const im = new ImageData(w, h), p = new Uint32Array(im.data.buffer);
  for (let i = 0; i < g.length; i++) p[i] = 0xff000000 | g[i] * 0x010101;
  return im;
}
// Nhiều mã trong hình: lấy mã gần giữa khung ngắm nhất.
// strict (ảnh đã làm nét / đảo màu): bỏ UPC-E và Code 39, hai loại này tự kiểm yếu nên dễ ra mã sai từ mã EAN bị mờ.
async function detect(det: Detector, im: ImageData, strict = false): Promise<string | null> {
  const off = ({ boundingBox: b }: Found) => Math.hypot(b.x + b.width / 2 - im.width / 2, b.y + b.height / 2 - im.height / 2);
  return (await det.detect(im)).filter(f => !strict || !/upc_e|code_39/.test(f.format)).sort((a, b) => off(a) - off(b))[0]?.rawValue ?? null;
}

// Một khung camera, mỗi lần một cách đọc cho nhẹ máy: ZXing ảnh gốc → bộ dự phòng → ZXing đảo màu → ZXing làm nét.
// ZXing không đọc mã in ngược màu (vạch trắng trên nền đỏ, xanh, đen…) nên phải đảo màu ảnh rồi đưa lại.
// Chỉ đọc phần hình người dùng nhìn thấy (video bị cắt hai đầu cho vừa khung), để không bắt mã nằm ngoài màn hình.
export async function readVideo(v: HTMLVideoElement, det: Detector | null, step: number): Promise<string | null> {
  const W = v.videoWidth, H = v.videoHeight, k = Math.max(v.clientWidth / W, v.clientHeight / H);
  if (!W || !H || !k) return null;
  const w = Math.min(W, v.clientWidth / k), h = Math.min(H, v.clientHeight / k);
  step %= 4;
  if (det && step === 0) return detect(det, grab(v, W, H, w, h));
  const im = grab(v, W, H, w * 0.9, h * 0.7), raw = toGray(im), g = sharpen(raw, im.width, im.height);   // quanh khung ngắm
  if (!det || step === 1) return scanBoth(raw, im.width, im.height) ?? scanBoth(g, im.width, im.height);   // ảnh tối, nhiễu hạt: ảnh gốc lại đọc tốt hơn ảnh làm nét
  return detect(det, fromGray(step === 2 ? negate(g) : g, im.width, im.height), true);
}
// Ảnh chụp: thử lần lượt mọi cách. ZXing không tải được thì vẫn còn bộ dự phòng.
export async function readPhoto(bmp: ImageBitmap): Promise<string | null> {
  const im = grab(bmp, bmp.width, bmp.height, bmp.width, bmp.height, 2200), w = im.width, h = im.height;
  const det = await getDetector().catch(() => null), g = toGray(im), s = sharpen(g, w, h);
  if (det) {
    const c = await detect(det, im).catch(() => null);
    if (c) return c;
    for (const x of [negate(g), s, negate(s)]) { const c = await detect(det, fromGray(x, w, h), true).catch(() => null); if (c) return c; }
  }
  const sm = grab(bmp, bmp.width, bmp.height);
  return scanBoth(toGray(sm), sm.width, sm.height, true);
}
