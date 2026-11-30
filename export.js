// Two real export engines:
//  fast     - WebCodecs: reads MP4/MOV samples, decodes, redraws, encodes H.264, copies original audio.
//  realtime - MediaRecorder: plays the clip and records it. Used when "fast" can't handle the input.
import { readMP4, sampleReader, writeMP4 } from './mp4.js';
import { drawFrame, keptRanges, totalLength } from './compose.js';

export const MAX_OUTPUT_BYTES = 700e6;
const AUDIO_ESTIMATE = 192000;

export function videoBitrate(w, h, fps = 30) {
  const base = Math.min(40e6, Math.max(3e6, 10e6 * Math.pow((w * h) / 2073600, 0.8)));
  return Math.round(base * (fps > 40 ? 1.4 : 1));
}

async function encoderConfig(w, h, fps) {
  const mbs = Math.ceil(w / 16) * Math.ceil(h / 16), rate = mbs * fps;
  const levels = [[0x1f, 3600, 108000], [0x28, 8192, 245760], [0x2a, 8704, 522240], [0x32, 22080, 589824], [0x33, 36864, 983040], [0x34, 36864, 2073600]];
  const fits = levels.filter(([, fs, mr]) => mbs <= fs && rate <= mr).map(l => l[0]);
  const tries = [...new Set([...fits, 0x33, 0x34])];
  for (const profile of ['6400', '4d00', '4200']) {
    for (const level of tries) {
      const config = {
        codec: `avc1.${profile}${level.toString(16).padStart(2, '0')}`, width: w, height: h,
        framerate: Math.round(fps), bitrate: videoBitrate(w, h, fps), avc: { format: 'avc' }
      };
      try { if ((await VideoEncoder.isConfigSupported(config)).supported) return config; } catch { /* try next */ }
    }
  }
  return null;
}

function decoderConfig(v) {
  const c = { codec: v.codec, codedWidth: v.codedWidth, codedHeight: v.codedHeight };
  if (v.description) c.description = v.description;
  if (Math.abs(v.par - 1) > 0.01) { c.displayAspectWidth = Math.round(v.codedWidth * v.par); c.displayAspectHeight = v.codedHeight; }
  return c;
}

export async function analyze(blob) {
  const no = reason => ({ mode: 'realtime', reason });
  if (!window.VideoDecoder || !window.VideoEncoder || !window.OffscreenCanvas) return no('this browser has no built-in video encoder access (WebCodecs)');
  let info;
  try { info = await readMP4(blob); } catch (e) { return no(e.message); }
  const { video, audio } = info;
  if (!video.codec) return no(`video type "${video.fourcc}" is not supported by the fast engine`);
  try {
    if (!(await VideoDecoder.isConfigSupported(decoderConfig(video))).supported) return no('this phone cannot decode the video directly');
  } catch { return no('this phone cannot decode the video directly'); }
  if (audio && !audio.codec) return no(`audio type "${audio.fourcc}" can't be copied directly`);
  if (!(await encoderConfig(720, 1280, 30))) return no('this browser cannot create H.264 video directly');
  return { mode: 'fast', info };
}

const aborted = () => new DOMException('Export cancelled', 'AbortError');

export async function exportFast({ blob, info, start, duration, look, size, onProgress, signal }) {
  const { video, audio } = info;
  const { w: W, h: H } = size;
  const ranges = keptRanges(start, duration, look.cuts);
  // Joins are moved onto the nearest video frame, so no frame flashes by for a few milliseconds.
  const joins = ranges.flat().filter(t => t > start + 1e-3 && t < start + duration - 1e-3).map(t => ({ t, frame: Infinity }));
  let videoEnd = 0;
  for (let i = 0; i < video.count; i++) {
    const p = video.pts(i);
    videoEnd = Math.max(videoEnd, p + video.durs[i] / video.timescale);
    for (const j of joins) if (Math.abs(p - j.t) < Math.abs(j.frame - j.t)) j.frame = p;
  }
  const snap = t => joins.find(j => j.t === t)?.frame ?? t;
  // the kept parts of the clip; "at" is where each one lands in the output
  let length = 0;
  const parts = ranges
    .map(([a, b]) => [snap(a), Math.min(snap(b), videoEnd)]).filter(([a, b]) => b - a > 0.02)
    .map(([a, b]) => { const part = { a, b, at: length, first: 0 }; length += b - a; return part; });
  if (length <= 0.05) throw new Error('There is no video at that timestamp.');
  for (let i = 0; i < video.count; i++) {
    if (!video.key[i]) continue;
    const p = video.pts(i);
    for (const part of parts) if (p <= part.a + 1e-4) part.first = i;
  }

  let inRange = 0;
  for (const { a, b, first } of parts)
    for (let i = first; i < video.count && video.dtsTime(i) < b + 1; i++) { const p = video.pts(i); if (p >= a && p < b) inRange++; }
  const sourceFps = inRange / length || 30;
  const fps = Math.min(60, Math.max(1, sourceFps));
  const config = await encoderConfig(W, H, fps);
  if (!config) throw new Error(`This phone's encoder can't create ${W}×${H} video. Choose a lower quality.`);
  if ((config.bitrate + AUDIO_ESTIMATE) / 8 * length > MAX_OUTPUT_BYTES) throw new Error('This clip would be too large for phone memory. Use a shorter duration or lower quality.');

  const canvas = new OffscreenCanvas(W, H), ctx = canvas.getContext('2d', { alpha: false });
  let rotated = null, rctx = null;
  const chunks = [];
  let description = null, colorSpace = null, failure = null, lastOut = -1, frames = 0, activity = Date.now();
  let wake = () => {};
  const fail = e => { failure ||= e; wake(); };

  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const d = meta?.decoderConfig;
      if (d?.description) description = new Uint8Array(ArrayBuffer.isView(d.description) ? d.description.buffer.slice(d.description.byteOffset, d.description.byteOffset + d.description.byteLength) : d.description.slice(0));
      if (d?.colorSpace) colorSpace = d.colorSpace;
      const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data);
      chunks.push({ data, pts: chunk.timestamp / 1e6, key: chunk.type === 'key' });
      activity = Date.now(); wake();
    },
    error: e => fail(new Error('Video encoding failed: ' + e.message))
  });
  encoder.addEventListener?.('dequeue', () => wake());

  let nextKey = 0, nextSlot = 0, held = null;
  let part = parts[0], partStarted = false;
  // outTs: time in the finished clip. clipTime: time from the clip start, used for text and zooms.
  const emit = (frame, outTs, clipTime, frameDur) => {
    let src = frame, sw = frame.displayWidth, sh = frame.displayHeight;
    if (video.rotation) {
      const turn = video.rotation % 180 !== 0, rw = turn ? sh : sw, rh = turn ? sw : sh;
      if (!rotated) { rotated = new OffscreenCanvas(rw, rh); rctx = rotated.getContext('2d', { alpha: false }); }
      rctx.setTransform(1, 0, 0, 1, rw / 2, rh / 2);
      rctx.rotate(video.rotation * Math.PI / 180);
      rctx.drawImage(frame, -sw / 2, -sh / 2, sw, sh);
      src = rotated; sw = rw; sh = rh;
    }
    drawFrame(ctx, src, sw, sh, W, H, look, clipTime);
    const out = new VideoFrame(canvas, { timestamp: Math.round(outTs * 1e6), duration: Math.round(frameDur * 1e6) });
    const keyFrame = !partStarted || outTs >= nextKey - 1e-4;
    if (keyFrame) nextKey = outTs + 2;
    encoder.encode(out, { keyFrame });
    out.close();
    lastOut = outTs; frames++;
    onProgress(Math.min(0.97, outTs / length));
  };

  const decoder = new VideoDecoder({
    output: frame => {
      try {
        activity = Date.now();
        const ts = frame.timestamp / 1e6, dur = (frame.duration || 33333) / 1e6;
        if (ts + dur > part.a + 5e-4 && ts < part.b - 5e-4) {
          const outTs = lastOut < 0 ? 0 : partStarted ? part.at + ts - part.a : part.at;
          const clipTime = (partStarted ? ts : part.a) - start;
          // cap very high frame rates at 60 fps
          if (outTs > lastOut && (sourceFps <= 61 || !partStarted || outTs >= nextSlot - 1e-3)) {
            emit(frame, outTs, clipTime, Math.min(dur, part.b - ts));
            partStarted = true;
            nextSlot = Math.max(nextSlot + 1 / 60, outTs);
          }
        }
      } catch (e) { fail(e); }
      finally { frame.close(); wake(); }
    },
    error: e => fail(new Error('Video decoding failed: ' + e.message))
  });
  decoder.addEventListener?.('dequeue', () => wake());

  const onAbort = () => fail(aborted());
  signal?.addEventListener('abort', onAbort);
  const pause = () => new Promise(r => { const t = setTimeout(r, 30); wake = () => { clearTimeout(t); r(); }; });
  // never let a stuck codec hang the app
  const guard = promise => new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (failure) { clearInterval(timer); reject(failure); }
      else if (Date.now() - activity > 30000) { clearInterval(timer); reject(new Error('The video processor stopped responding.')); }
    }, 100);
    promise.then(v => { clearInterval(timer); failure ? reject(failure) : resolve(v); }, e => { clearInterval(timer); reject(failure || e); });
  });

  try {
    if (signal?.aborted) throw aborted();
    encoder.configure(config);
    decoder.configure(decoderConfig(video));
    const read = sampleReader(blob, video);
    // each kept part is decoded on its own, from the key frame before it
    for (const next of parts) {
      part = next; partStarted = false;
      for (let i = part.first; i < video.count; i++) {
        if (video.dtsTime(i) >= part.b + 0.5) break;
        while (!failure && (decoder.decodeQueueSize > 8 || encoder.encodeQueueSize > 6)) {
          if (Date.now() - activity > 30000) throw new Error('The video processor stopped responding.');
          await pause();
        }
        if (failure) throw failure;
        const data = await read(i);
        decoder.decode(new EncodedVideoChunk({
          type: video.key[i] ? 'key' : 'delta', timestamp: Math.round(video.pts(i) * 1e6),
          duration: Math.round(video.durs[i] / video.timescale * 1e6), data
        }));
      }
      activity = Date.now();
      await guard(decoder.flush());
    }
    activity = Date.now();
    await guard(encoder.flush());
    if (!frames || !chunks.length || !description) throw new Error('No video frames were produced for this range.');

    let outAudio = null;
    if (audio && !look.mute) {
      // Original audio packets are copied. With removed parts, whole packets are joined so that
      // sound stays within about one hundredth of a second of the picture at every join.
      const dur = i => audio.durs[i] / audio.timescale;
      const readA = sampleReader(blob, audio, 1024 * 1024), samples = [];
      let i = 0, pos = null, skip = 0, delay = 0; // pos: output time where the next packet will start
      const take = async () => {
        if (signal?.aborted) throw aborted();
        samples.push({ data: await readA(i), dur: audio.durs[i] });
        pos += dur(i); i++;
      };
      for (const { a, b, at } of parts) {
        if (pos === null) {
          let n = 0;
          while (n < audio.count && audio.pts(n) + dur(n) <= a) n++;
          if (n >= audio.count || audio.pts(n) >= b) continue;
          if (n > 0) n--; // one packet of pre-roll so the first sound decodes cleanly
          const from = audio.pts(n);
          skip = Math.max(0, a - from); delay = at + Math.max(0, from - a);
          i = n; pos = delay - skip;
          while (i < audio.count && (parts.length === 1 ? audio.pts(i) < b : pos + dur(i) / 2 < at + b - a)) await take();
        } else {
          const want = a + (pos - at);
          while (i < audio.count && audio.pts(i) + dur(i) / 2 < want) i++;
          while (i < audio.count && pos + dur(i) / 2 < at + b - a) await take();
        }
      }
      if (samples.length) outAudio = {
        codec: audio.codec === 'opus' ? 'opus' : 'aac', config: audio.description, channels: audio.channels,
        sampleRate: audio.sampleRate, timescale: audio.timescale, samples, skip, delay
      };
    }
    if (signal?.aborted) throw aborted();
    const out = writeMP4({ video: { width: W, height: H, description, colorSpace, samples: chunks }, audio: outAudio, duration: length });
    onProgress(1);
    return { blob: out, ext: 'mp4', duration: length, hasAudio: !!outAudio, engine: 'fast' };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (decoder.state !== 'closed') decoder.close();
    if (encoder.state !== 'closed') encoder.close();
  }
}

/* Runs the fast engine in a background worker so the screen stays responsive.
   If a worker can't be started, it runs here instead. */
export function exportInBackground(args) {
  const { onProgress, signal, info, ...job } = args;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted());
    let worker, ready = false, timer;
    const end = () => { clearTimeout(timer); worker?.terminate(); signal?.removeEventListener('abort', cancel); };
    const cancel = () => { end(); reject(aborted()); };
    const here = () => { end(); exportFast(args).then(out => resolve({ ...out, background: false }), reject); };
    const watch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { end(); reject(new Error('The video processor stopped responding.')); }, 90000);
    };
    try { worker = new Worker(new URL('./export-worker.js', import.meta.url), { type: 'module' }); } catch { return here(); }
    signal?.addEventListener('abort', cancel);
    timer = setTimeout(here, 10000);
    worker.onerror = e => {
      e.preventDefault();
      if (!ready) return here();
      end(); reject(new Error('The video processor crashed. Try a shorter clip or 720p.'));
    };
    worker.onmessage = ({ data }) => {
      if (data.type === 'ready') { ready = true; watch(); worker.postMessage(job); }
      else if (data.type === 'progress') { watch(); onProgress(data.value); }
      else if (data.type === 'done') { end(); resolve({ ...data.out, background: true }); }
      else { end(); const e = new Error(data.message); if (data.name === 'RangeError') e.name = data.name; reject(e); }
    };
  });
}

/* ---------------- real-time engine ---------------- */

const MIMES = [
  'video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'
];

const once = (el, ev, ms = 20000) => new Promise((resolve, reject) => {
  const done = (fn, v) => { clearTimeout(t); el.removeEventListener(ev, ok); el.removeEventListener('error', bad); fn(v); };
  const ok = () => done(resolve), bad = () => done(reject, new Error('The browser could not read this video.'));
  const t = setTimeout(() => done(reject, new Error('Timed out while reading the video.')), ms);
  el.addEventListener(ev, ok); el.addEventListener('error', bad);
});

const clamp01 = v => Math.max(0, Math.min(0.99, v));

// audioContext must be created inside the user's tap
export async function exportRealtime({ url, start, duration, look, size, onProgress, signal, audioContext }) {
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) throw new Error('This browser cannot record video. Update Chrome and try again.');
  const mimeType = MIMES.find(m => MediaRecorder.isTypeSupported(m));
  if (!mimeType) throw new Error('This browser has no supported recording format.');
  const { w: W, h: H } = size;
  if ((videoBitrate(W, H) + AUDIO_ESTIMATE) / 8 * duration > MAX_OUTPUT_BYTES) throw new Error('This clip would be too large for phone memory. Use a shorter duration or lower quality.');

  const video = document.createElement('video');
  video.playsInline = true; video.preload = 'auto';
  video.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0.01;pointer-events:none;left:0;bottom:0';
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { alpha: false });
  let recorder, stream, node;
  try {
    if (!audioContext) throw new Error('Audio could not be prepared, so the export was stopped.');
    document.body.append(video);
    const ready = once(video, 'loadeddata');
    video.src = url;
    await ready;
    const ranges = keptRanges(start, duration, look.cuts);
    if (!ranges.length) throw new Error('There is no video at that timestamp.');
    const total = totalLength(ranges), from = ranges[0][0];
    if (Math.abs(video.currentTime - from) > 0.001) { const s = once(video, 'seeked'); video.currentTime = from; await s; }
    node = audioContext.createMediaElementSource(video);
    const dest = audioContext.createMediaStreamDestination();
    node.connect(dest); // goes to the recording only, not the speaker (playback needs it even when muted)
    await audioContext.resume();
    const draw = () => drawFrame(ctx, video, video.videoWidth, video.videoHeight, W, H, look, Math.max(0, video.currentTime - start));
    draw();
    stream = canvas.captureStream(30);
    if (!look.mute) dest.stream.getAudioTracks().forEach(t => stream.addTrack(t));
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: videoBitrate(W, H), audioBitsPerSecond: AUDIO_ESTIMATE });
    const parts = [];
    recorder.ondataavailable = e => e.data.size && parts.push(e.data);

    let recorded = 0;
    await new Promise((resolve, reject) => {
      let raf, since = 0, lastTime = video.currentTime, moved = performance.now();
      let n = 0, done = 0, jumping = false, onSeeked = null; // which kept part is playing
      const mark = () => { if (since) { recorded += performance.now() - since; since = 0; } };
      const cleanup = () => {
        cancelAnimationFrame(raf); clearInterval(watch);
        document.removeEventListener('visibilitychange', hidden); signal?.removeEventListener('abort', cancel);
        video.onwaiting = video.onplaying = null;
        if (onSeeked) video.removeEventListener('seeked', onSeeked);
      };
      // skip a removed part: pause the recording, seek, then carry on
      const jump = () => {
        jumping = true; mark();
        if (recorder.state === 'recording') recorder.pause();
        video.pause();
        done += ranges[n][1] - ranges[n][0]; n++;
        onSeeked = () => { onSeeked = null; jumping = false; moved = performance.now(); draw(); video.play().catch(quit); };
        video.addEventListener('seeked', onSeeked, { once: true });
        video.currentTime = ranges[n][0];
      };
      const stop = () => { cleanup(); mark(); video.pause(); recorder.onstop = resolve; recorder.stop(); };
      const quit = e => { cleanup(); video.pause(); if (recorder.state !== 'inactive') recorder.stop(); reject(e); };
      const hidden = () => document.hidden && quit(new Error('Real-time export stopped because the app went to the background. Keep ClipRush open and the screen on, then try again.'));
      const cancel = () => quit(aborted());
      const watch = setInterval(() => {
        if (video.currentTime !== lastTime) { lastTime = video.currentTime; moved = performance.now(); }
        else if (performance.now() - moved > 15000) quit(new Error('Playback stalled during export.'));
        if (jumping) return;
        if (n < ranges.length - 1) { if (video.currentTime >= ranges[n][1]) jump(); }
        else if (video.currentTime >= ranges[n][1] || video.ended) stop();
      }, 15);
      let drawn = 0;
      const tick = (now = performance.now()) => {
        // the recording is 30 fps, so drawing more often only wastes phone power
        if (!jumping && now - drawn >= 31) { drawn = now; draw(); onProgress(clamp01((done + video.currentTime - ranges[n][0]) / total)); }
        raf = requestAnimationFrame(tick);
      };
      document.addEventListener('visibilitychange', hidden);
      signal?.addEventListener('abort', cancel);
      if (signal?.aborted) return cancel();
      video.onplaying = () => {
        if (recorder.state === 'inactive') { recorder.start(1000); tick(); }
        else if (recorder.state === 'paused') recorder.resume();
        since = performance.now();
      };
      video.onwaiting = () => { if (recorder.state === 'recording') { recorder.pause(); mark(); } };
      video.play().catch(quit);
    });
    if (!parts.length) throw new Error('Nothing was recorded.');
    const ext = mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';
    let out = new Blob(parts, { type: mimeType.split(';')[0] });
    if (ext === 'webm') out = await addWebmDuration(out, recorded);
    onProgress(1);
    return { blob: out, ext, duration: recorded / 1000, hasAudio: look.mute ? false : null, engine: 'realtime' };
  } finally {
    stream?.getTracks().forEach(t => t.stop());
    node?.disconnect();
    video.pause(); video.removeAttribute('src'); video.load(); video.remove();
  }
}

// Chrome's recorder omits the WebM duration, which breaks seeking bars. Add it.
async function addWebmDuration(blob, ms) {
  const head = new Uint8Array(await blob.slice(0, 4096).arrayBuffer());
  const find = (a, from = 0) => { for (let i = from; i < head.length - a.length; i++) if (a.every((x, k) => head[i + k] === x)) return i; return -1; };
  const info = find([0x15, 0x49, 0xa9, 0x66]);
  if (info < 0) return blob;
  const p = info + 4;
  let len = 1; while (len <= 8 && !(head[p] & (0x80 >> (len - 1)))) len++;
  if (len > 8) return blob;
  let n = head[p] & (0xff >> len);
  for (let i = 1; i < len; i++) n = n * 256 + head[p + i];
  const body = head.slice(p + len, p + len + n);
  if (body.length !== n || find([0x44, 0x89], p + len) >= 0 && find([0x44, 0x89], p + len) < p + len + n) return blob;
  const dur = new Uint8Array(11); dur.set([0x44, 0x89, 0x88]);
  new DataView(dur.buffer).setFloat64(3, ms); // timecode scale is 1 ms
  const size = new Uint8Array(8); let total = n + dur.length;
  for (let i = 7; i > 0; i--) { size[i] = total % 256; total = Math.floor(total / 256); }
  size[0] = 0x01;
  return new Blob([head.slice(0, p), size, body, dur, blob.slice(p + len + n)], { type: blob.type });
}
