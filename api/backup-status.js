// GET /api/backup-status -> how far behind the GitHub snapshot is (used by the app to warn).
// Optional ?detail=1 adds lightweight O(1) Redis store metrics (doc count, activity cache size, map bytes).
import { cmd, pipe, K } from '../lib/redis.js';

const ACTIVITY_KEY = '{sb}:activity';

async function loadDetail() {
  const [trackedDocs, activityBytes, mapIds] = await pipe([
    ['ZCARD', K.log],
    ['STRLEN', ACTIVITY_KEY],
    ['SMEMBERS', K.col('maps')]
  ]);
  const ids = Array.isArray(mapIds) ? mapIds.filter(Boolean).sort() : [];
  let mapTotalBytes = 0;
  const byMap = {};
  if (ids.length) {
    // STRLEN is O(1) and returns only integers, chunked to stay well under request limits.
    for (let i = 0; i < ids.length; i += 100) {
      const slice = ids.slice(i, i + 100);
      const lens = await pipe(slice.map(id => ['STRLEN', K.doc('maps/' + id)]));
      slice.forEach((id, j) => {
        const bytes = Number(lens[j] || 0);
        mapTotalBytes += bytes;
        const base = id.split('-')[0] || id;
        const entry = byMap[base] || (byMap[base] = { bytes: 0, chunks: 0 });
        entry.bytes += bytes;
        entry.chunks++;
      });
    }
  }
  return {
    trackedDocs: Number(trackedDocs || 0),
    activityBytes: Number(activityBytes || 0),
    maps: { totalBytes: mapTotalBytes, chunks: ids.length, byMap }
  };
}

export async function GET(req) {
  try {
    const detail = req && req.url ? new URL(req.url).searchParams.get('detail') === '1' : false;
    const [seq, bseq, raw] = await Promise.all([cmd('GET', K.seq), cmd('GET', K.ghSeq), cmd('GET', K.backup)]);
    let last = null; try { last = raw ? JSON.parse(raw) : null; } catch (e) {}
    const pending = String(seq || 0) !== String(bseq || '');
    const age = last && last.at ? Date.now() - last.at : null;
    const healthy = !last ? true : !!last.ok && (!pending || age < 2 * 3600 * 1000);
    const body = { seq: Number(seq || 0), backupSeq: Number(bseq || 0), pending, last, age, healthy };
    if (detail) {
      try { body.store = await loadDetail(); } catch (e) { body.storeError = true; }
    }
    return Response.json(body);
  } catch (e) {
    console.error(e);
    return Response.json({ healthy: false, error: 'backup status unavailable' }, { status: 500 });
  }
}
