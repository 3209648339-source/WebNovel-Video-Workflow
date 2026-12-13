'use strict';
const {isPackagedObservation,isPackagedSnapshot}=require('./bookstore-legacy-batches.cjs');
const {offset}=require('./qimao-ranking.cjs');
const ready=new WeakSet();
function init(db){
  if(ready.has(db))return;
  db.exec('CREATE TABLE IF NOT EXISTS bookstore_board_days(platform TEXT,book TEXT,title TEXT,author TEXT,day TEXT,at TEXT NOT NULL,rank INTEGER NOT NULL,value INTEGER NOT NULL,url TEXT NOT NULL,PRIMARY KEY(platform,book,title,author,day));');
  ready.add(db);
}
function remember(db,snapshot){
  if(isPackagedSnapshot(snapshot))return;
  init(db);
  const write=db.prepare('INSERT INTO bookstore_board_days VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(platform,book,title,author,day) DO UPDATE SET at=excluded.at,rank=excluded.rank,value=excluded.value,url=excluded.url WHERE excluded.at>=bookstore_board_days.at');
  for(const b of snapshot.items){
    const value=b.popularity ?? b.weeklyRewards;
    if(!Number.isSafeInteger(value) || value<0 ||
       isPackagedObservation(snapshot.platform,b.id,b.popularityObservedAt || b.metricObservedAt,value))continue;
    write.run(snapshot.platform,b.id,b.title,b.author,snapshot.asOf,snapshot.fetchedAt,b.rank,value,b.popularitySourceUrl || b.metricSourceUrl || b.sourceUrl);
  }
}
function readings(db,b,s){
  init(db);
  return db.prepare('SELECT day,value,url,at FROM bookstore_board_days WHERE platform=? AND book=? AND title=? AND author=? AND day<=? AND at<=? ORDER BY day').all(b.platform,b.id,b.title,b.author,s.asOf,s.fetchedAt)
    .filter(p=>!isPackagedObservation(b.platform,b.id,p.at,p.value));
}
function dailyChanges(points, previous, field, weekStart) {
  let prior = previous;
  return points.map(point => {
    const comparableDate = prior && offset(point.day, -1) === prior.day;
    const changeBasis = point[field] == null ? 'missing' :
      comparableDate && weekStart && weekStart(point.day) !== weekStart(prior.day) ? 'new-week' :
      !comparableDate || prior[field] == null ? 'missing-previous' : 'comparable';
    const dailyChange = changeBasis === 'comparable' ? point[field] - prior[field] : null;
    const dailyChangePercent = dailyChange != null && prior[field] > 0 ? 100 * dailyChange / prior[field] : null;
    prior = point;
    return {...point, changeBasis, dailyChange, dailyChangePercent};
  });
}
module.exports={init,remember,readings,dailyChanges};
