// Tiếng bíp khi quét được mã. Bật / tắt nhớ theo từng máy, mặc định bật.
const KEY = 'hsd.beep';
let ac: AudioContext | null = null;

export const beepOn = () => { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } };
export const setBeep = (on: boolean) => { try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* không lưu được: lần sau về mặc định */ } };

// iPhone chỉ cho phát tiếng sau khi người dùng chạm màn hình: gọi hàm này ngay trong lúc chạm / mở camera.
export function wakeBeep() {
  if (!beepOn()) return;
  try { ac ??= new AudioContext(); if (ac.state !== 'running') ac.resume().catch(() => {}); } catch { /* máy không có AudioContext: không có tiếng */ }
}
export function beep() {
  wakeBeep();
  if (!ac || !beepOn()) return;
  const at = performance.now();
  if (ac.state === 'running') play(ac);
  else ac.resume().then(() => { if (ac && performance.now() - at < 400) play(ac); }, () => {});   // máy chưa cho phát: bỏ, không kêu muộn
}
function play(ac: AudioContext) {
  const t = ac.currentTime, o = ac.createOscillator(), g = ac.createGain();
  o.type = 'square'; o.frequency.value = 1900;
  g.gain.setValueAtTime(0.12, t); g.gain.setValueAtTime(0.12, t + 0.09); g.gain.linearRampToValueAtTime(0, t + 0.11);   // nhỏ dần ở cuối cho khỏi lụp bụp
  o.connect(g).connect(ac.destination);
  o.start(t); o.stop(t + 0.12);
}
