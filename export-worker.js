// Background processing for fast mode.
import { readMP4 } from './mp4.js';
import { exportFast } from './export.js';

onmessage = async ({ data }) => {
  let sent = 0;
  try {
    const info = await readMP4(data.blob);
    const onProgress = value => {
      if (Date.now() - sent > 150 || value >= 1) { sent = Date.now(); postMessage({ type: 'progress', value }); }
    };
    postMessage({ type: 'done', out: await exportFast({ ...data, info, onProgress }) });
  } catch (e) {
    postMessage({ type: 'error', name: e.name, message: e.message });
  }
};
postMessage({ type: 'ready' });
