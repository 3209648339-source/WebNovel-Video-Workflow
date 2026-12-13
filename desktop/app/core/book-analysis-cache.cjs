'use strict';

const readingKinds = new Set(['synopsis','entrance','setup','knowledge','advantageStart','advantagePayoff','portrait','bond','transfer']);
const kinds = new Set(['pitch','world','people','relation','hook','chapter','beat','ending','expect','device','craft','trend',...readingKinds]);
const tones=new Set(['pressure','setback','turn','payoff','relief','suspense']);
function validLocation(n) {
  return n && typeof n.ref==='string' && /^(I|B|G|[CTFV][123])$/.test(n.ref) &&
    typeof n.anchor==='string' && n.anchor.length>=2 && n.anchor.length<=24 &&
    (!n.ref.startsWith('V') || Number.isSafeInteger(n.page) && Number.isSafeInteger(n.pages) && n.page>0 && n.page<=n.pages);
}
const location=n=>({ref:n.ref,anchor:n.anchor,...(n.ref.startsWith('V')?{page:n.page,pages:n.pages}:{})});
const bookIds = new Map([
  ['fanqie', /^[1-9]\d{4,22}$/],
  ['qidian', /^[1-9]\d{4,22}$/],
  ['jinjiang', /^[1-9]\d{2,19}$/],
  ['qimao', /^[1-9]\d{0,16}$/],
  ['shuqi', /^[1-9]\d{3,14}$/],
  ['zongheng', /^[1-9]\d{1,15}$/],
  ['faloo', /^[1-9]\d{2,10}$/]
]);
function bookAnalysisCache(db, owner, args) {
  if (!owner || typeof args.bookId!=='string' || !bookIds.get(args.platform)?.test(args.bookId) ||
      !/^[a-f0-9]{64}$/.test(args.key)) throw Error('作品分析索引无效。');
  const key = [owner, args.platform, args.bookId, args.key];
  const cutoff = Date.now() - 90 * 86400000;
  db.exec('CREATE TABLE IF NOT EXISTS book_source_notes (owner TEXT, platform TEXT, book TEXT, evidence TEXT, checked INTEGER NOT NULL, notes TEXT NOT NULL, PRIMARY KEY(owner,platform,book,evidence))');
  if (args.notes === undefined) {
    const row = db.prepare('SELECT notes FROM book_source_notes WHERE owner=? AND platform=? AND book=? AND evidence=? AND checked>=?').get(...key,cutoff);
    return row ? JSON.parse(row.notes) : [];
  }
  if (!Array.isArray(args.notes) || !args.notes.length || args.notes.length>24 || args.notes.some(n=>
    !validLocation(n) || !kinds.has(n.kind) || (n.kind==='trend')!==(n.ref==='G') ||
    typeof n.text !== 'string' || n.text.length<6 || n.text.length>500 ||
    (readingKinds.has(n.kind) && (!/^[CV][123]$/.test(n.ref) || !['observed','unseen'].includes(n.status))) ||
    (n.also !== undefined && (!readingKinds.has(n.kind) || !Array.isArray(n.also) ||
      n.also.length>2 || !n.also.every(x=>validLocation(x) && /^[CV][123]$/.test(x.ref)))))) throw Error('作品笔记包含无效依据。');
  const notes=args.notes.map(n=>({...location(n),kind:n.kind,text:n.text,
    ...(typeof n.heading==='string' && n.heading.length<=30 && {heading:n.heading}),
    ...(n.kind==='beat' && tones.has(n.tone) && {tone:n.tone}),
    ...(readingKinds.has(n.kind) && {status:n.status}),...(n.also?.length && {also:n.also.map(location)})}));
  db.prepare('DELETE FROM book_source_notes WHERE checked<?').run(cutoff);
  db.prepare('INSERT OR REPLACE INTO book_source_notes VALUES(?,?,?,?,?,?)').run(...key,Date.now(),JSON.stringify(notes));
  return true;
}
module.exports={bookAnalysisCache};

