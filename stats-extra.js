/* Project Stats v2 analytics:
   - World-vs-World section parity matrix (auto-matches canonical sections across any number of books)
   - Multi-word proper noun / entity extraction (with page spread)
   - Implicit cross-page mention graph (hubs, orphans, cross-world links)
   - Writing style & signature vocabulary (MATTR lexical richness, Flesch-Kincaid grade, weighted log-odds)
   - In-universe military arsenal stats & real-world power comparison (lazy-loaded from /world-map/{lands,arsenal}.js)
   - Store & backup health (page JSON sizes, image storage mix, Redis map footprint, /api/backup-status?detail=1)

   Zero dependencies; exposes pure helpers on window.StatsExtra for testing and reuse. */
(() => {
const NMI = 1.852;
const MAX_DOC_BYTES = 1_000_000;
const UPSTASH_LIMIT = 10_000_000;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => Math.round(n).toLocaleString();
const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
const fmtBytes = b => {
  if (!(b > 0)) return '0 B';
  if (b >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(b >= 10 * 1024 * 1024 ? 1 : 2) + ' MB';
  if (b >= 1024) return (b / 1024).toFixed(b >= 100 * 1024 ? 0 : 1) + ' KB';
  return Math.round(b) + ' B';
};
const utf8Bytes = str => {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str).length;
  if (typeof Buffer !== 'undefined') return Buffer.byteLength(str, 'utf8');
  return str.length;
};
const timeAgo = ms => {
  if (!(ms >= 0)) return '—';
  const s = Math.floor(ms / 1000);
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ago';
  const h = Math.floor(m / 60);
  if (h < 48) return h + 'h ago';
  return Math.floor(h / 24) + 'd ago';
};
const weaponKm = w => w ? (w.nmi ? w.nmi * NMI : w.r || 0) : 0;

const STOP = new Set('a an the and or but if then else of to in on at by for with from as is are was were be been being it its this that these those there their they them he she his her we our you your i me my not no yes do does did done so such than too very can could will would shall should may might must have has had having into over under about after before between through during above below up down out off again further once here when where why how all any both each few more most other some own same just also only per via vs etc which who whom whose what while until because nor s t one two three four five six seven eight nine ten new used use including include includes like many much well also still even back make made take took come came see saw get got give gave part high low long large small early late major total first second third within without among around towards across whether every either neither rather almost always never often usually nearly mostly closely roughly approximately person people right'.split(' '));

const ENTITY_CONN = new Set(['of', 'the', 'and', 'for', 'in', 'de', 'del', 'la', 'al', 'on', 'to', '&']);
const ENTITY_SKIP_SINGLE = new Set((
  'january february march april may june july august september october november december ' +
  'monday tuesday wednesday thursday friday saturday sunday ' +
  'class million billion bln mln trillion tln circa seats fighter fighters total type block mark ' +
  'units unit squadron battalion aircraft frigates frigate destroyers destroyer submarines submarine carriers carrier corvettes corvette cruisers cruiser present former current active inactive planned retired ' +
  'notes note details party term summary overview table figure section chapter status source ' +
  'article bill minister cabinet president vice chairman director member members speaker ' +
  'population economy military government defense defence budget fleet force command navy army air ' +
  'national major global international strategic modern domestic foreign local regional federal ' +
  'royal republic state states province provinces city cities island islands sea ocean north south east west ' +
  'gdp usd eur gbp jpy mw gw kw twh mwh kwh km nmi nm sq mi kg kt mph fps utc gmt pdf url html css api csv json ' +
  'etc vs no id tbd tba todo am pm ad bc bce ce ii iii iv vi vii viii ix xi xii ' +
  'aesa vls sam asw ashm ew isr uav uuv usv xluuv lpd ddg ffg ssn ssbn cv cvn icbm slbm lacm aam arm hgv bmd ' +
  'sar cod aew awacs sead cca catobar emcat pwr leu heu itar mda cms hq ' +
  'however although therefore furthermore meanwhile moreover despite during within across while since until because ' +
  'unlike instead beyond beneath alongside throughout whereas nevertheless consequently additionally specifically notably primarily largely'
).split(' '));

const ENTITY_TRIM_EDGE = new Set(['class', 'type', 'mark', 'block', 'article', 'section', 'chapter', 'table', 'figure', 'total', 'major', 'top', 'former', 'current', 'present', 'active']);

const ENTITY_SKIP_PHRASE = new Set([
  'world war', 'cold war', 'air force', 'special forces', 'active duty', 'prime minister',
  'chief of staff', 'armed forces', 'defense budget', 'defence budget', 'gdp per capita',
  'fiscal year', 'gross domestic product', 'ballistic missile', 'cruise missile',
  'air defense', 'air defence', 'electronic warfare', 'surface to air', 'anti ship',
  'key features', 'strategic mandate', 'force structure', 'national identity',
  'economy and industry', 'governance and politics', 'military power', 'decade snapshots',
  'class frigates', 'class destroyers', 'class submarines', 'class carriers', 'class corvettes'
]);

const GENERIC_TITLES = new Set([
  'community', 'setting', 'general', 'overview', 'summary', 'notes', 'timeline', 'historical timeline',
  'trade profile', 'major corporations', 'national transport and logistics', 'wildlife and ecology',
  'domestic policy and welfare', 'civics and judiciary', 'technology and innovation',
  'national honors and global recognition', 'military manpower and personnel',
  'command and force structure', 'military facilities and deployments', 'world crisis management',
  'population drivers and immigration history', 'refits upgrades and indigenous systems'
]);

const STYLE = `
.se-ptbl-wrap{overflow-x:auto;margin-top:8px}
.se-ptbl{width:100%;border-collapse:separate;border-spacing:4px;font-size:13.5px}
.se-ptbl th{text-align:left;padding:6px 8px;font-weight:600;color:var(--ink);white-space:nowrap}
.se-ptbl th.se-wcol{text-align:center;min-width:86px}
.se-ptbl th.se-wcol i{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:6px;vertical-align:middle}
.se-ptbl th.se-hi,.se-ptbl td.se-hi{box-shadow:inset 0 0 0 1.5px var(--w,var(--acc))}
.se-ptbl td.se-sec{font-weight:500;padding:8px 8px;color:var(--ink);min-width:130px;line-height:1.3}
.se-ptbl td.se-sec small{display:block;font-size:11.5px;color:var(--mute);font-weight:400}
.se-ptbl td.se-cell{border-radius:8px;padding:7px 8px;text-align:center;vertical-align:middle;background:var(--card);transition:transform .1s}
.se-ptbl td.se-cell[data-go]{cursor:pointer}
.se-ptbl td.se-cell[data-go]:hover{outline:1.5px solid var(--w,var(--acc))}
.se-ptbl td.se-cell b{display:block;font:650 17px/1.1 Newsreader,Georgia,serif;color:var(--ink);font-variant-numeric:tabular-nums}
.se-ptbl td.se-cell small{display:block;font-size:11px;color:var(--mute);margin-top:2px;white-space:nowrap}
.se-ptbl td.se-miss{color:var(--mute);opacity:.55;font-size:14px}
.se-ent-meta{color:var(--mute);font-size:11.5px;margin-left:6px;flex:none}
.se-stylegrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,250px),1fr));gap:14px;margin-top:10px}
.se-scard{border:1px solid var(--line);border-top:3px solid var(--w);border-radius:12px;padding:13px 15px;background:var(--bg);display:flex;flex-direction:column;gap:10px}
.se-scard-top{display:flex;align-items:center;gap:8px}
.se-scard-top i{width:9px;height:9px;border-radius:50%;background:var(--w);flex:none}
.se-scard-top h3{margin:0;font:650 19px/1.15 Newsreader,Georgia,serif;flex:1}
.se-snums{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.se-snums div{background:var(--card);border-radius:8px;padding:8px 9px;display:flex;flex-direction:column;gap:1px}
.se-snums b{font:650 18px/1.1 Newsreader,Georgia,serif;font-variant-numeric:tabular-nums}
.se-snums span{font-size:11.5px;color:var(--ink)}
.se-snums small{font-size:10.5px;color:var(--mute)}
.se-siglbl{font-size:11.5px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--mute);margin-bottom:4px}
.se-sigs{display:flex;flex-wrap:wrap;gap:5px}
.se-sigs span{font-size:12.5px;padding:2px 8px;border-radius:999px;background:color-mix(in srgb,var(--w) 13%,var(--card));color:var(--ink);border:1px solid color-mix(in srgb,var(--w) 24%,transparent)}
.se-graph-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:0 0 18px}
@media(max-width:720px){.se-graph-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}
.se-gkpi{background:var(--card);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:2px}
.se-gkpi b{font:650 21px/1.1 Newsreader,Georgia,serif;font-variant-numeric:tabular-nums}
.se-gkpi span{font-size:12.5px;color:var(--ink)}
.se-gkpi small{font-size:11px;color:var(--mute)}
.se-cross{margin-top:16px;padding-top:14px;border-top:1px solid var(--line)}
.se-cross h3{font:650 18px/1.2 Newsreader,Georgia,serif;margin:0 0 6px}
.se-crosslist{display:flex;flex-wrap:wrap;gap:6px}
.se-crosschip{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);border-radius:8px;padding:5px 9px;background:var(--bg);font-size:12.5px;cursor:pointer}
.se-crosschip:hover{border-color:var(--acc)}
.se-crosschip i{width:7px;height:7px;border-radius:50%;flex:none}
.se-crosschip small{color:var(--mute)}
.se-ahead{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:10px}
.se-ahead .stn{margin:0;max-width:64ch}
.se-tabs{display:inline-flex;border:1px solid var(--line);border-radius:9px;padding:2px;gap:2px;flex:none}
.se-tabs button{border:0;background:none;border-radius:7px;padding:5px 10px;font-size:13px;font-weight:600;color:var(--mute);cursor:pointer;white-space:nowrap}
.se-tabs button[aria-pressed=true]{background:var(--accsoft);color:var(--acc)}
.se-acards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:14px;margin-bottom:16px}
.se-acard{border:1px solid var(--line);border-top:3px solid var(--w);border-radius:12px;padding:13px 15px}
.se-acard-head{display:flex;align-items:center;gap:8px;margin-bottom:10px}
.se-acard-head i{width:9px;height:9px;border-radius:50%;background:var(--w)}
.se-acard-head h3{margin:0;font:650 19px/1.15 Newsreader,Georgia,serif;flex:1}
.se-acard-head span{font-size:12px;color:var(--mute);font-weight:600}
.se-akpis{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:10px}
.se-akpis div{background:var(--card);border-radius:8px;padding:8px 10px}
.se-akpis b{display:block;font:650 18px/1.1 Newsreader,Georgia,serif;font-variant-numeric:tabular-nums}
.se-akpis span{font-size:11.5px;color:var(--mute)}
.se-dombar{display:flex;height:8px;border-radius:999px;overflow:hidden;background:var(--card);margin:6px 0}
.se-dombar i{display:block;height:100%}
.se-domleg{display:flex;flex-wrap:wrap;gap:6px 12px;font-size:12px;color:var(--mute)}
.se-domleg span{display:inline-flex;align-items:center;gap:5px}
.se-domleg i{width:8px;height:8px;border-radius:50%}
.se-unarmed{font-size:13px;color:var(--mute);margin:8px 0 0}
.se-badge{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;padding:3px 9px;border-radius:999px}
.se-badge i{width:8px;height:8px;border-radius:50%}
.se-badge.ok{background:color-mix(in srgb,#2f9e44 15%,var(--bg));color:#2f9e44}.se-badge.ok i{background:#2f9e44}
.se-badge.warn{background:color-mix(in srgb,#d9480f 15%,var(--bg));color:#d9480f}.se-badge.warn i{background:#d9480f}
.se-badge.bad{background:color-mix(in srgb,var(--acc) 16%,var(--bg));color:var(--acc)}.se-badge.bad i{background:var(--acc)}
.se-badge.off{background:var(--card);color:var(--mute)}.se-badge.off i{background:var(--mute)}
.se-meter{height:8px;border-radius:999px;background:var(--card);overflow:hidden;margin:8px 0 4px}
.se-meter i{display:block;height:100%;border-radius:999px;background:var(--acc)}
.se-hlgrid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:12px 0 16px}
@media(max-width:720px){.se-hlgrid{grid-template-columns:repeat(2,minmax(0,1fr))}}
.se-hhead{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:6px}
.se-hhead h2{margin:0}
`;

function injectCss() {
  if (typeof document === 'undefined' || document.getElementById('se-css')) return;
  const s = document.createElement('style');
  s.id = 'se-css';
  s.textContent = STYLE;
  document.head.appendChild(s);
}

/* ============================================================================
   1. WORLD-VS-WORLD SECTION PARITY MATRIX
   ============================================================================ */
function normSectionKey(sectionName, worldName) {
  const s = String(sectionName || '').trim();
  const w = String(worldName || '').trim();
  if (!s) return '__standalone__';
  const clean = t => t.toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’\-–—:,/()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cs = clean(s), cw = clean(w);
  if (cw && (cs === cw || cs === 'the ' + cw || cs === cw + ' overview')) return '__overview__';
  return cs;
}

function sectionParity(allWorlds) {
  const rowsMap = new Map();
  for (const w of allWorlds) {
    for (const p of w.pages) {
      const rawSec = p.section || null;
      const key = rawSec ? normSectionKey(rawSec, w.name) : '__standalone__';
      let row = rowsMap.get(key);
      if (!row) {
        row = {
          key,
          label: key === '__overview__' ? 'World overview' : key === '__standalone__' ? 'Standalone pages' : rawSec,
          labels: {},
          byWorld: {},
          totalWords: 0,
          worldCount: 0
        };
        rowsMap.set(key, row);
      }
      if (rawSec && key !== '__overview__' && key !== '__standalone__') {
        row.labels[rawSec] = (row.labels[rawSec] || 0) + 1;
      }
      let cell = row.byWorld[w.id];
      if (!cell) {
        cell = { words: 0, pages: 0, tables: 0, images: 0, firstPageId: p.id };
        row.byWorld[w.id] = cell;
        row.worldCount++;
      }
      const pw = (p.a && p.a.words ? p.a.words.length : 0);
      cell.words += pw;
      cell.pages++;
      cell.tables += (p.a && p.a.tables) || 0;
      cell.images += (p.a && p.a.imgs ? p.a.imgs.length : 0);
      row.totalWords += pw;
    }
  }
  const rows = [...rowsMap.values()].map(r => {
    if (r.key !== '__overview__' && r.key !== '__standalone__') {
      const best = Object.entries(r.labels).sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0];
      if (best) r.label = best[0];
    }
    return r;
  });
  rows.sort((a, b) => {
    if (a.key === '__overview__') return -1;
    if (b.key === '__overview__') return 1;
    if (a.key === '__standalone__') return 1;
    if (b.key === '__standalone__') return -1;
    return b.worldCount - a.worldCount || b.totalWords - a.totalWords;
  });
  const sharedRows = rows.filter(r => r.worldCount >= 2 && r.key !== '__standalone__');
  const coverage = allWorlds.map(w => ({
    w,
    covered: sharedRows.filter(r => r.byWorld[w.id] && r.byWorld[w.id].words > 0).length,
    total: sharedRows.length
  }));
  return { rows, sharedCount: sharedRows.length, coverage };
}

function renderSectionParity(allWorlds, focusWorldId) {
  if (allWorlds.length < 2) return '';
  const data = sectionParity(allWorlds);
  if (!data.rows.length) return '';
  const covText = data.sharedCount
    ? `Blueprint coverage across ${data.sharedCount} shared section${data.sharedCount === 1 ? '' : 's'}: ` +
      data.coverage.map(c => `<b>${esc(c.w.name)}</b> ${c.covered}/${c.total}`).join(' · ') + '.'
    : 'Compare how each world organizes its sections side by side.';
  let h = `<section class="stc"><h2>Section parity across worlds</h2><p class="stn">Matching sections compared side by side across every scrapbook. ${covText} Tap any filled cell to jump into that section.</p>`;
  h += `<div class="se-ptbl-wrap"><table class="se-ptbl"><thead><tr><th>Section</th>`;
  for (const w of allWorlds) {
    const hi = focusWorldId && focusWorldId !== 'all' && focusWorldId === w.id;
    h += `<th class="se-wcol${hi ? ' se-hi' : ''}" style="--w:${w.accent}"><i style="background:${w.accent}"></i>${esc(w.name)}</th>`;
  }
  h += `</tr></thead><tbody>`;
  for (const r of data.rows) {
    const rowMax = Math.max(1, ...allWorlds.map(w => (r.byWorld[w.id] && r.byWorld[w.id].words) || 0));
    h += `<tr><td class="se-sec">${esc(r.label)}<small>${r.worldCount} of ${allWorlds.length} world${allWorlds.length === 1 ? '' : 's'}</small></td>`;
    for (const w of allWorlds) {
      const c = r.byWorld[w.id];
      const hi = focusWorldId && focusWorldId !== 'all' && focusWorldId === w.id;
      if (!c) {
        h += `<td class="se-cell se-miss${hi ? ' se-hi' : ''}" style="--w:${w.accent}" title="${esc(w.name)} does not have a ${esc(r.label)} section yet">—</td>`;
      } else {
        const mix = c.words > 0 ? Math.round(12 + 38 * (c.words / rowMax)) : 6;
        const bg = `color-mix(in srgb,${w.accent} ${mix}%,var(--card))`;
        const bits = [`${c.pages} pg`];
        if (c.tables) bits.push(`${c.tables} tbl`);
        if (c.images) bits.push(`${c.images} img`);
        const tip = `${w.name} › ${r.label}: ${fmt(c.words)} words across ${c.pages} page${c.pages === 1 ? '' : 's'}${c.tables ? ', ' + c.tables + ' tables' : ''}${c.images ? ', ' + c.images + ' images' : ''}`;
        h += `<td class="se-cell${hi ? ' se-hi' : ''}" style="--w:${w.accent};background:${bg}" data-go="${esc(w.id + '|' + c.firstPageId)}" role="button" tabindex="0" title="${esc(tip)}"><b>${fmt(c.words)}</b><small>${esc(bits.join(' · '))}</small></td>`;
      }
    }
    h += `</tr>`;
  }
  h += `</tbody></table></div></section>`;
  return h;
}

/* ============================================================================
   2. MULTI-WORD ENTITY / PROPER NOUN EXTRACTION
   ============================================================================ */
function extractEntities(pages, limit = 18) {
  const lowerSeen = Object.create(null);
  const TOKEN_RE = /[A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9'’\-]*/g;
  // Pass 1: count lowercase occurrences across corpus so ordinary capitalized sentence-starters are rejected
  for (const p of pages) {
    for (const line of (p.a && p.a.lines) || []) {
      for (const m of line.matchAll(TOKEN_RE)) {
        const raw = m[0].replace(/[-’']+$/, '').replace(/[’']s$/, '');
        if (/^[a-zà-ÿ]/.test(raw)) {
          const low = raw.toLowerCase();
          lowerSeen[low] = (lowerSeen[low] || 0) + 1;
        }
      }
    }
  }

  const isCapWord = t => /^[A-ZÀ-Ý][a-zà-ÿ]{1,}(?:-[A-Za-zÀ-ÿ0-9]+)*$/.test(t);
  const isCodeOrAcronym = t => (
    /^[A-Z]{2,6}(?:-\d+[A-Za-z0-9]*)?$/.test(t) ||
    /^[A-Z]{1,4}-\d+[A-Za-z0-9]*$/.test(t) ||
    /^[A-Z][a-z]+-[A-Z][A-Za-z0-9]*$/.test(t)
  );
  const isEntityToken = t => isCapWord(t) || isCodeOrAcronym(t);

  const map = new Map();
  const addHit = (phrase, p, isSingle, isCode) => {
    let clean = phrase.replace(/^The\s+/, '').trim();
    if (!clean || clean.length < 2) return;
    const low = clean.toLowerCase();
    if (isSingle) {
      if (STOP.has(low) || ENTITY_SKIP_SINGLE.has(low) || /^\d+$/.test(clean)) return;
      if (!isCode && clean.length < 3) return;
    } else {
      if (ENTITY_SKIP_PHRASE.has(low)) return;
      const parts = clean.split(/\s+/);
      if (parts.every(w => STOP.has(w.toLowerCase()) || ENTITY_SKIP_SINGLE.has(w.toLowerCase()) || ENTITY_CONN.has(w.toLowerCase()))) return;
    }
    const key = low;
    let e = map.get(key);
    if (!e) {
      e = { name: clean, count: 0, pages: new Set(), byWorld: Object.create(null), isSingle, isCode };
      map.set(key, e);
    } else if (clean.length > e.name.length || (/[A-Z]/.test(clean[0]) && !/[A-Z]/.test(e.name[0]))) {
      e.name = clean;
    }
    e.count++;
    e.pages.add(p.w.id + '|' + p.id);
    e.byWorld[p.w.id] = (e.byWorld[p.w.id] || 0) + 1;
  };

  for (const p of pages) {
    for (const line of (p.a && p.a.lines) || []) {
      const toks = [];
      for (const m of line.matchAll(TOKEN_RE)) {
        const raw = m[0].replace(/[-’']+$/, '').replace(/[’']s$/, '');
        if (!raw) continue;
        toks.push({ raw, start: m.index, end: m.index + m[0].length });
      }
      let i = 0;
      while (i < toks.length) {
        const t = toks[i];
        const before = line.slice(0, t.start);
        const atSentStart = i === 0 || /[.!?]\s+$/.test(before);
        if (!isEntityToken(t.raw) || /[–—\-\/]\s*$/.test(before)) { i++; continue; }

        // Build contiguous multi-word entity span allowing connectors inside
        let j = i;
        const parts = [t.raw];
        while (j + 1 < toks.length) {
          const gap = line.slice(toks[j].end, toks[j + 1].start);
          if (!/^\s+$/.test(gap)) break;
          const nxt = toks[j + 1].raw;
          if (isEntityToken(nxt)) {
            parts.push(nxt);
            j++;
          } else if (ENTITY_CONN.has(nxt.toLowerCase()) && j + 2 < toks.length) {
            const gap2 = line.slice(toks[j + 1].end, toks[j + 2].start);
            if (/^\s+$/.test(gap2) && isEntityToken(toks[j + 2].raw)) {
              parts.push(nxt, toks[j + 2].raw);
              j += 2;
            } else break;
          } else break;
        }

        const after = line.slice(toks[j].end);
        // Skip field labels like "Aircraft:" or "Population:" at start of a line
        const isLabel = /^\s*:/.test(after) && i === 0 && parts.length <= 3;
        if (!isLabel) {
          if (parts.length > 1) {
            // Trim a leading ordinary sentence-starter if the second word starts the real entity (e.g. "During Cold War" -> skip)
            const firstLow = parts[0].toLowerCase();
            if (atSentStart && (STOP.has(firstLow) || ENTITY_SKIP_SINGLE.has(firstLow) || (lowerSeen[firstLow] || 0) >= 8)) {
              parts.shift();
            }
            while (parts.length && (ENTITY_CONN.has(parts[0].toLowerCase()) || ENTITY_TRIM_EDGE.has(parts[0].toLowerCase()))) parts.shift();
            while (parts.length && (ENTITY_CONN.has(parts[parts.length - 1].toLowerCase()) || ENTITY_TRIM_EDGE.has(parts[parts.length - 1].toLowerCase()))) parts.pop();
            if (parts.length > 1 && parts.length <= 6) {
              addHit(parts.join(' '), p, false, false);
            } else if (parts.length === 1) {
              const single = parts[0];
              const code = isCodeOrAcronym(single);
              if (code || !atSentStart) addHit(single, p, true, code);
            }
          } else {
            const code = isCodeOrAcronym(t.raw);
            if (code || !atSentStart) addHit(t.raw, p, true, code);
          }
        }
        i = j + 1;
      }
    }
  }

  // Filter single words that are mostly lowercase in the corpus; keep strong multi-word names & codes
  const out = [];
  for (const e of map.values()) {
    if (e.count < 2) continue;
    if (e.isSingle && !e.isCode) {
      const low = e.name.toLowerCase();
      if ((lowerSeen[low] || 0) > e.count * 0.25) continue;
    }
    out.push({ name: e.name, count: e.count, pageCount: e.pages.size, byWorld: e.byWorld });
  }
  out.sort((a, b) => b.count - a.count || b.pageCount - a.pageCount || a.name.localeCompare(b.name));
  return out.slice(0, limit);
}

/* ============================================================================
   3. IMPLICIT CROSS-PAGE MENTION GRAPH
   ============================================================================ */
function titleAliases(title, worldName, pageText = '') {
  const raw = String(title || '').trim();
  if (!raw) return [];
  const aliases = [];
  const push = (str, caseSens = false) => {
    const s = str.trim();
    if (!s) return;
    const low = s.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
    if (GENERIC_TITLES.has(low)) return;
    if (worldName && low === worldName.toLowerCase()) return;
    if (caseSens) {
      if (s.length >= 3 && /^[A-Z]{3,6}$/.test(s) && !ENTITY_SKIP_SINGLE.has(s.toLowerCase())) aliases.push({ s, cs: true });
      return;
    }
    if (s.length < 5) return;
    const words = s.split(/\s+/);
    if (words.length === 1 && (STOP.has(low) || ENTITY_SKIP_SINGLE.has(low))) return;
    aliases.push({ s, cs: false });
  };

  // Extract strong acronyms inside parentheses, e.g. "(GSPA)"
  for (const m of raw.matchAll(/\(([A-Z]{3,6})\)/g)) push(m[1], true);

  // Decade snapshot subtitles like "Vennsa – 1970: Industrial Expansion" -> "Industrial Expansion"
  const dec = /^[^–—\-:]+[–—\-]\s*\d{4}\s*:\s*(.+)$/.exec(raw);
  if (dec) {
    const sub = dec[1].replace(/\([^)]*\)/g, '').trim();
    if (sub.split(/\s+/).length >= 2 && sub.length >= 10) push(sub, false);
    return aliases;
  }

  // Strip trailing parenthetical qualifiers & year ranges
  let base = raw.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+\d{4}\s*[–—\-]\s*\d{4}\b/g, '').replace(/\s+/g, ' ').trim();
  // Strip colon subtitles for long titles, keeping the subject part if substantial
  if (base.includes(':')) {
    const [head, tail] = base.split(':').map(x => x.trim());
    if (head.length >= 8 && !GENERIC_TITLES.has(head.toLowerCase())) push(head, false);
    if (tail && tail.split(/\s+/).length >= 2 && tail.length >= 10 && !GENERIC_TITLES.has(tail.toLowerCase())) push(tail, false);
  } else {
    push(base, false);
  }
  const noThe = base.replace(/^The\s+/i, '').trim();
  if (noThe !== base) push(noThe, false);
  // Strip "The 10 " / "Top " / "Major " prefixes
  const noNum = noThe.replace(/^(?:\d+|Top|Major)\s+/i, '').trim();
  if (noNum !== noThe && noNum.split(/\s+/).length >= 2) push(noNum, false);

  // Auto-detect explicit "Title (ACRONYM)" defined in the page's own opening text (e.g. "Royal Zarayan Navy (RZN)")
  if (pageText && noThe.length >= 6) {
    const intro = pageText.slice(0, 1200);
    const escBase = noThe.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const acrMatch = new RegExp(escBase + '\\s*\\(([A-Z]{3,6})\\)', 'i').exec(intro);
    if (acrMatch) push(acrMatch[1], true);
  }

  // Deduplicate case-insensitively
  const seen = new Set();
  return aliases.filter(a => {
    const k = (a.cs ? 'CS:' : 'CI:') + a.s.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function buildPageGraph(allWorlds, activeWorlds) {
  const allPages = allWorlds.flatMap(w => w.pages.map(p => ({ ...p, w, key: w.id + '|' + p.id })));
  const activeIds = new Set(activeWorlds.map(w => w.id));
  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const matchers = allPages.map(p => {
    const aliases = titleAliases(p.title, p.w.name, (p.a && p.a.text) || '');
    const regexes = aliases.map(a => new RegExp('\\b' + escRe(a.s) + '\\b', a.cs ? 'g' : 'gi'));
    return { p, regexes };
  }).filter(m => m.regexes.length);

  const inEdges = new Map(allPages.map(p => [p.key, []]));
  const outEdges = new Map(allPages.map(p => [p.key, []]));
  const allEdges = [];

  for (const src of allPages) {
    const txt = (src.a && src.a.text) || '';
    if (txt.length < 20) continue;
    for (const m of matchers) {
      if (m.p.key === src.key) continue;
      let hits = 0;
      for (const re of m.regexes) {
        re.lastIndex = 0;
        const found = txt.match(re);
        if (found) hits += found.length;
      }
      if (hits > 0) {
        const edge = { from: src, to: m.p, count: hits, crossWorld: src.w.id !== m.p.w.id };
        allEdges.push(edge);
        inEdges.get(m.p.key).push(edge);
        outEdges.get(src.key).push(edge);
      }
    }
  }

  const activePages = allPages.filter(p => activeIds.has(p.w.id));
  const hubs = activePages.map(p => {
    const inc = inEdges.get(p.key) || [];
    const totalMentions = inc.reduce((a, e) => a + e.count, 0);
    return { p, inCount: inc.length, totalMentions, sources: inc.slice().sort((a, b) => b.count - a.count) };
  }).filter(x => x.inCount > 0).sort((a, b) => b.inCount - a.inCount || b.totalMentions - a.totalMentions);

  const nonEmptyActive = activePages.filter(p => (p.a && p.a.words ? p.a.words.length : 0) >= 40);
  const orphans = nonEmptyActive.filter(p => (inEdges.get(p.key) || []).length === 0)
    .map(p => ({ p, outCount: (outEdges.get(p.key) || []).length, words: p.a.words.length }))
    .sort((a, b) => a.outCount - b.outCount || b.words - a.words);

  const scopedEdges = allEdges.filter(e => activeIds.has(e.from.w.id) || activeIds.has(e.to.w.id));
  const connected = activePages.filter(p => (inEdges.get(p.key) || []).length > 0 || (outEdges.get(p.key) || []).length > 0).length;
  const crossWorld = scopedEdges.filter(e => e.crossWorld).sort((a, b) => b.count - a.count);

  return {
    hubs,
    orphans,
    crossWorld,
    stats: {
      totalEdges: scopedEdges.length,
      connectedPages: connected,
      totalPages: activePages.length,
      orphanCount: orphans.length,
      crossWorldCount: crossWorld.length
    }
  };
}

function renderPageGraph(allWorlds, activeWorlds) {
  const g = buildPageGraph(allWorlds, activeWorlds);
  const s = g.stats;
  if (!s.totalPages) return '';
  const connPct = pct(s.connectedPages, s.totalPages);
  const topHubs = g.hubs.slice(0, 10);
  const hubMax = Math.max(1, ...topHubs.map(x => x.inCount));
  const topOrphans = g.orphans.slice(0, 12);

  let h = `<section class="stc"><h2>How pages connect</h2><p class="stn">Implicit cross-references discovered by matching page titles and acronyms mentioned across other pages, even without hyperlinks.</p>`;
  h += `<div class="se-graph-kpis">
    <div class="se-gkpi"><b>${fmt(s.totalEdges)}</b><span>page-to-page links</span><small>${s.crossWorldCount} across worlds</small></div>
    <div class="se-gkpi"><b>${connPct}%</b><span>pages connected</span><small>${s.connectedPages} of ${s.totalPages} pages</small></div>
    <div class="se-gkpi"><b>${g.hubs[0] ? g.hubs[0].inCount : 0}</b><span>top hub citations</span><small>${g.hubs[0] ? esc(g.hubs[0].p.title) : '—'}</small></div>
    <div class="se-gkpi"><b>${s.orphanCount}</b><span>unreferenced pages</span><small>40+ words, never cited elsewhere</small></div>
  </div>`;

  h += `<div class="stc two" style="border:0;padding:0;margin:0">`;
  h += `<div><h3 style="font:650 19px/1.2 Newsreader,Georgia,serif;margin:0 0 4px">Most referenced pages</h3><p class="stn">Pages whose topic is mentioned in the most other pages.</p>${topHubs.length ? `<div class="hb">${topHubs.map(x => {
    const sample = x.sources.slice(0, 4).map(e => e.from.title).join(', ');
    const tip = `${x.p.title} · ${x.p.w.name}: mentioned ${fmt(x.totalMentions)} times across ${x.inCount} page${x.inCount === 1 ? '' : 's'} — e.g. ${sample}`;
    return `<div class="hbr" data-go="${esc(x.p.w.id + '|' + x.p.id)}" role="button" tabindex="0"><span class="hbl" title="${esc(tip)}"><i style="background:${x.p.w.accent}"></i><span style="overflow:hidden;text-overflow:ellipsis">${esc(x.p.title)}</span></span><span class="hbt"><span class="hbf" style="width:${Math.max(0.5, x.inCount / hubMax * 100)}%;background:${x.p.w.accent}"></span></span><span class="hbv">${x.inCount} pg</span></div>`;
  }).join('')}</div>` : '<p class="stn">No cross-page references detected yet.</p>'}</div>`;

  h += `<div><h3 style="font:650 19px/1.2 Newsreader,Georgia,serif;margin:0 0 4px">Unreferenced pages</h3><p class="stn">Substantial pages of 40+ words that no other page mentions by name yet.</p>${topOrphans.length ? `<div class="stubs">${topOrphans.map(x => `<button data-go="${esc(x.p.w.id + '|' + x.p.id)}"><i style="background:${x.p.w.accent}"></i><span>${esc(x.p.title)}</span><small>${fmt(x.words)} words · cites ${x.outCount} other${x.outCount === 1 ? '' : 's'}</small></button>`).join('')}</div>` : '<p class="stn">Every substantial page is referenced somewhere else.</p>'}</div>`;
  h += `</div>`;

  if (g.crossWorld.length) {
    h += `<div class="se-cross"><h3>Cross-world page mentions</h3><div class="se-crosslist">${g.crossWorld.slice(0, 10).map(e => `<button class="se-crosschip" data-go="${esc(e.from.w.id + '|' + e.from.id)}" title="${esc(e.from.w.name)} › ${esc(e.from.title)} mentions ${esc(e.to.w.name)} › ${esc(e.to.title)} · ${e.count}×"><i style="background:${e.from.w.accent}"></i><span>${esc(e.from.title)}</span><small>→</small><i style="background:${e.to.w.accent}"></i><span>${esc(e.to.title)}</span><small>${e.count}×</small></button>`).join('')}</div></div>`;
  }
  h += `</section>`;
  return h;
}

/* ============================================================================
   4. WRITING STYLE: MATTR, READABILITY & SIGNATURE VOCABULARY
   ============================================================================ */
function countSyllables(word) {
  let w = String(word || '').toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 0;
  if (w.length <= 3) return 1;
  w = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  const m = w.match(/[aeiouy]{1,2}/g);
  return Math.max(1, m ? m.length : 1);
}

/* Moving-Average Type-Token Ratio (window W) — length-independent vocabulary richness. */
function computeMATTR(words, windowSize = 250) {
  const n = words.length;
  if (!n) return { value: 0, exact: true, window: 0 };
  if (n <= windowSize) {
    const uniq = new Set(words);
    return { value: uniq.size / n, exact: true, window: n };
  }
  const counts = new Map();
  let distinct = 0;
  for (let i = 0; i < windowSize; i++) {
    const w = words[i];
    const c = counts.get(w) || 0;
    if (c === 0) distinct++;
    counts.set(w, c + 1);
  }
  let sum = distinct / windowSize;
  const steps = n - windowSize;
  for (let i = windowSize; i < n; i++) {
    const out = words[i - windowSize];
    const oc = counts.get(out) - 1;
    if (oc === 0) { counts.delete(out); distinct--; } else counts.set(out, oc);
    const inc = words[i];
    const ic = counts.get(inc) || 0;
    if (ic === 0) distinct++;
    counts.set(inc, ic + 1);
    sum += distinct / windowSize;
  }
  return { value: sum / (steps + 1), exact: false, window: windowSize };
}

/* Weighted log-odds ratio with informative Dirichlet prior (Monroe et al. 2008). */
function signatureWords(allWorlds, topN = 14) {
  if (allWorlds.length < 2) return new Map();
  const perW = new Map();
  const bg = new Map();
  const totals = new Map();
  let bgTotal = 0;

  for (const w of allWorlds) {
    const m = new Map();
    let tot = 0;
    for (const p of w.pages) {
      for (const raw of (p.a && p.a.words) || []) {
        const tok = raw.toLowerCase().replace(/^['’\-]+|['’\-]+$/g, '').replace(/[’']s$/, '');
        if (tok.length < 4 || STOP.has(tok) || /\d/.test(tok)) continue;
        m.set(tok, (m.get(tok) || 0) + 1);
        bg.set(tok, (bg.get(tok) || 0) + 1);
        tot++; bgTotal++;
      }
    }
    perW.set(w.id, m);
    totals.set(w.id, tot);
  }

  const out = new Map();
  const alpha0 = Math.max(50, Math.min(500, bgTotal * 0.05));
  for (const w of allWorlds) {
    const m = perW.get(w.id);
    const n1 = totals.get(w.id) || 0;
    const n2 = bgTotal - n1;
    if (!n1 || !n2) { out.set(w.id, []); continue; }
    const minCount = n1 >= 1500 ? 3 : 2;
    const scored = [];
    for (const [tok, c1] of m) {
      if (c1 < minCount) continue;
      const cTot = bg.get(tok) || c1;
      const c2 = cTot - c1;
      const a = Math.max(0.5, (cTot / bgTotal) * alpha0);
      const p1 = (c1 + a) / (n1 + alpha0 - (c1 + a));
      const p2 = (c2 + a) / (n2 + alpha0 - (c2 + a));
      const delta = Math.log(Math.max(1e-9, p1)) - Math.log(Math.max(1e-9, p2));
      const var_ = 1 / (c1 + a) + 1 / (c2 + a);
      const z = delta / Math.sqrt(var_);
      if (z > 0.8) scored.push({ word: tok, count: c1, otherCount: c2, z });
    }
    scored.sort((a, b) => b.z - a.z || b.count - a.count);
    out.set(w.id, scored.slice(0, topN));
  }
  return out;
}

function writingStyle(allWorlds, activeWorlds) {
  const sigs = signatureWords(allWorlds);
  return activeWorlds.map(w => {
    const lowWords = w.pages.flatMap(p => ((p.a && p.a.words) || []).map(x => x.toLowerCase()));
    const n = lowWords.length;
    const mattr = computeMATTR(lowWords, 250);
    const sentences = w.pages.flatMap(p => ((p.a && p.a.text) || '').split(/[.!?]+\s+|\n+/).map(s => s.trim()).filter(s => (s.match(/[A-Za-zÀ-ÿ]+/g) || []).length >= 3));
    const sentWords = sentences.reduce((a, s) => a + (s.match(/[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’\-]*/g) || []).length, 0);
    const avgSent = sentences.length ? sentWords / sentences.length : 0;
    const syl = lowWords.reduce((a, x) => a + countSyllables(x), 0);
    const avgSyl = n ? syl / n : 0;
    const grade = n >= 30 && avgSent > 0 ? Math.max(1, Math.min(20, 0.39 * avgSent + 11.8 * avgSyl - 15.59)) : null;
    const avgLen = n ? lowWords.reduce((a, x) => a + x.length, 0) / n : 0;
    return { w, words: n, mattr, avgSent, avgSyl, avgLen, grade, sigs: sigs.get(w.id) || [] };
  });
}

function renderWritingStyle(allWorlds, activeWorlds) {
  const rows = writingStyle(allWorlds, activeWorlds).filter(r => r.words > 0);
  if (!rows.length) return '';
  let h = `<section class="stc"><h2>Writing style &amp; signature vocabulary</h2><p class="stn">Length-normalized vocabulary richness over 250-word MATTR windows so bigger books aren't penalized, Flesch-Kincaid reading grade, and each world's most statistically distinctive words.</p><div class="se-stylegrid">`;
  for (const r of rows) {
    const mPct = (r.mattr.value * 100).toFixed(1) + '%';
    const gStr = r.grade != null ? 'Grade ' + r.grade.toFixed(1) : '—';
    h += `<div class="se-scard" style="--w:${r.w.accent}">
      <div class="se-scard-top"><i></i><h3>${esc(r.w.name)}</h3></div>
      <div class="se-snums">
        <div><b>${mPct}</b><span>richness</span><small>${r.mattr.exact ? 'exact TTR' : '250-word MATTR'}</small></div>
        <div><b>${gStr}</b><span>reading level</span><small>${r.avgSent ? r.avgSent.toFixed(1) + ' w/sent' : '—'}</small></div>
        <div><b>${r.avgLen.toFixed(1)}</b><span>letters / word</span><small>${r.avgSyl.toFixed(2)} syl/word</small></div>
      </div>`;
    if (allWorlds.length > 1) {
      h += `<div><div class="se-siglbl">Signature words vs. other worlds</div>${r.sigs.length
        ? `<div class="se-sigs">${r.sigs.map(s => `<span title="${esc(s.word)}: ${s.count}× in ${esc(r.w.name)} vs ${s.otherCount}× elsewhere">${esc(s.word)}</span>`).join('')}</div>`
        : `<p class="stn" style="margin:0;font-size:12.5px">Write a bit more to surface distinctive terms.</p>`}</div>`;
    }
    h += `</div>`;
  }
  h += `</div></section>`;
  return h;
}

/* ============================================================================
   5. IN-UNIVERSE MILITARY ARSENAL STATS (lazy-loaded from world-map/)
   ============================================================================ */
let arsenalCacheP = null;
function loadArsenal() {
  if (arsenalCacheP) return arsenalCacheP;
  if (typeof fetch !== 'function') return Promise.resolve(null);
  arsenalCacheP = Promise.all([
    fetch('/world-map/lands.js', { cache: 'default' }).then(r => r.ok ? r.text() : null),
    fetch('/world-map/arsenal.js', { cache: 'default' }).then(r => r.ok ? r.text() : null)
  ]).then(([landsSrc, arsenalSrc]) => {
    if (!landsSrc || !arsenalSrc) return null;
    try {
      return new Function(landsSrc + '\n' + arsenalSrc + '\nreturn { LAND_DEFS, ARSENAL };')();
    } catch (e) {
      return null;
    }
  }).catch(() => null);
  return arsenalCacheP;
}

function summarizeArsenal(allWorlds, activeWorlds, landDefs, arsenal) {
  if (!arsenal || !Array.isArray(arsenal.countries) || !Array.isArray(arsenal.platforms)) return null;
  const lands = Array.isArray(landDefs) ? landDefs : [];
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  const worldToLand = new Map();
  const ctyToWorld = new Map();
  for (const w of allWorlds) {
    const match = lands.find(l => norm(l.name) === norm(w.name) || norm(l.id) === norm(w.id) || norm(l.id) === norm(w.name));
    if (match) {
      worldToLand.set(w.id, match);
      if (match.country) ctyToWorld.set(match.country, w);
    }
  }

  const STRIKE = new Set(['icbm', 'bm', 'hgv', 'lacm', 'asm']);
  const byCountry = arsenal.countries.map(c => {
    const plats = arsenal.platforms.filter(p => Array.isArray(p.c) && p.c.includes(c.id));
    const domains = { air: 0, sea: 0, sub: 0, land: 0 };
    const wids = new Set();
    let maxRadius = 0;
    for (const p of plats) {
      if (p.d && p.d in domains) domains[p.d]++;
      if (p.d === 'air' && p.r > maxRadius) maxRadius = p.r;
      for (const wid of p.w || []) wids.add(wid);
    }
    const ws = [...wids].map(id => ({ id, ...(arsenal.weapons[id] || {}) })).filter(w => w.n);
    const maxStrike = Math.max(0, ...ws.filter(w => STRIKE.has(w.k)).map(weaponKm));
    const maxSam = Math.max(0, ...ws.filter(w => w.k === 'sam' || w.k === 'bmd').map(weaponKm));
    const maxAam = Math.max(0, ...ws.filter(w => w.k === 'aam').map(weaponKm));
    const nuclear = ws.filter(w => w.nuc).length;
    const world = ctyToWorld.get(c.id) || null;
    return {
      id: c.id,
      name: world ? world.name : c.n,
      color: world ? world.accent : c.col,
      fictional: !!world,
      world,
      platforms: plats.length,
      domains,
      weapons: ws.length,
      nuclear,
      maxStrike: Math.round(maxStrike),
      maxSam: Math.round(maxSam),
      maxAam: Math.round(maxAam),
      maxRadius: Math.round(maxRadius)
    };
  }).filter(c => c.platforms > 0);

  const activeIds = new Set(activeWorlds.map(w => w.id));
  const armedActive = byCountry.filter(c => c.fictional && activeIds.has(c.world.id));
  const unarmedMapped = activeWorlds.filter(w => {
    const l = worldToLand.get(w.id);
    return l && (!l.country || !byCountry.some(c => c.id === l.country));
  });
  return { byCountry, armedActive, unarmedMapped };
}

function renderArsenalCard(el, allWorlds, activeWorlds, data, metric = 'platforms') {
  const s = summarizeArsenal(allWorlds, activeWorlds, data && data.LAND_DEFS, data && data.ARSENAL);
  if (!s || (!s.armedActive.length && !s.unarmedMapped.length)) { el.hidden = true; return; }
  el.hidden = false;

  const DOM_COL = { air: '#1c7ed6', sea: '#0c8599', sub: '#5f3dc4', land: '#d9480f' };
  const METRICS = [
    ['platforms', 'Platforms', c => c.platforms, v => fmt(v)],
    ['weapons', 'Weapons', c => c.weapons, v => fmt(v)],
    ['maxStrike', 'Max strike km', c => c.maxStrike, v => fmt(v) + ' km']
  ];
  const activeM = METRICS.find(m => m[0] === metric) || METRICS[0];
  const ranked = s.byCountry.slice().sort((a, b) => activeM[2](b) - activeM[2](a) || b.platforms - a.platforms);
  const rmax = Math.max(1, ...ranked.map(c => activeM[2](c)));

  let h = `<div class="se-ahead"><div><h2>Military arsenal</h2><p class="stn">Order-of-battle catalogue pulled live from the <a href="/world-map/" style="color:var(--acc)">World map</a> forces planner, comparing your armed worlds against ${s.byCountry.filter(c => !c.fictional).length} real-world powers.</p></div>
    ${s.armedActive.length ? `<div class="se-tabs" role="group" aria-label="Arsenal metric">${METRICS.map(([id, lbl]) => `<button data-ametric="${id}" aria-pressed="${id === activeM[0]}">${esc(lbl)}</button>`).join('')}</div>` : ''}</div>`;

  if (s.armedActive.length) {
    h += `<div class="se-acards">${s.armedActive.map(c => {
      const dTot = Math.max(1, c.platforms);
      return `<div class="se-acard" style="--w:${c.color}">
        <div class="se-acard-head"><i></i><h3>${esc(c.name)}</h3><span>${esc(c.id)}</span></div>
        <div class="se-akpis">
          <div><b>${fmt(c.platforms)}</b><span>platform types</span></div>
          <div><b>${fmt(c.weapons)}</b><span>weapon systems${c.nuclear ? ` · ${c.nuclear} nuclear` : ''}</span></div>
          <div><b>${c.maxStrike ? fmt(c.maxStrike) + ' km' : '—'}</b><span>longest strike range</span></div>
          <div><b>${c.maxSam ? fmt(c.maxSam) + ' km' : '—'}</b><span>SAM/BMD · ${c.maxAam ? fmt(c.maxAam) + ' km AAM' : '—'}</span></div>
        </div>
        <div class="se-dombar">${Object.entries(c.domains).filter(([, n]) => n > 0).map(([k, n]) => `<i style="flex:${n} 0 0;background:${DOM_COL[k]}" title="${k}: ${n} platform types · ${pct(n, dTot)}%"></i>`).join('')}</div>
        <div class="se-domleg">${[['air', 'Air'], ['sea', 'Sea'], ['sub', 'Sub'], ['land', 'Land']].map(([k, lbl]) => `<span><i style="background:${DOM_COL[k]}"></i>${lbl} ${c.domains[k]}</span>`).join('')}</div>
      </div>`;
    }).join('')}</div>`;
  }

  if (s.armedActive.length) {
    h += `<div class="hb">${ranked.map(c => {
      const val = activeM[2](c);
      const col = c.fictional ? c.color : 'color-mix(in srgb,var(--mute) 55%,var(--card))';
      const bold = c.fictional ? ' style="font-weight:700;color:var(--ink)"' : '';
      return `<div class="hbr" title="${esc(c.name)}: ${c.platforms} platforms, ${c.weapons} weapons, ${fmt(c.maxStrike)} km max strike"><span class="hbl"${bold}><i style="background:${c.fictional ? c.color : 'var(--line)'}"></i>${esc(c.name)}</span><span class="hbt"><span class="hbf" style="width:${val ? Math.max(0.5, val / rmax * 100) : 0}%;background:${col}"></span></span><span class="hbv"${bold}>${esc(activeM[3](val))}</span></div>`;
    }).join('')}</div>`;
  }

  if (s.unarmedMapped.length) {
    h += `<p class="se-unarmed">On the world map without forces in <code>arsenal.js</code> yet: ${s.unarmedMapped.map(w => `<b>${esc(w.name)}</b>`).join(', ')}.</p>`;
  }
  el.innerHTML = h;
}

/* ============================================================================
   6. STORE & BACKUP HEALTH
   ============================================================================ */
function computeStoreStats(allWorlds, activeWorlds, backupStatus, actData) {
  const allPages = allWorlds.flatMap(w => w.pages.map(p => ({ ...p, w })));
  const activePages = activeWorlds.flatMap(w => w.pages.map(p => ({ ...p, w })));
  const measure = pages => {
    let totalBytes = 0, blobImgs = 0, repoImgs = 0, inlineImgs = 0;
    const sized = [];
    for (const p of pages) {
      const bytes = utf8Bytes(JSON.stringify(p.p || {}));
      totalBytes += bytes;
      sized.push({ p, bytes });
      for (const src of (p.a && p.a.imgs) || []) {
        if (src.startsWith('/_blob/')) blobImgs++;
        else if (src.startsWith('data:image/')) inlineImgs++;
        else repoImgs++;
      }
    }
    sized.sort((a, b) => b.bytes - a.bytes);
    return { totalBytes, avgBytes: pages.length ? totalBytes / pages.length : 0, sized, blobImgs, repoImgs, inlineImgs };
  };
  const scoped = measure(activePages);
  const full = activePages.length === allPages.length ? scoped : measure(allPages);
  const actBytes = actData ? utf8Bytes(JSON.stringify(actData)) : (backupStatus && backupStatus.store ? backupStatus.store.activityBytes : 0);
  const maps = backupStatus && backupStatus.store && backupStatus.store.maps ? backupStatus.store.maps : null;
  const maxDoc = scoped.sized[0] || null;
  return { scoped, full, actBytes, maps, maxDoc, backup: backupStatus || null };
}

function renderStoreHealth(el, allWorlds, activeWorlds, backupStatus, actData) {
  const st = computeStoreStats(allWorlds, activeWorlds, backupStatus, actData);
  const bk = st.backup;
  let badgeCls = 'off', badgeTxt = 'Offline / local', bkSub = 'Connect to the shared store for live backup status';
  if (bk && !bk.error) {
    const behind = Math.max(0, (bk.seq || 0) - (bk.backupSeq || 0));
    if (bk.healthy === false) {
      badgeCls = 'bad';
      badgeTxt = 'Backup attention needed';
      bkSub = bk.last && bk.last.error ? bk.last.error : (bk.last && bk.last.at ? 'Last backup ' + timeAgo(bk.age) : 'Status unhealthy');
    } else if (bk.pending) {
      badgeCls = 'warn';
      badgeTxt = `${behind} unsnapshotted edit${behind === 1 ? '' : 's'}`;
      bkSub = bk.last && bk.last.at ? `Last GitHub snapshot ${timeAgo(bk.age)} · runs hourly` : 'Waiting for next hourly backup';
    } else {
      badgeCls = 'ok';
      badgeTxt = 'Backed up';
      bkSub = bk.last && bk.last.at
        ? `${timeAgo(bk.age)}${bk.last.commit ? ' · ' + bk.last.commit.slice(0, 7) : ''}${bk.last.files ? ' · ' + bk.last.files + ' files' : ''}`
        : 'Store matches GitHub backup';
    }
  }

  const totalTextAndMaps = st.full.totalBytes + (st.maps ? st.maps.totalBytes : 0) + (st.actBytes || 0);
  const largestPct = st.maxDoc ? Math.min(100, st.maxDoc.bytes / MAX_DOC_BYTES * 100) : 0;
  const mapList = st.maps && st.maps.byMap
    ? Object.entries(st.maps.byMap).sort((a, b) => b[1].bytes - a[1].bytes).map(([k, v]) => `${k} ${fmtBytes(v.bytes)} · ${v.chunks} ch`).join(' · ')
    : '';

  let h = `<div class="se-hhead"><h2>Store &amp; backup health</h2><span class="se-badge ${badgeCls}"><i></i>${esc(badgeTxt)}</span></div>`;
  h += `<p class="stn">${esc(bkSub)}. Page JSON footprint${activeWorlds.length < allWorlds.length ? ' for this world' : ''}: <b>${fmtBytes(st.scoped.totalBytes)}</b> across ${activeWorlds.reduce((a, w) => a + w.pages.length, 0)} pages${st.maps ? `; shared Redis maps: <b>${fmtBytes(st.maps.totalBytes)}</b> across ${st.maps.chunks} chunks` : ''}.</p>`;

  h += `<div class="se-hlgrid">
    <div class="se-gkpi"><b>${fmtBytes(st.scoped.totalBytes)}</b><span>page JSON size</span><small>avg ${fmtBytes(st.scoped.avgBytes)} / page</small></div>
    <div class="se-gkpi"><b>${st.maps ? fmtBytes(st.maps.totalBytes) : '—'}</b><span>map store size</span><small>${mapList || 'online store required'}</small></div>
    <div class="se-gkpi"><b>${fmt(st.scoped.blobImgs + st.scoped.repoImgs + st.scoped.inlineImgs)}</b><span>image links</span><small>${st.scoped.blobImgs} Blob · ${st.scoped.repoImgs} repo${st.scoped.inlineImgs ? ` · ${st.scoped.inlineImgs} inline!` : ''}</small></div>
    <div class="se-gkpi"><b>${bk && bk.seq != null ? fmt(bk.seq) : '—'}</b><span>store revisions</span><small>${bk && bk.store ? fmt(bk.store.trackedDocs) + ' tracked docs · ' + fmtBytes(st.actBytes) + ' activity' : fmtBytes(totalTextAndMaps) + ' total'}</small></div>
  </div>`;

  if (st.maxDoc) {
    const topSized = st.scoped.sized.slice(0, 8);
    const smax = Math.max(1, topSized[0].bytes);
    h += `<div class="stc two" style="border:0;padding:0;margin:0">
      <div><h3 style="font:650 18px/1.2 Newsreader,Georgia,serif;margin:0 0 4px">Largest pages by payload</h3><p class="stn">Serialized JSON size per page; single-doc cap is 1 MB and Upstash request cap is 10 MB.</p><div class="hb">${topSized.map(x => `<div class="hbr" data-go="${esc(x.p.w.id + '|' + x.p.id)}" role="button" tabindex="0"><span class="hbl" title="${esc(x.p.title)} · ${esc(x.p.w.name)}: ${fmtBytes(x.bytes)}"><i style="background:${x.p.w.accent}"></i><span style="overflow:hidden;text-overflow:ellipsis">${esc(x.p.title)}</span></span><span class="hbt"><span class="hbf" style="width:${Math.max(0.5, x.bytes / smax * 100)}%;background:${x.p.w.accent}"></span></span><span class="hbv">${fmtBytes(x.bytes)}</span></div>`).join('')}</div></div>
      <div><h3 style="font:650 18px/1.2 Newsreader,Georgia,serif;margin:0 0 4px">Limit headroom</h3><p class="stn">Largest page uses <b>${largestPct < 1 ? '<1' : Math.round(largestPct)}%</b> of the 1 MB single-page limit: ${esc(st.maxDoc.p.title)} at ${fmtBytes(st.maxDoc.bytes)}.</p><div class="se-meter"><i style="width:${Math.max(0.5, largestPct).toFixed(1)}%"></i></div>
      ${st.scoped.inlineImgs ? `<p class="stn" style="color:var(--acc);margin-top:10px"><b>Heads up:</b> ${st.scoped.inlineImgs} image${st.scoped.inlineImgs === 1 ? ' is' : 's are'} stored inline as base64 data URLs instead of Vercel Blob, which inflates Redis doc size.</p>` : `<p class="stn" style="margin-top:10px">All ${fmt(st.scoped.blobImgs + st.scoped.repoImgs)} images are stored cleanly outside Redis documents with 0 inline base64 blobs.</p>`}
      ${st.maps && st.maps.chunks ? `<p class="stn" style="margin-top:8px">Map layers are split into ${st.maps.chunks} chunks — ${esc(mapList)} — so reads stay well under the 10 MB Upstash request ceiling.</p>` : ''}
      </div>
    </div>`;
  }
  el.innerHTML = h;
}

/* ============================================================================
   MOUNTING ORCHESTRATOR
   ============================================================================ */
function mount(pageEl, { allWorlds, activeWorlds, focusWorldId, arsenalP, backupP, actP }) {
  if (!pageEl) return;
  injectCss();

  // 1. Section parity matrix (right after "The worlds")
  const worldsSlot = pageEl.querySelector('#seParitySlot');
  if (worldsSlot) worldsSlot.innerHTML = renderSectionParity(allWorlds, focusWorldId);

  // 2. Writing style & signature vocabulary + Page connection graph (right after names/words)
  const nlpSlot = pageEl.querySelector('#seNlpSlot');
  if (nlpSlot) nlpSlot.innerHTML = renderWritingStyle(allWorlds, activeWorlds) + renderPageGraph(allWorlds, activeWorlds);

  // 3. Military arsenal (lazy-loaded)
  const arsenalEl = pageEl.querySelector('#seArsenal');
  if (arsenalEl) {
    let metric = 'platforms';
    Promise.resolve(arsenalP).then(data => {
      if (!arsenalEl.isConnected) return;
      renderArsenalCard(arsenalEl, allWorlds, activeWorlds, data, metric);
      arsenalEl.addEventListener('click', e => {
        const btn = e.target.closest('[data-ametric]');
        if (!btn) return;
        metric = btn.dataset.ametric;
        renderArsenalCard(arsenalEl, allWorlds, activeWorlds, data, metric);
      });
    });
  }

  // 4. Store & backup health
  const healthEl = pageEl.querySelector('#seHealth');
  if (healthEl) {
    // Paint immediate client-side payload stats right away, then enrich with server backup/map detail
    renderStoreHealth(healthEl, allWorlds, activeWorlds, null, null);
    Promise.all([Promise.resolve(backupP), Promise.resolve(actP)]).then(([bk, act]) => {
      if (!healthEl.isConnected) return;
      if (bk || act) renderStoreHealth(healthEl, allWorlds, activeWorlds, bk, act);
    });
  }
}

window.StatsExtra = {
  mount, loadArsenal,
  sectionParity, extractEntities, buildPageGraph,
  countSyllables, computeMATTR, signatureWords, writingStyle,
  summarizeArsenal, computeStoreStats
};
})();
