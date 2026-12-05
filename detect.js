// Finds a facecam: a rectangle sitting in a corner of the video whose border stays in the same
// place while the game behind it changes. This is a guess from a few still frames, not AI, and
// the person always confirms or adjusts the result.
const W = 320;
const FW = 960; // width used when tightening the box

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
  const keep = Math.max(2, Math.floor(frames.length / 2));
  const tmp = new Float32Array(frames.length);
  // "persistent" edges: present in most frames (average of the weakest half is above th)
  const persistent = (key, th) => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < grads.length; k++) tmp[k] = grads[k][key][i];
      tmp.sort(); let s = 0; for (let k = 0; k < keep; k++) s += tmp[k];
      out[i] = s / keep >= th ? 1 : 0;
    }
    return out;
  };
  // a border may be a pixel or two off, so an edge also counts if its neighbour has one
  const grow = (a, dx, dy) => { const b = new Uint8Array(n); for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; b[i] = a[i] | a[i - dx - dy * w] | a[i + dx + dy * w]; } return b; };
  const S = w + 1;
  const skinAt = (data, i) => {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const cb = 128 - 0.1687 * r - 0.3313 * g + 0.5 * b, cr = 128 + 0.5 * r - 0.4187 * g - 0.0813 * b;
    return cb > 77 && cb < 127 && cr > 133 && cr < 173;
  };
  const skinFrac = (x0, y0, x1, y1) => {
    let c = 0, t = 0;
    for (const { data } of frames.filter((_, i) => i % 3 === 0))
      for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { t++; if (skinAt(data, (y * w + x) * 4)) c++; }
    return t ? c / t : 0;
  };
  const corners = corner === 'auto' ? ['tl', 'tr', 'bl', 'br'] : [corner];

  // pass 1 finds clear borders; pass 2 accepts fainter ones if the inside has skin colours
  for (const [th, minScore, needSkin] of [[22, 0.6, 0], [12, 0.5, 0.04], [8, 0.42, 0.08]]) {
    const V = grow(persistent('gx', th), 1, 0), H = grow(persistent('gy', th), 0, 1);
    const cv = new Int32Array(S * (h + 1)), ch = new Int32Array(S * (h + 1));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      cv[(y + 1) * S + x] = cv[y * S + x] + V[y * w + x];
      ch[y * S + x + 1] = ch[y * S + x] + H[y * w + x];
    }
    const vside = (x, y0, y1) => (cv[y1 * S + x] - cv[y0 * S + x]) / (y1 - y0);
    const hside = (y, x0, x1) => (ch[y * S + x1] - ch[y * S + x0]) / (x1 - x0);
    let best = null;
    for (const c of corners)
      for (let mx = 0; mx <= 24; mx += 2) for (let my = 0; my <= 24; my += 2)
        for (let rw = Math.round(w * 0.1); rw <= w * 0.5; rw += 2) for (let rh = Math.round(h * 0.14); rh <= h * 0.55; rh += 2) {
          const x0 = c.includes('l') ? mx : w - mx - rw, y0 = c.includes('t') ? my : h - my - rh, x1 = x0 + rw, y1 = y0 + rh;
          if (x0 < 0 || y0 < 0 || x1 > w || y1 > h) continue;
          const a = rw / rh; if (a < 0.85 || a > 2.2) continue;
          const sides = [];
          if (x0 > 2) sides.push(vside(x0, y0, y1)); if (x1 < w - 2) sides.push(vside(x1, y0, y1));
          if (y0 > 2) sides.push(hside(y0, x0, x1)); if (y1 < h - 2) sides.push(hside(y1, x0, x1));
          if (sides.length < 2) continue;
          const weakest = Math.min(...sides), mean = sides.reduce((p, q) => p + q, 0) / sides.length;
          const score = weakest * 0.7 + mean * 0.3;
          if (score < minScore) continue;
          const total = score + 0.0004 * rw * rh / 100;
          if (!best || total > best.total) best = { total, score, x0, y0, x1, y1, corner: c };
        }
    if (!best) continue;
    const skin = skinFrac(best.x0, best.y0, best.x1, best.y1);
    if (skin < needSkin) continue;
    return { rect: { x: best.x0 / w, y: best.y0 / h, w: (best.x1 - best.x0) / w, h: (best.y1 - best.y0) / h }, confidence: Math.min(1, best.score) * (th > 20 ? 1 : 0.7), skin, corner: best.corner };
  }

  // no usable border: look for face-coloured areas that stay put in a corner and box them in
  const CELL = 8, cw = Math.floor(w / CELL), chh = Math.floor(h / CELL);
  const dens = new Float32Array(cw * chh);
  for (const { data } of frames)
    for (let cy = 0; cy < chh; cy++) for (let cx = 0; cx < cw; cx++) {
      let c = 0;
      for (let y = cy * CELL; y < cy * CELL + CELL; y += 2) for (let x = cx * CELL; x < cx * CELL + CELL; x += 2) if (skinAt(data, (y * w + x) * 4)) c++;
      dens[cy * cw + cx] += c / 16 / frames.length;
    }
  let pick = null;
  for (const c of corners) {
    const xs = c.includes('l') ? [0, Math.floor(cw * 0.5)] : [Math.ceil(cw * 0.5), cw], ys = c.includes('t') ? [0, Math.floor(chh * 0.55)] : [Math.ceil(chh * 0.45), chh];
    const seen = new Set(); let top = null;
    for (let cy = ys[0]; cy < ys[1]; cy++) for (let cx = xs[0]; cx < xs[1]; cx++) {
      if (dens[cy * cw + cx] < 0.3 || seen.has(cy * cw + cx)) continue;
      const stack = [[cx, cy]], blob = { x0: cx, y0: cy, x1: cx, y1: cy, mass: 0 }; seen.add(cy * cw + cx);
      while (stack.length) {
        const [px, py] = stack.pop(); blob.mass += dens[py * cw + px];
        blob.x0 = Math.min(blob.x0, px); blob.x1 = Math.max(blob.x1, px); blob.y0 = Math.min(blob.y0, py); blob.y1 = Math.max(blob.y1, py);
        for (const [qx, qy] of [[px + 1, py], [px - 1, py], [px, py + 1], [px, py - 1]])
          if (qx >= xs[0] && qx < xs[1] && qy >= ys[0] && qy < ys[1] && dens[qy * cw + qx] >= 0.3 && !seen.has(qy * cw + qx)) { seen.add(qy * cw + qx); stack.push([qx, qy]); }
      }
      if (!top || blob.mass > top.mass) top = blob;
    }
    if (top && top.mass >= 6 && (!pick || top.mass > pick.mass)) pick = { ...top, corner: c };
  }
  if (!pick) return null;
  // a face fills roughly half of a facecam, so grow the box around it (4:3 shape, kept inside the picture)
  const fx = (pick.x0 + pick.x1 + 1) / 2 * CELL, fy = (pick.y0 + pick.y1 + 1) / 2 * CELL;
  let bw = Math.min(w * 0.45, Math.max((pick.x1 - pick.x0 + 1) * CELL * 2.0, w * 0.18)), bh = bw * 0.75;
  const x0 = Math.max(0, Math.min(w - bw, fx - bw / 2)), y0 = Math.max(0, Math.min(h - bh, fy - bh / 2));
  return { rect: { x: x0 / w, y: y0 / h, w: bw / w, h: bh / h }, confidence: 0.3, skin: 1, corner: pick.corner, guess: true };
}

// Reads a few still frames from the playing video element. The caller keeps its own position.
export async function sampleFrames(video, count = 9, W = 320) {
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

// Moves each side of a found box onto the inside of the facecam's border, so the box holds only
// the camera picture. Works on bigger frames than the search. A side with no clear edge stays put.
export function tightenRect(frames, rect) {
  const { w, h } = frames[0], n = w * h, keep = Math.max(2, Math.floor(frames.length / 2));
  const x0 = Math.max(1, Math.floor((rect.x - 0.05) * w)), x1 = Math.min(w - 2, Math.ceil((rect.x + rect.w + 0.05) * w));
  const y0 = Math.max(1, Math.floor((rect.y - 0.05) * h)), y1 = Math.min(h - 2, Math.ceil((rect.y + rect.h + 0.05) * h));
  const gx = new Uint8Array(n), gy = new Uint8Array(n), tx = new Float32Array(frames.length), ty = new Float32Array(frames.length);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const i = y * w + x;
    frames.forEach(({ data }, k) => {
      const d = (a, b) => Math.max(Math.abs(data[a * 4] - data[b * 4]), Math.abs(data[a * 4 + 1] - data[b * 4 + 1]), Math.abs(data[a * 4 + 2] - data[b * 4 + 2]));
      tx[k] = d(i + 1, i - 1); ty[k] = d(i + w, i - w);
    });
    tx.sort(); ty.sort();
    let sx = 0, sy = 0; for (let k = 0; k < keep; k++) { sx += tx[k]; sy += ty[k]; }
    gx[i] = sx / keep >= 22 ? 1 : 0; gy[i] = sy / keep >= 22 ? 1 : 0;
  }
  // groups of neighbouring positions that have an edge along most of the side
  const groups = (cover, lo, hi) => {
    const out = []; let g = null;
    for (let p = lo; p <= hi; p++) {
      if (cover(p) >= 0.6) { if (g && p - g.b <= 1) g.b = p; else out.push(g = { a: p, b: p }); }
    }
    return out;
  };
  const along = (xa, xb, ya, yb, edge) => p => { // share of the side that has an edge at position p
    let c = 0, t = 0;
    for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) { t++; if (edge(p, x, y)) c++; }
    return t ? c / t : 0;
  };
  const px = rect.x * w, py = rect.y * h, pw = rect.w * w, ph = rect.h * h, win = 0.03 * w, thick = 0.012 * w;
  const sy0 = Math.round(py + ph * 0.2), sy1 = Math.round(py + ph * 0.8), sx0 = Math.round(px + pw * 0.2), sx1 = Math.round(px + pw * 0.8);
  const vedge = (p, x, y) => gx[y * w + p - 0 + 0 * x], hedge = (p, x, y) => gy[(p) * w + x + 0 * y];
  // innermost edge of a border starting at the outermost edge near the side
  const side = (list, towardsInside) => {
    if (!list.length) return null;
    const ordered = towardsInside > 0 ? list : [...list].reverse(); // outermost first
    let last = ordered[0];
    for (const g of ordered.slice(1)) { const gap = towardsInside > 0 ? g.a - last.b : last.a - g.b; if (gap <= thick) last = g; else break; }
    return towardsInside > 0 ? last.b + 1 : last.a - 1; // first picture pixel inside the border
  };
  const clampP = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const L = side(groups(along(0, 0, sy0, sy1, vedge), Math.round(px - win), Math.round(px + win)), 1);
  const R = side(groups(along(0, 0, sy0, sy1, vedge), Math.round(px + pw - win), Math.round(px + pw + win)), -1);
  const T = side(groups(along(sx0, sx1, 0, 0, hedge), Math.round(py - win), Math.round(py + win)), 1);
  const B = side(groups(along(sx0, sx1, 0, 0, hedge), Math.round(py + ph - win), Math.round(py + ph + win)), -1);
  // a side that touches the edge of the picture has no border to tighten to
  const flush = 0.015;
  const l = rect.x < flush ? 0 : L ?? px, r = rect.x + rect.w > 1 - flush ? w : R ?? px + pw;
  const t = rect.y < flush ? 0 : T ?? py, b = rect.y + rect.h > 1 - flush ? h : B ?? py + ph;
  if (r - l < pw * 0.6 || b - t < ph * 0.6) return rect; // something odd, keep the search result
  const out = { x: clampP(l, 0, w) / w, y: clampP(t, 0, h) / h, w: (r - l) / w, h: (b - t) / h };
  return out;
}
export const tightenWidth = FW;
