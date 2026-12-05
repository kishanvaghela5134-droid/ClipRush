// Time helpers and the single drawing routine shared by preview and export,
// so what you see in the preview is what gets exported.

export function parseTime(text) {
  const s = String(text).trim().replace(',', '.');
  if (!s) return null;
  const parts = s.split(':');
  if (parts.length > 3) return null;
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1;
    if (!(last ? /^(\d+(\.\d*)?|\.\d+)$/ : /^\d+$/).test(parts[i])) return null;
    if (i > 0 && Number(parts[i]) >= 60) return null;
  }
  return parts.reduce((total, p) => total * 60 + Number(p), 0);
}

export function formatTime(seconds, decimals = true) {
  let ms = Math.max(0, Math.round(seconds * 1000));
  if (!decimals) ms = Math.floor(ms / 1000) * 1000;
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60, f = ms % 1000;
  const p = n => String(n).padStart(2, '0');
  return `${p(h)}:${p(m)}:${p(s)}` + (f ? '.' + String(f).padStart(3, '0').replace(/0+$/, '') : '');
}

export const ASPECT = { '9:16': 9 / 16, '16:9': 16 / 9, '1:1': 1 };
const FULL = { x: 0, y: 0, w: 1, h: 1 };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const even = n => Math.max(2, Math.round(n / 2) * 2);

export const defaultLook = () => ({
  layout: 'full', framing: 'fill', zoom: 1, posX: 0.5, posY: 0.5,
  gameRect: { ...FULL }, camRect: { x: 0.02, y: 0.62, w: 0.26, h: 0.35 },
  camShare: 0.35, pip: { x: 0.76, y: 0.16, size: 0.4, corner: 'tr' },
  captions: { on: false, items: [], size: 1, position: 'bottom' },
  // Quick Edit
  color: { brightness: 1, contrast: 1, saturation: 1 },
  texts: [],   // { text, start, end (null = clip end), x, y, size, color, box }
  zooms: [],   // { at (seconds in the source video), len, strength, target: 'face' | 'video' }
  splits: [],  // Split tool: split points (seconds in the source video)
  cuts: [],    // [from, to] source ranges removed from the clip
  mute: false
});

// The parts of [start, start + duration] that are left after removed ranges.
export function keptRanges(start, duration, cuts = []) {
  const end = start + duration, kept = [];
  let from = start;
  for (const [a, b] of [...cuts].sort((x, y) => x[0] - y[0])) {
    if (b <= from || a >= end) continue;
    if (a - from > 0.05) kept.push([from, a]);
    from = b;
  }
  if (end - from > 0.05) kept.push([from, end]);
  return kept;
}
export const totalLength = ranges => ranges.reduce((sum, [a, b]) => sum + b - a, 0);

export function colorFilter(c) {
  if (!c || (c.brightness === 1 && c.contrast === 1 && c.saturation === 1)) return 'none';
  return `brightness(${c.brightness}) contrast(${c.contrast}) saturate(${c.saturation})`;
}

// How strongly a zoom moment applies at a source time: eases in and out.
export function zoomAt(zooms, time, target) {
  let factor = 1, active = false;
  for (const z of zooms || []) {
    if (z.target !== target || time < z.at - 1e-3 || time >= z.at + z.len) continue;
    const ramp = Math.min(0.18, z.len / 3);
    const k = clamp(Math.min((time - z.at) / ramp, (z.at + z.len - time) / ramp), 0, 1);
    active = true;
    factor = Math.max(factor, 1 + (z.strength - 1) * k * k * (3 - 2 * k));
  }
  return { factor, active };
}

const pixels = (r, sw, sh) => ({ x: r.x * sw, y: r.y * sh, w: Math.max(2, r.w * sw), h: Math.max(2, r.h * sh) });

export function panes(look, W, H, sw, sh) {
  const whole = { x: 0, y: 0, w: W, h: H };
  if (look.layout === 'split-game-top' || look.layout === 'split-cam-top') {
    const camH = Math.round(H * look.camShare);
    return look.layout === 'split-game-top'
      ? { game: { x: 0, y: 0, w: W, h: H - camH }, cam: { x: 0, y: H - camH, w: W, h: camH } }
      : { cam: { x: 0, y: 0, w: W, h: camH }, game: { x: 0, y: camH, w: W, h: H - camH } };
  }
  if (look.layout === 'pip') {
    const c = pixels(look.camRect, sw, sh);
    let w = W * look.pip.size, h = w * c.h / c.w;
    const k = Math.min(1, (H * 0.9) / h); w *= k; h *= k;
    const cn = look.pip.corner, m = Math.min(W, H) * 0.04;
    if (cn) return { game: whole, cam: { x: cn.includes('l') ? m : cn.includes('r') ? W - w - m : (W - w) / 2, y: cn.includes('t') ? m : H - h - m, w, h } };
    return { game: whole, cam: { x: clamp(look.pip.x * W - w / 2, 0, W - w), y: clamp(look.pip.y * H - h / 2, 0, H - h), w, h } };
  }
  return { game: whole, cam: null };
}

// Where a source region lands inside a pane. Aspect ratio is always preserved.
export function place(region, pane, fit, zoom = 1, posX = 0.5, posY = 0.5) {
  const base = fit === 'fit' ? Math.min(pane.w / region.w, pane.h / region.h) : Math.max(pane.w / region.w, pane.h / region.h);
  const scale = base * zoom, w = region.w * scale, h = region.h * scale;
  return { x: pane.x + (pane.w - w) * posX, y: pane.y + (pane.h - h) * posY, w, h, scale };
}

export function outputSize(format, quality, look, sw, sh) {
  const a = ASPECT[format];
  if (quality !== 'original') {
    const short = Number(quality);
    return a < 1 ? { w: short, h: even(short / a) } : { w: even(short * a), h: short };
  }
  // "original": pick the size at which the main video is neither enlarged nor shrunk (before zoom)
  const ref = 10000;
  const { game } = panes(look, ref, ref / a, sw, sh);
  const s = place(pixels(look.gameRect, sw, sh), game, look.framing).scale;
  let w = ref / s, h = w / a;
  const k = Math.min(1, 3840 / Math.max(w, h)); w *= k; h *= k;
  const up = Math.max(1, 144 / Math.min(w, h));
  return { w: even(w * up), h: even(h * up) };
}

export function upscaleFactor(look, size, sw, sh) {
  const { game } = panes(look, size.w, size.h, sw, sh);
  return place(pixels(look.gameRect, sw, sh), game, look.framing, look.zoom).scale;
}

function drawPane(ctx, source, region, pane, dest, filter, radius = 0) {
  ctx.save();
  if (filter !== 'none') ctx.filter = filter;
  ctx.beginPath();
  if (radius && ctx.roundRect) ctx.roundRect(pane.x, pane.y, pane.w, pane.h, radius);
  else ctx.rect(pane.x, pane.y, pane.w, pane.h);
  ctx.clip();
  ctx.drawImage(source, region.x, region.y, region.w, region.h, dest.x, dest.y, dest.w, dest.h);
  ctx.restore();
}

// time: seconds from the clip start, or -1 when the frame is outside the clip.
// start: where the clip begins in the source (zoom moments are stored in source time).
export function drawFrame(ctx, source, sw, sh, W, H, look, time, { start = look.clipStart || 0, quality = 'high', hits } = {}) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = quality;
  const filter = colorFilter(look.color);
  const inClip = time >= 0;
  const face = inClip ? zoomAt(look.zooms, start + time, 'face') : { factor: 1, active: false };
  const video = inClip ? zoomAt(look.zooms, start + time, 'video') : { factor: 1, active: false };
  const p = panes(look, W, H, sw, sh);
  const c = pixels(look.camRect, sw, sh);
  // facecam region, tightened around its centre while a face zoom is active
  const cz = { w: c.w / face.factor, h: c.h / face.factor };
  cz.x = c.x + (c.w - cz.w) / 2; cz.y = c.y + (c.h - cz.h) / 2;

  if (!p.cam && face.active) {
    // full-gameplay layout: cut to a facecam close-up that fills the frame
    drawPane(ctx, source, cz, p.game, place(cz, p.game, 'fill'), filter);
  } else {
    const g = pixels(look.gameRect, sw, sh);
    const d = place(g, p.game, look.framing, look.zoom, look.posX, look.posY);
    if (video.factor > 1) {
      const mx = p.game.x + p.game.w / 2, my = p.game.y + p.game.h / 2, z = video.factor;
      Object.assign(d, { x: mx + (d.x - mx) * z, y: my + (d.y - my) * z, w: d.w * z, h: d.h * z });
    }
    drawPane(ctx, source, g, p.game, d, filter);
  }
  if (p.cam) {
    const pip = look.layout === 'pip';
    const radius = pip ? Math.min(W, H) * 0.025 : 0;
    drawPane(ctx, source, cz, p.cam, place(cz, p.cam, 'fill'), filter, radius);
    if (pip) {
      ctx.strokeStyle = 'rgba(255,255,255,.85)';
      ctx.lineWidth = Math.max(1, Math.min(W, H) * 0.004);
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(p.cam.x, p.cam.y, p.cam.w, p.cam.h, radius); else ctx.rect(p.cam.x, p.cam.y, p.cam.w, p.cam.h);
      ctx.stroke();
    }
  }
  if (look.captions.on) drawCaptions(ctx, W, H, look.captions, time);
  if (look.texts?.length) drawTexts(ctx, W, H, look.texts, time, hits);
}

// Free-positioned text from Quick Edit. "hits" collects boxes so the preview can drag them.
function drawTexts(ctx, W, H, texts, t, hits) {
  const k = Math.min(W, H) / 1080, vw = W / k, vh = H / k;
  for (const item of texts) {
    if (!item.text.trim() || t < item.start - 0.001 || (item.end != null && t >= item.end - 0.001)) continue;
    const size = Math.round(90 * item.size), lh = size * 1.3;
    ctx.save();
    ctx.scale(k, k);
    ctx.font = `800 ${size}px system-ui, Roboto, "Noto Sans", "Noto Sans Devanagari", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const lines = wrap(ctx, item.text, vw * 0.9);
    const width = Math.max(...lines.map(l => ctx.measureText(l).width)), height = lines.length * lh;
    const x = item.x * vw, y = item.y * vh;
    if (item.box) {
      ctx.fillStyle = item.color === '#000000' ? 'rgba(255,255,255,.85)' : 'rgba(0,0,0,.7)';
      ctx.fillRect(x - width / 2 - size * 0.3, y - height / 2 - size * 0.12, width + size * 0.6, height + size * 0.24);
    }
    ctx.lineWidth = size * 0.18;
    ctx.strokeStyle = item.color === '#000000' ? '#fff' : '#000';
    ctx.fillStyle = item.color;
    lines.forEach((line, i) => {
      const ly = y - height / 2 + lh * (i + 0.5);
      if (!item.box) ctx.strokeText(line, x, ly);
      ctx.fillText(line, x, ly);
    });
    ctx.restore();
    hits?.push({ item, x: (x - width / 2) * k, y: (y - height / 2) * k, w: width * k, h: height * k });
  }
}

function wrap(ctx, text, max) {
  const lines = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? line + ' ' + word : word;
      if (ctx.measureText(next).width <= max) { line = next; continue; }
      if (line) lines.push(line);
      line = word;
      // break very long words on whole characters (keeps Hindi matras attached)
      if (ctx.measureText(line).width > max) {
        const chars = globalThis.Intl?.Segmenter ? [...new Intl.Segmenter().segment(line)].map(s => s.segment) : [...line];
        line = '';
        for (const ch of chars) {
          if (line && ctx.measureText(line + ch).width > max) { lines.push(line); line = ''; }
          line += ch;
        }
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

function drawCaptions(ctx, W, H, cap, t) {
  const active = cap.items.filter(c => c.text.trim() && t >= c.start - 0.001 && t < c.end - 0.001);
  if (!active.length) return;
  // Lay text out on a fixed 1080-wide grid and scale it, so the preview and
  // every export size break the lines in the same places.
  const k = Math.min(W, H) / 1080, vw = W / k, vh = H / k;
  const size = Math.round(70 * cap.size);
  ctx.save();
  ctx.scale(k, k);
  ctx.font = `700 ${size}px system-ui, Roboto, "Noto Sans", "Noto Sans Devanagari", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = size * 0.2;
  ctx.strokeStyle = '#000';
  ctx.fillStyle = '#fff';
  const lines = active.flatMap(c => wrap(ctx, c.text, vw * 0.86));
  const lh = size * 1.35, block = lines.length * lh;
  const top = cap.position === 'top' ? vh * 0.1 : cap.position === 'middle' ? (vh - block) / 2 : vh * 0.84 - block;
  lines.forEach((line, i) => {
    const y = top + lh * (i + 0.5);
    ctx.strokeText(line, vw / 2, y);
    ctx.fillText(line, vw / 2, y);
  });
  ctx.restore();
}
