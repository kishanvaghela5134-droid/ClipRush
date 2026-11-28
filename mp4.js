// Minimal MP4 / MOV reader and MP4 writer (no dependencies).

const td = new TextDecoder('latin1');
const readBytes = async (blob, a, b) => new Uint8Array(await blob.slice(a, b).arrayBuffer());
const view = u => new DataView(u.buffer, u.byteOffset, u.byteLength);

function boxes(u, start = 0, end = u.length) {
  const out = [], v = view(u);
  let p = start;
  while (p + 8 <= end) {
    let size = v.getUint32(p), head = 8;
    const type = td.decode(u.subarray(p + 4, p + 8));
    if (size === 1) { size = Number(v.getBigUint64(p + 8)); head = 16; }
    else if (size === 0) size = end - p;
    if (size < head || p + size > end) break;
    out.push({ type, data: u.subarray(p + head, p + size) });
    p += size;
  }
  return out;
}
const child = (u, type) => boxes(u).find(b => b.type === type)?.data;
const path = (u, ...types) => types.reduce((d, t) => d && child(d, t), u);
const hex = n => n.toString(16).padStart(2, '0');

/* ---------------- reader ---------------- */

export async function readMP4(blob) {
  let pos = 0, moov = null, fragmented = false, n = 0;
  while (pos + 8 <= blob.size) {
    const h = await readBytes(blob, pos, pos + 16), v = view(h);
    let size = v.getUint32(0);
    const type = td.decode(h.subarray(4, 8));
    if (n++ === 0 && !['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot'].includes(type))
      throw new Error('not an MP4/MOV file');
    if (size === 1) size = Number(v.getBigUint64(8));
    else if (size === 0) size = blob.size - pos;
    if (size < 8) break;
    if (type === 'moof') { fragmented = true; break; }
    if (type === 'moov') {
      if (size > 150e6) throw new Error('the video index is too large');
      const full = await readBytes(blob, pos, pos + size);
      moov = boxes(full)[0]?.data;
    }
    if (n > 5000) break;
    pos += size;
  }
  if (!moov) throw new Error(fragmented ? 'fragmented MP4' : 'no video index found (file may be incomplete)');
  if (child(moov, 'mvex') || fragmented) throw new Error('fragmented MP4');

  const mvhd = child(moov, 'mvhd');
  const movieScale = view(mvhd).getUint32(mvhd[0] === 1 ? 20 : 12);
  let video = null, audio = null, hasOtherAudio = false;
  for (const trak of boxes(moov).filter(b => b.type === 'trak')) {
    const mdia = child(trak.data, 'mdia');
    if (!mdia) continue;
    const kind = td.decode(child(mdia, 'hdlr').subarray(8, 12));
    if (kind !== 'vide' && kind !== 'soun') continue;
    if (kind === 'vide' && video) continue;
    if (kind === 'soun' && audio) continue;
    const t = parseTrack(trak.data, mdia, kind, movieScale);
    if (!t || !t.count) { if (kind === 'soun') hasOtherAudio = true; continue; }
    if (kind === 'vide') video = t; else audio = t;
  }
  if (!video) throw new Error('no readable video track');
  if (!audio && hasOtherAudio) throw new Error('unreadable audio track');
  return { video, audio };
}

function parseTrack(trak, mdia, kind, movieScale) {
  const mdhd = child(mdia, 'mdhd');
  const timescale = view(mdhd).getUint32(mdhd[0] === 1 ? 20 : 12);
  const stbl = path(mdia, 'minf', 'stbl');
  if (!stbl) return null;

  let emptyOffset = 0, mediaTime = 0;
  const elst = path(trak, 'edts', 'elst');
  if (elst) {
    const v = view(elst), v1 = elst[0] === 1;
    let p = 8;
    for (let i = 0; i < v.getUint32(4); i++) {
      const dur = v1 ? Number(v.getBigUint64(p)) : v.getUint32(p);
      const mt = v1 ? Number(v.getBigInt64(p + 8)) : v.getInt32(p + 4);
      p += v1 ? 20 : 12;
      if (mt === -1) emptyOffset += dur / movieScale;
      else { mediaTime = mt; break; }
    }
  }

  const stsd = child(stbl, 'stsd');
  const entry = boxes(stsd, 8)[0];
  if (!entry) return null;
  const e = entry.data, ev = view(e);
  const t = { kind, timescale, emptyOffset, mediaTime, fourcc: entry.type };

  if (kind === 'vide') {
    t.codedWidth = ev.getUint16(24);
    t.codedHeight = ev.getUint16(26);
    const kids = boxes(e, 78);
    const get = x => kids.find(b => b.type === x)?.data;
    if ((entry.type === 'avc1' || entry.type === 'avc3') && get('avcC')) {
      const c = get('avcC');
      t.codec = `avc1.${hex(c[1])}${hex(c[2])}${hex(c[3])}`;
      t.description = c.slice();
    } else if ((entry.type === 'hvc1' || entry.type === 'hev1') && get('hvcC')) {
      const c = get('hvcC'), cv = view(c);
      const space = ['', 'A', 'B', 'C'][c[1] >> 6], tier = (c[1] & 32) ? 'H' : 'L';
      let compat = cv.getUint32(2), rev = 0;
      for (let i = 0; i < 32; i++) { rev = (rev << 1) | (compat & 1); compat >>>= 1; }
      const cons = [...c.subarray(6, 12)];
      while (cons.length && cons[cons.length - 1] === 0) cons.pop();
      t.codec = `${entry.type}.${space}${c[1] & 31}.${(rev >>> 0).toString(16).toUpperCase()}.${tier}${c[12]}` +
        cons.map(x => '.' + x.toString(16).toUpperCase()).join('');
      t.description = c.slice();
    } else if (entry.type === 'vp09' && get('vpcC')) {
      const c = get('vpcC');
      const two = x => String(x).padStart(2, '0');
      t.codec = `vp09.${two(c[4])}.${two(c[5])}.${two(c[6] >> 4)}`;
    } else if (entry.type === 'av01' && get('av1C')) {
      const c = get('av1C');
      const depth = (c[2] & 0x40) ? ((c[2] & 0x20) ? 12 : 10) : 8;
      t.codec = `av01.${c[1] >> 5}.${String(c[1] & 31).padStart(2, '0')}${(c[2] & 128) ? 'H' : 'M'}.${String(depth).padStart(2, '0')}`;
      t.description = c.slice();
    } else t.codec = null;
    const pasp = get('pasp');
    t.par = pasp ? (view(pasp).getUint32(0) / view(pasp).getUint32(4)) || 1 : 1;
    const tkhd = child(trak, 'tkhd'), tv = view(tkhd), m = tkhd[0] === 1 ? 52 : 40;
    const deg = Math.atan2(tv.getInt32(m + 4), tv.getInt32(m)) * 180 / Math.PI;
    t.rotation = ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
  } else {
    const ver = ev.getUint16(8);
    t.channels = ev.getUint16(16);
    t.sampleRate = ev.getUint32(24) >>> 16;
    const kidsAt = ver === 1 ? 44 : ver === 2 ? 64 : 28;
    const kids = boxes(e, kidsAt);
    const find = x => {
      let b = kids.find(k => k.type === x);
      if (!b) { const wave = kids.find(k => k.type === 'wave'); if (wave) b = boxes(wave.data).find(k => k.type === x); }
      return b?.data;
    };
    t.codec = null;
    if (entry.type === 'mp4a' && find('esds')) {
      const asc = parseEsds(find('esds'));
      if (asc) {
        let aot = asc[0] >> 3;
        if (aot === 31) aot = 32 + (((asc[0] & 7) << 3) | (asc[1] >> 5));
        t.codec = `mp4a.40.${aot}`;
        t.description = asc;
        const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
        const fi = ((asc[0] & 7) << 1) | (asc[1] >> 7), ch = (asc[1] >> 3) & 15;
        if (rates[fi]) t.sampleRate = rates[fi];
        if (ch > 0 && ch < 8 && aot !== 29) t.channels = ch;
      }
    } else if (entry.type === 'Opus' && find('dOps')) {
      t.codec = 'opus'; t.description = find('dOps').slice(); t.sampleRate = 48000; t.channels = t.description[1];
    }
  }

  // sample tables
  const stsz = child(stbl, 'stsz');
  if (!stsz) return null;
  const sz = view(stsz), fixed = sz.getUint32(4), count = sz.getUint32(8);
  if (count > 4e6) throw new Error('video is too long to index on a phone');
  const sizes = new Uint32Array(count);
  for (let i = 0; i < count; i++) sizes[i] = fixed || sz.getUint32(12 + i * 4);

  const co = child(stbl, 'stco') || child(stbl, 'co64');
  const wide = !child(stbl, 'stco'), cv = view(co);
  const chunks = cv.getUint32(4);
  const stsc = view(child(stbl, 'stsc')), nsc = stsc.getUint32(4);
  const offsets = new Float64Array(count);
  let s = 0;
  for (let i = 0; i < nsc; i++) {
    const first = stsc.getUint32(8 + i * 12), per = stsc.getUint32(12 + i * 12);
    const next = i + 1 < nsc ? stsc.getUint32(8 + (i + 1) * 12) : chunks + 1;
    for (let c = first; c < next && s < count; c++) {
      let off = wide ? Number(cv.getBigUint64(8 + (c - 1) * 8)) : cv.getUint32(8 + (c - 1) * 4);
      for (let k = 0; k < per && s < count; k++) { offsets[s] = off; off += sizes[s]; s++; }
    }
  }

  const dts = new Float64Array(count), durs = new Uint32Array(count), cto = new Int32Array(count);
  const stts = view(child(stbl, 'stts'));
  let i = 0, time = 0;
  for (let k = 0; k < stts.getUint32(4); k++) {
    const num = stts.getUint32(8 + k * 8), delta = stts.getUint32(12 + k * 8);
    for (let j = 0; j < num && i < count; j++, i++) { dts[i] = time; durs[i] = delta; time += delta; }
  }
  const ctts = child(stbl, 'ctts');
  if (ctts) {
    const c = view(ctts); i = 0;
    for (let k = 0; k < c.getUint32(4); k++) {
      const num = c.getUint32(8 + k * 8), off = c.getInt32(12 + k * 8);
      for (let j = 0; j < num && i < count; j++, i++) cto[i] = off;
    }
  }
  const stss = child(stbl, 'stss'), key = new Uint8Array(count);
  if (stss) {
    const k = view(stss);
    for (let j = 0; j < k.getUint32(4); j++) key[k.getUint32(8 + j * 4) - 1] = 1;
  } else key.fill(1);

  Object.assign(t, { count: s, sizes, offsets, dts, durs, cto, key });
  t.pts = n => (t.dts[n] + t.cto[n] - t.mediaTime) / t.timescale + t.emptyOffset;
  t.dtsTime = n => (t.dts[n] - t.mediaTime) / t.timescale + t.emptyOffset;
  return t;
}

function parseEsds(u) {
  let p = 4;
  const header = () => {
    const tag = u[p++]; let len = 0, b;
    do { b = u[p++]; len = (len << 7) | (b & 127); } while (b & 128 && p < u.length);
    return { tag, len };
  };
  if (header().tag !== 3) return null;
  p += 2; const flags = u[p++];
  if (flags & 128) p += 2;
  if (flags & 64) p += 1 + u[p];
  if (flags & 32) p += 2;
  if (header().tag !== 4) return null;
  const oti = u[p]; p += 13;
  if (![0x40, 0x66, 0x67, 0x68].includes(oti)) return null;
  const d = header();
  return d.tag === 5 ? u.slice(p, p + d.len) : null;
}

// Reads samples through a sliding window so huge files are never loaded whole.
export function sampleReader(blob, track, windowSize = 4 * 1024 * 1024) {
  let buf = null, start = 0;
  return async i => {
    const off = track.offsets[i], len = track.sizes[i];
    if (off + len > blob.size) throw new Error('The video file is incomplete or damaged.');
    if (!buf || off < start || off + len > start + buf.length) {
      start = off;
      buf = await readBytes(blob, off, Math.min(blob.size, off + Math.max(len, windowSize)));
    }
    return buf.slice(off - start, off - start + len);
  };
}

/* ---------------- writer ---------------- */

const bytes = (...v) => new Uint8Array(v);
const u16 = n => bytes((n >> 8) & 255, n & 255);
const u32 = n => bytes((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const str = s => new Uint8Array([...s].map(c => c.charCodeAt(0)));
const zero = n => new Uint8Array(n);
function concat(parts) {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function box(type, ...parts) {
  const body = concat(parts);
  return concat([u32(body.length + 8), str(type), body]);
}
const full = (type, ver, flags, ...parts) => box(type, bytes(ver, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255), ...parts);
function table(values) { // fast uint32 array
  const out = new Uint8Array(values.length * 4), v = new DataView(out.buffer);
  values.forEach((x, i) => v.setUint32(i * 4, x >>> 0));
  return out;
}
function runs(values) {
  const r = [];
  for (const x of values) {
    if (r.length && r[r.length - 1][1] === x) r[r.length - 1][0]++;
    else r.push([1, x]);
  }
  return r;
}
const MATRIX = table([0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]);

function descriptor(tag, ...parts) {
  const body = concat(parts), n = body.length;
  return concat([bytes(tag, 0x80 | (n >> 21), 0x80 | ((n >> 14) & 127), 0x80 | ((n >> 7) & 127), n & 127), body]);
}

function videoEntry(v) {
  const kids = [box('avcC', v.description)];
  const cs = v.colorSpace;
  if (cs) {
    const p = { bt709: 1, bt470bg: 5, smpte170m: 6 }[cs.primaries];
    const tr = { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13 }[cs.transfer];
    const m = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6 }[cs.matrix];
    if (p !== undefined && tr !== undefined && m !== undefined)
      kids.push(box('colr', str('nclx'), u16(p), u16(tr), u16(m), bytes(cs.fullRange ? 128 : 0)));
  }
  return box('avc1', zero(6), u16(1), zero(16), u16(v.width), u16(v.height), u32(0x480000), u32(0x480000),
    zero(4), u16(1), zero(32), u16(24), u16(0xffff), ...kids);
}

function audioEntry(a) {
  const head = [zero(6), u16(1), zero(8), u16(a.channels || 2), u16(16), zero(4),
    u32((a.sampleRate > 65535 ? 0 : a.sampleRate) * 65536)];
  if (a.codec === 'opus') return box('Opus', ...head, box('dOps', a.config));
  const esds = full('esds', 0, 0, descriptor(3, u16(1), bytes(0),
    descriptor(4, bytes(0x40, 0x15), zero(3), u32(192000), u32(192000), descriptor(5, a.config)),
    descriptor(6, bytes(2))));
  return box('mp4a', ...head, esds);
}

/**
 * video: {width,height,description,colorSpace,samples:[{data,pts,key}]}  (decode order)
 * audio: {codec,config,channels,sampleRate,timescale,samples:[{data,dur}],skip,delay} or null
 * duration: seconds
 */
export function writeMP4({ video, audio, duration }) {
  const MOVIE = 1000, VS = 90000;
  const tracks = [];
  {
    const pts = video.samples.map(s => Math.round(s.pts * VS));
    const dts = [...pts].sort((a, b) => a - b);
    for (let i = 1; i < dts.length; i++) if (dts[i] <= dts[i - 1]) dts[i] = dts[i - 1] + 1;
    const durs = dts.map((d, i) => i + 1 < dts.length ? dts[i + 1] - d : Math.max(1, Math.round(duration * VS) - d));
    const offs = pts.map((p, i) => p - dts[i]);
    let t = 0;
    tracks.push({
      type: 'vide', timescale: VS, samples: video.samples, durs, offs,
      times: durs.map(d => { const x = t / VS; t += d; return x; }),
      mediaDur: durs.reduce((a, b) => a + b, 0), entry: videoEntry(video),
      edits: [[Math.round(duration * MOVIE), 0]], width: video.width, height: video.height
    });
  }
  if (audio && audio.samples.length) {
    const durs = audio.samples.map(s => s.dur), mediaDur = durs.reduce((a, b) => a + b, 0);
    const skip = Math.round(audio.skip * audio.timescale);
    const playable = Math.min(duration - audio.delay, (mediaDur - skip) / audio.timescale);
    const edits = [];
    if (audio.delay > 0.001) edits.push([Math.round(audio.delay * MOVIE), -1]);
    edits.push([Math.max(1, Math.round(playable * MOVIE)), skip]);
    let t = 0;
    tracks.push({
      type: 'soun', timescale: audio.timescale, samples: audio.samples, durs, mediaDur,
      times: durs.map(d => { const x = t / audio.timescale; t += d; return x; }),
      entry: audioEntry(audio), edits, width: 0, height: 0
    });
  }

  // interleave in half-second chunks
  tracks.forEach(t => { t.chunks = []; t.i = 0; });
  const order = [];
  for (let edge = 0.5; tracks.some(t => t.i < t.samples.length); edge += 0.5) {
    for (const t of tracks) {
      const chunk = { data: [], count: 0, offset: 0 };
      while (t.i < t.samples.length && t.times[t.i] < edge) { chunk.data.push(t.samples[t.i++].data); chunk.count++; }
      if (chunk.count) { t.chunks.push(chunk); order.push(chunk); }
    }
  }

  const ftyp = box('ftyp', str('isom'), u32(512), str('isomiso2avc1mp41'));
  const movieDur = Math.round(duration * MOVIE);
  const moov = () => box('moov',
    full('mvhd', 0, 0, u32(0), u32(0), u32(MOVIE), u32(movieDur), u32(0x10000), u16(0x100), zero(10), MATRIX, zero(24), u32(tracks.length + 1)),
    ...tracks.map((t, n) => {
      const isV = t.type === 'vide';
      const stbl = [
        full('stsd', 0, 0, u32(1), t.entry),
        full('stts', 0, 0, u32(runs(t.durs).length), table(runs(t.durs).flat()))
      ];
      if (isV && t.offs.some(Boolean)) { const r = runs(t.offs); stbl.push(full('ctts', 1, 0, u32(r.length), table(r.flat()))); }
      if (isV) {
        const keys = []; t.samples.forEach((s, i) => s.key && keys.push(i + 1));
        stbl.push(full('stss', 0, 0, u32(keys.length), table(keys)));
      }
      const sc = []; let prev = -1;
      t.chunks.forEach((c, i) => { if (c.count !== prev) { sc.push(i + 1, c.count, 1); prev = c.count; } });
      stbl.push(
        full('stsc', 0, 0, u32(sc.length / 3), table(sc)),
        full('stsz', 0, 0, u32(0), u32(t.samples.length), table(t.samples.map(s => s.data.length))),
        full('stco', 0, 0, u32(t.chunks.length), table(t.chunks.map(c => c.offset))));
      const trackDur = t.edits.reduce((a, e) => a + e[0], 0);
      return box('trak',
        full('tkhd', 0, 3, u32(0), u32(0), u32(n + 1), u32(0), u32(trackDur), zero(8), u16(0), u16(0), u16(isV ? 0 : 0x100), u16(0), MATRIX, u32(t.width * 65536), u32(t.height * 65536)),
        box('edts', full('elst', 0, 0, u32(t.edits.length), ...t.edits.map(([d, m]) => concat([u32(d), u32(m >>> 0), u32(0x10000)])))),
        box('mdia',
          full('mdhd', 0, 0, u32(0), u32(0), u32(t.timescale), u32(t.mediaDur), u16(0x55c4), u16(0)),
          full('hdlr', 0, 0, u32(0), str(t.type), zero(12), str((isV ? 'Video' : 'Audio') + '\0')),
          box('minf',
            isV ? full('vmhd', 0, 1, zero(8)) : full('smhd', 0, 0, zero(4)),
            box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
            box('stbl', ...stbl))));
    }));

  const dataSize = order.reduce((a, c) => a + c.data.reduce((x, d) => x + d.length, 0), 0);
  if (dataSize > 0xfff00000) throw new Error('Output is too large for one file.');
  let offset = ftyp.length + moov().length + 8;
  for (const c of order) { c.offset = offset; for (const d of c.data) offset += d.length; }
  const parts = [ftyp, moov(), u32(dataSize + 8), str('mdat')];
  for (const c of order) parts.push(...c.data);
  return new Blob(parts, { type: 'video/mp4' });
}
