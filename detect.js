// Finds a facecam: a rectangle sitting in a corner of the video whose border stays in the same
// place while the game behind it changes. This is a guess from a few still frames, not AI, and
// the person always confirms or adjusts the result.
const W = 320;

// frames: array of {data: RGBA Uint8ClampedArray, w, h}. corner: 'auto' | 'tl' | 'tr' | 'bl' | 'br'
export function findFacecam(frames, corner = 'auto') {
  if (frames.length < 3) return null;
  const { w, h } = frames[0], n = w * h;
  const grads = frames.map(({ data }) => {
    const gx = new Float32Array(n), gy = new Float32Array(n);
    // colour difference between neighbours (largest change in red, green or blue)
    const d = (i, j) => Math.max(Math.abs(data[i * 4] - data[j * 4]), Math.abs(data[i * 4 + 1] - data[j * 4 + 1]), Math.abs(data[i * 4 + 2] - data[j * 4 + 2]));
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      gx[i] = d(i + 1, i - 1); gy[i] = d(i + w, i - w);
    }
    return { gx, gy };
  });
  // an edge counts only if it is there in most frames (average of the weakest half)
  const keep = Math.max(2, Math.floor(frames.length / 2));
  const vert = new Uint8Array(n), horiz = new Uint8Array(n), tmp = new Float32Array(frames.length);
  for (const [out, key] of [[vert, 'gx'], [horiz, 'gy']])
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < grads.length; k++) tmp[k] = grads[k][key][i];
      tmp.sort(); let s = 0; for (let k = 0; k < keep; k++) s += tmp[k];
      out[i] = s / keep >= 22 ? 1 : 0;
    }
  // a border may be a pixel or two off, so an edge also counts if its neighbour has one
  const grow = (a, dx, dy) => { const b = new Uint8Array(n); for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; b[i] = a[i] | a[i - dx - dy * w] | a[i + dx + dy * w]; } return b; };
  const V = grow(vert, 1, 0), H = grow(horiz, 0, 1);
  // running sums: V down each column (for vertical sides), H along each row (for horizontal sides)
  const cv = new Int32Array((w + 1) * (h + 1)), ch = new Int32Array((w + 1) * (h + 1));
  const at = x => x; void at;
  const S = w + 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    cv[(y + 1) * S + x] = cv[y * S + x] + V[y * w + x];   // column sums stored per x
    ch[y * S + x + 1] = ch[y * S + x] + H[y * w + x];     // row sums stored per y
  }
  const vside = (x, y0, y1) => (cv[y1 * S + x] - cv[y0 * S + x]) / (y1 - y0);
  const hside = (y, x0, x1) => (ch[y * S + x1] - ch[y * S + x0]) / (x1 - x0);
  const skinFrac = (x0, y0, x1, y1) => {
    let c = 0, t = 0;
    for (const { data } of frames.filter((_, i) => i % 3 === 0))
      for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) {
        const i = (y * w + x) * 4, r = data[i], g = data[i + 1], b = data[i + 2];
        const cb = 128 - 0.1687 * r - 0.3313 * g + 0.5 * b, cr = 128 + 0.5 * r - 0.4187 * g - 0.0813 * b;
        t++; if (cb > 77 && cb < 127 && cr > 133 && cr < 173) c++;
      }
    return t ? c / t : 0;
  };
  const corners = corner === 'auto' ? ['tl', 'tr', 'bl', 'br'] : [corner];
  let best = null;
  for (const c of corners) {
    for (let mx = 0; mx <= 12; mx += 1) for (let my = 0; my <= 12; my += 1)
      for (let rw = Math.round(w * 0.12); rw <= w * 0.45; rw += 1) for (let rh = Math.round(h * 0.14); rh <= h * 0.5; rh += 1) {
        const x0 = c.includes('l') ? mx : w - mx - rw, y0 = c.includes('t') ? my : h - my - rh, x1 = x0 + rw, y1 = y0 + rh;
        if (x0 < 0 || y0 < 0 || x1 > w || y1 > h) continue;
        const a = rw / rh; if (a < 1.1 || a > 2.1) continue;
        // only sides that are not on the edge of the picture can show a border
        const sides = [];
        if (x0 > 2) sides.push(vside(x0, y0, y1)); if (x1 < w - 2) sides.push(vside(x1, y0, y1));
        if (y0 > 2) sides.push(hside(y0, x0, x1)); if (y1 < h - 2) sides.push(hside(y1, x0, x1));
        if (sides.length < 2) continue;
        const weakest = Math.min(...sides), mean = sides.reduce((p, q) => p + q, 0) / sides.length;
        const score = weakest * 0.7 + mean * 0.3;
        if (score < 0.6) continue;
        const total = score + 0.0004 * rw * rh / 100; // bigger wins a tie
        if (!best || total > best.total) best = { total, score, x0, y0, x1, y1, corner: c };
      }
  }
  if (!best) return null;
  const skin = skinFrac(best.x0, best.y0, best.x1, best.y1);
  return {
    rect: { x: best.x0 / w, y: best.y0 / h, w: (best.x1 - best.x0) / w, h: (best.y1 - best.y0) / h },
    confidence: Math.min(1, best.score), skin, corner: best.corner
  };
}

// Reads a few still frames from the playing video element. The caller keeps its own position.
export async function sampleFrames(video, count = 9) {
  const d = video.duration, h = Math.max(2, Math.round(W * video.videoHeight / video.videoWidth));
  const cv = document.createElement('canvas'); cv.width = W; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true }), frames = [];
  for (let i = 0; i < count; i++) {
    const t = d * (0.1 + 0.8 * i / (count - 1));
    await new Promise(res => {
      const done = () => { clearTimeout(to); video.removeEventListener('seeked', done); res(); };
      const to = setTimeout(done, 4000);
      video.addEventListener('seeked', done); video.currentTime = t;
    });
    ctx.drawImage(video, 0, 0, W, h);
    frames.push({ data: ctx.getImageData(0, 0, W, h).data, w: W, h });
  }
  return frames;
}
