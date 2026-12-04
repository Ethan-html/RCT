// Offline Bible translations.
// The text is NOT part of the program or of any update. A translation the operator picks is downloaded once, straight from the public GitHub
// repository below (https://github.com/Zowesoft/bible-database, one <ID>/<ID>_bible.json file each, about 5 MB), into this computer's own
// data folder, cleaned, and stored compressed (about 1.3 MB each). A folder on the computer can also be used instead (no internet needed).
// After that a verse is found instantly and works without internet. Translations that are not imported still work online
// (KJV, WEB, ASV, BBE) through the old service.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// The 66 books, in the names Redcast uses.
const BOOKS = ['Genesis', 'Exodus', 'Leviticus', 'Numbers', 'Deuteronomy', 'Joshua', 'Judges', 'Ruth', '1 Samuel', '2 Samuel', '1 Kings', '2 Kings', '1 Chronicles', '2 Chronicles', 'Ezra', 'Nehemiah', 'Esther', 'Job', 'Psalms', 'Proverbs', 'Ecclesiastes', 'Song of Solomon', 'Isaiah', 'Jeremiah', 'Lamentations', 'Ezekiel', 'Daniel', 'Hosea', 'Joel', 'Amos', 'Obadiah', 'Jonah', 'Micah', 'Nahum', 'Habakkuk', 'Zephaniah', 'Haggai', 'Zechariah', 'Malachi', 'Matthew', 'Mark', 'Luke', 'John', 'Acts', 'Romans', '1 Corinthians', '2 Corinthians', 'Galatians', 'Ephesians', 'Philippians', 'Colossians', '1 Thessalonians', '2 Thessalonians', '1 Timothy', '2 Timothy', 'Titus', 'Philemon', 'Hebrews', 'James', '1 Peter', '2 Peter', '1 John', '2 John', '3 John', 'Jude', 'Revelation'];
const SINGLE = new Set(['Obadiah', 'Philemon', '2 John', '3 John', 'Jude']); // books with only one chapter
const key = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const BOOK_BY_KEY = new Map(BOOKS.map((b) => [key(b), b]));
BOOK_BY_KEY.set('psalm', 'Psalms'); BOOK_BY_KEY.set('songofsongs', 'Song of Solomon');

// Short forms people type. "1 John", "I John", "First John" and "1John" are all understood by the number handling below.
const ABBR = {
  Genesis: 'gen ge gn', Exodus: 'ex exod exo', Leviticus: 'lev le lv', Numbers: 'num nu nm nb', Deuteronomy: 'deut dt de', Joshua: 'josh jos jsh', Judges: 'judg jdg jg', Ruth: 'ru rth',
  '1 Samuel': '1sam 1sa 1sm', '2 Samuel': '2sam 2sa 2sm', '1 Kings': '1kgs 1ki 1kin', '2 Kings': '2kgs 2ki 2kin', '1 Chronicles': '1chron 1chr 1ch', '2 Chronicles': '2chron 2chr 2ch',
  Ezra: 'ezr', Nehemiah: 'neh ne', Esther: 'esth est es', Job: 'jb', Psalms: 'ps psa psalm pss psm', Proverbs: 'prov pro prv pr', Ecclesiastes: 'eccl eccles ecc ec qoh',
  'Song of Solomon': 'song sos ss sg cant canticles songofsongs', Isaiah: 'isa is', Jeremiah: 'jer je jr', Lamentations: 'lam la', Ezekiel: 'ezek eze ezk', Daniel: 'dan da dn', Hosea: 'hos ho',
  Joel: 'jl joe', Amos: 'am', Obadiah: 'obad ob', Jonah: 'jon jnh', Micah: 'mic mc', Nahum: 'nah na', Habakkuk: 'hab hb', Zephaniah: 'zeph zep zp', Haggai: 'hag hg', Zechariah: 'zech zec zc', Malachi: 'mal ml',
  Matthew: 'matt mt mat', Mark: 'mk mr mrk', Luke: 'lk luk', John: 'jn jhn joh', Acts: 'ac act', Romans: 'rom ro rm', '1 Corinthians': '1cor 1co', '2 Corinthians': '2cor 2co', Galatians: 'gal ga',
  Ephesians: 'eph ephes', Philippians: 'phil php pp', Colossians: 'col', '1 Thessalonians': '1thess 1thes 1th', '2 Thessalonians': '2thess 2thes 2th', '1 Timothy': '1tim 1ti', '2 Timothy': '2tim 2ti',
  Titus: 'tit', Philemon: 'philem phm pm', Hebrews: 'heb', James: 'jas jm', '1 Peter': '1pet 1pe 1pt', '2 Peter': '2pet 2pe 2pt', '1 John': '1jn 1jo 1jhn', '2 John': '2jn 2jo 2jhn', '3 John': '3jn 3jo 3jhn',
  Jude: 'jud jd', Revelation: 'rev re rv revelations',
};
for (const [book, list] of Object.entries(ABBR)) list.split(' ').forEach((a) => BOOK_BY_KEY.set(key(a), book));

// Long names and what kind of text they are. "pd" = public domain. Anything else is copyrighted: the church must stay inside each
// publisher's quoting limits. The owner has the EHV permission (up to 1,000 verses, with "EHV" shown after the quotation).
const META = {
  AKJV: ['American King James Version', true], AMP: ['Amplified Bible', false], ASV: ['American Standard Version', true], BRG: ['BRG Bible (King James text)', true], CSB: ['Christian Standard Bible', false],
  EHV: ['Evangelical Heritage Version', false], ESV: ['English Standard Version', false], ESVUK: ['English Standard Version, Anglicised', false], GNV: ['Geneva Bible', true], GW: ["God's Word Translation", false],
  ISV: ['International Standard Version', false], JUB: ['Jubilee Bible 2000', false], KJ21: ['21st Century King James Version', false], KJV: ['King James Version', true], LEB: ['Lexham English Bible', false],
  MEV: ['Modern English Version', false], NASB: ['New American Standard Bible', false], NASB1995: ['New American Standard Bible 1995', false], NET: ['New English Translation', false], NIV: ['New International Version', false],
  NIVUK: ['New International Version, Anglicised', false], NLT: ['New Living Translation', false], NLV: ['New Life Version', false], NOG: ['Names of God Bible', false], NRSV: ['New Revised Standard Version', false],
  NRSVUE: ['New Revised Standard Version, Updated Edition', false], WEB: ['World English Bible', true], YLT: ["Young's Literal Translation", true], BBE: ['Bible in Basic English', true],
};
const ONLINE = ['KJV', 'WEB', 'ASV', 'BBE']; // the old online service has these
const REPO = { owner: 'Zowesoft', repo: 'bible-database', branch: 'main' }; // where the translations are downloaded from
const IN_REPO = (id) => id !== 'BBE'; // every translation listed above except BBE has a file in that repository
const metaOf = (id) => ({ name: (META[id] || [id])[0], pd: !!(META[id] && META[id][1]) });

function create(getDir, opts = {}) { // getDir(): the folder the compressed translations live in
  const rawBase = opts.rawBase || `https://raw.githubusercontent.com/${REPO.owner}/${REPO.repo}/${REPO.branch}`;
  const cache = new Map(); // id -> { book: { chapter: { verse: text } } }, the last few used
  const dir = () => { const d = getDir(); fs.mkdirSync(d, { recursive: true }); return d; };
  const fileOf = (id) => path.join(dir(), id + '.json.gz');

  function installed() {
    try { return fs.readdirSync(dir()).map((f) => /^([A-Z0-9]{2,12})\.json\.gz$/.exec(f)).filter(Boolean).map((m) => m[1]).sort(); } catch (e) { return []; }
  }
  function list() {
    const have = new Set(installed());
    const ids = [...new Set([...Object.keys(META), ...ONLINE, ...have])];
    return ids.map((id) => ({ id, ...metaOf(id), offline: have.has(id), online: ONLINE.includes(id), inRepo: IN_REPO(id) }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }
  const has = (id) => installed().includes(String(id).toUpperCase());

  function load(id) {
    id = String(id).toUpperCase();
    if (cache.has(id)) { const d = cache.get(id); cache.delete(id); cache.set(id, d); return d; }
    const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(fileOf(id))).toString('utf8'));
    cache.set(id, data);
    while (cache.size > 3) cache.delete(cache.keys().next().value); // keep memory small
    return data;
  }

  // ---- finding a passage from what was typed
  function parseRef(q) {
    let s = String(q || '').trim().replace(/[.,]/g, ' ').replace(/\s+/g, ' ');
    s = s.replace(/^(first|1st)\s+/i, '1 ').replace(/^(second|2nd)\s+/i, '2 ').replace(/^(third|3rd)\s+/i, '3 ')
      .replace(/^iii\s+/i, '3 ').replace(/^ii\s+/i, '2 ').replace(/^i\s+(?=[a-z])/i, '1 ');
    const m = /^(.*?[a-z])\s*(\d.*)$/i.exec(s);
    if (!m) return null;
    const bk = key(m[1]);
    let book = BOOK_BY_KEY.get(bk);
    if (!book && bk.length >= 3) { const c = BOOKS.filter((b) => key(b).startsWith(bk)); if (c.length === 1) book = c[0]; } // a unique beginning is enough
    if (!book) return null;
    const rest = m[2].trim();
    // Books with one chapter: "Jude 24" and "3 John 4-6" mean verses of chapter 1. ("Jude 1" still means the whole chapter.)
    if (SINGLE.has(book) && !rest.includes(':')) {
      const one = /^(\d+)(?:\s*[-\u2013\u2014]\s*(\d+))?$/.exec(rest);
      if (one) { const a = Number(one[1]); if (one[2] === undefined && a === 1) return { book, ch1: 1, v1: null, ch2: 1, v2: null }; return { book, ch1: 1, v1: a, ch2: 1, v2: one[2] === undefined ? a : Number(one[2]) }; }
    }
    const r = /^(\d+)(?:\s*[: ]\s*(\d+)(?:\s*[-\u2013\u2014]\s*(?:(\d+)\s*:\s*)?(\d+))?)?$/.exec(rest);
    if (!r) return null;
    const ch = Number(r[1]);
    if (r[2] === undefined) return { book, ch1: ch, v1: null, ch2: ch, v2: null };              // a whole chapter
    const v1 = Number(r[2]);
    if (r[4] === undefined) return { book, ch1: ch, v1, ch2: ch, v2: v1 };                       // one verse
    return { book, ch1: ch, v1, ch2: r[3] ? Number(r[3]) : ch, v2: Number(r[4]) };              // a range
  }
  const numKeys = (o) => Object.keys(o || {}).map(Number).filter((n) => n > 0).sort((a, b) => a - b);

  function fetchPassage(q, id) { // the same answer shape as the online service gives
    const p = parseRef(q);
    if (!p) throw new Error(`Could not find "${String(q).trim()}". Try something like John 3:16 or Romans 8:28-30.`);
    const data = load(id), bookData = data[p.book];
    if (!bookData) throw new Error(`Could not find "${String(q).trim()}".`);
    const out = [];
    for (let c = p.ch1; c <= p.ch2; c++) {
      const chap = bookData[String(c)];
      if (!chap) continue;
      const vs = numKeys(chap);
      const from = c === p.ch1 && p.v1 !== null ? p.v1 : 1;
      const to = c === p.ch2 && p.v2 !== null ? p.v2 : (vs.length ? vs[vs.length - 1] : 0);
      for (let v = from; v <= to; v++) if (chap[String(v)] !== undefined) out.push({ chapter: c, verse: v, text: String(chap[String(v)]) });
    }
    if (!out.length) throw new Error(`Could not find "${String(q).trim()}" in this translation.`);
    const first = out[0], last = out[out.length - 1];
    const whole = p.v1 === null;
    const reference = whole ? `${p.book} ${p.ch1}` : p.ch1 === p.ch2 ? `${p.book} ${first.chapter}:${first.verse}${last.verse > first.verse ? '-' + last.verse : ''}` : `${p.book} ${first.chapter}:${first.verse}-${last.chapter}:${last.verse}`;
    const spoken = out.filter((v) => v.text.trim());
    return {
      reference, text: spoken.map((v) => v.text).join(' '), translation: String(id).toUpperCase(),
      book: p.book, chapter: first.chapter, firstVerse: first.verse, lastVerse: last.verse,
      verses: out.map((v) => ({ verse: v.verse, chapter: v.chapter, text: v.text })), // a verse a translation leaves out has empty text
    };
  }

  // ---- importing
  const clean = (s) => String(s).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/\[[a-z]\]/g, '').replace(/\s+/g, ' ').trim();
  function convert(raw) { // -> { ok, data, error }
    const out = {};
    let verses = 0;
    for (const [name, chapters] of Object.entries(raw || {})) {
      const book = BOOK_BY_KEY.get(key(name));
      if (!book) return { ok: false, error: `unknown book "${name}"` };
      out[book] = {};
      for (const [ch, vs] of Object.entries(chapters || {})) {
        out[book][ch] = {};
        for (const [v, text] of Object.entries(vs || {})) { out[book][ch][v] = clean(text); if (out[book][ch][v]) verses++; }
      }
    }
    if (Object.keys(out).length !== 66) return { ok: false, error: `has ${Object.keys(out).length} books, not 66` };
    if (verses < 29000) return { ok: false, error: `only ${verses} verses (a whole Bible has about 31,000)` };
    return { ok: true, data: out, verses };
  }
  function findSources(root, depth = 3) {
    const found = [];
    const walk = (d, n) => {
      let items; try { items = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
      for (const it of items) {
        const p = path.join(d, it.name);
        if (it.isDirectory()) { if (n > 0 && !/_books$/.test(it.name) && it.name !== 'node_modules') walk(p, n - 1); continue; }
        let m = /^([A-Za-z0-9]{2,12})_bible\.json$/.exec(it.name);
        if (m) { found.push({ id: m[1].toUpperCase(), file: p, gz: false }); continue; }
        m = /^([A-Z0-9]{2,12})\.json\.gz$/.exec(it.name);
        if (m) found.push({ id: m[1], file: p, gz: true });
      }
    };
    walk(root, depth);
    const byId = new Map(); found.forEach((f) => { if (!byId.has(f.id)) byId.set(f.id, f); });
    return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  }
  async function importFrom(root, onProgress) {
    const sources = findSources(root);
    const result = { added: [], skipped: [], found: sources.length };
    let n = 0;
    for (const src of sources) {
      n++;
      try {
        const buf = fs.readFileSync(src.file);
        const raw = JSON.parse((src.gz ? zlib.gunzipSync(buf) : buf).toString('utf8'));
        const c = convert(raw);
        if (!c.ok) { result.skipped.push({ id: src.id, why: c.error }); }
        else {
          const tmp = fileOf(src.id) + '.tmp';
          fs.writeFileSync(tmp, zlib.gzipSync(Buffer.from(JSON.stringify(c.data)), { level: 6 }));
          fs.renameSync(tmp, fileOf(src.id)); // whole file or nothing
          cache.delete(src.id);
          result.added.push(src.id);
        }
      } catch (e) { result.skipped.push({ id: src.id, why: e.message }); }
      if (onProgress) onProgress({ done: n, total: sources.length, id: src.id });
      await new Promise((r) => setImmediate(r)); // let the screen breathe
    }
    return result;
  }
  // Download one translation from the repository, check it, clean it and keep it. The picked id must be one we know (so nothing odd is ever fetched).
  async function download(id, onProgress) {
    id = String(id || '').toUpperCase();
    if (!/^[A-Z0-9]{2,12}$/.test(id) || !META[id] || !IN_REPO(id)) throw new Error('That translation is not available to download.');
    const url = `${rawBase}/${id}/${id}_bible.json`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 120000);
    try {
      let res;
      try { res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'Redcast' } }); }
      catch (e) { throw new Error('Could not reach GitHub. Check the internet connection and try again.'); }
      if (res.status === 404) throw new Error(`${id} is not in the repository.`);
      if (!res.ok) throw new Error(`GitHub had a problem (${res.status}). Try again in a minute.`);
      const total = Number(res.headers.get('content-length')) || 0;
      const chunks = []; let got = 0;
      const reader = res.body.getReader();
      for (;;) {
        let r;
        try { r = await reader.read(); } catch (e) { throw new Error('The download stopped part way. Check the internet connection and try again.'); }
        if (r.done) break;
        chunks.push(Buffer.from(r.value)); got += r.value.length;
        if (got > 60e6) throw new Error('That file is much bigger than expected, so it was not used.');
        if (onProgress && total) onProgress({ id, pct: Math.min(99, Math.round((got / total) * 100)) });
      }
      if (total && got < total) throw new Error('The download was cut short. Try again.');
      let raw;
      try { raw = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { throw new Error('The downloaded file was not a Bible file.'); }
      const c = convert(raw);
      if (!c.ok) throw new Error(`The downloaded ${id} file could not be used (${c.error}).`);
      const tmp = fileOf(id) + '.tmp';
      fs.writeFileSync(tmp, zlib.gzipSync(Buffer.from(JSON.stringify(c.data)), { level: 6 }));
      fs.renameSync(tmp, fileOf(id)); // whole file or nothing
      cache.delete(id);
      if (onProgress) onProgress({ id, pct: 100 });
      return { id, verses: c.verses };
    } finally { clearTimeout(timer); }
  }
  function remove(id) { try { fs.unlinkSync(fileOf(String(id).toUpperCase())); cache.delete(String(id).toUpperCase()); return true; } catch (e) { return false; } }

  return { list, has, fetchPassage, importFrom, download, remove, parseRef, installed, repoUrl: (id) => `${rawBase}/${id}/${id}_bible.json` };
}
module.exports = { create, BOOKS, ONLINE, REPO, metaOf };
