'use strict';

// Original site links are independent of the source used to fill the board.
const RANKING_BOARDS = {
  novel: [
    ['fanqie-public', '番茄', 'https://fanqienovel.com/rank'],
    ['qidian-public', '起点', 'https://www.qidian.com/rank/yuepiao/'],
    ['jinjiang-monthly', '晋江', require('./jinjiang-ranking.cjs').MONTHLY_URL],
    ['qimao-public', '七猫', require('./qimao-ranking.cjs').SOURCE],
    ['shuqi-subscribe', '书旗', require('./shuqi-subscribe.cjs').BOARDS.all.url, null, 'shuqi', 'legacy'],
    [require('./shuqi-popularity.cjs').ID, '书旗', require('./shuqi-popularity.cjs').SOURCE],
    [require('./zongheng-ranking.cjs').ID, '纵横', require('./zongheng-ranking.cjs').SOURCE],
    [require('./faloo-ranking.cjs').ID, '飞卢', require('./faloo-ranking.cjs').SOURCE]
  ],
  media: [
    ['douyin-hot', '抖音', 'https://www.douyin.com/hot', null, 'douyin'],
    ['tikhub-xiaohongshu', '小红书', 'https://www.xiaohongshu.com/explore', null, 'xiaohongshu'],
    ['bilibili-ranking', '哔哩哔哩', 'https://www.bilibili.com/v/popular/all', null, 'bilibili'],
    ['weibo-hot', '微博', 'https://s.weibo.com/top/summary', null, 'weibo'],
    ['uapi-zhihu', '知乎', 'https://www.zhihu.com/hot', null, 'zhihu'],
    ['baidu-hot', '百度', 'https://top.baidu.com/board?tab=realtime', null, 'baidu'],
    ['toutiao-hot', '今日头条', 'https://www.toutiao.com/', null, 'toutiao']
  ]
};

const PUBLIC_MEDIA_ALTERNATES = {
  bilibili: 'bilibili-ranking',
  weibo: 'weibo-hot',
  zhihu: 'uapi-zhihu',
  xiaohongshu: 'uapi-xiaohongshu'
};

function rankingBoards() {
  return Object.fromEntries(
    Object.entries(RANKING_BOARDS).map(([kind, rows]) => [
      kind,
      rows.map(([id, name, url, limitation, platform, legacy]) => ({
        id,
        name,
        url,
        ...(legacy ? { legacy: true } : {}),
        sourceId: limitation
          ? null
          : platform && !['douyin', 'baidu', 'toutiao', 'x', 'youtube'].includes(platform)
            ? 'tikhub-' + platform
            : id,
        ...(limitation ? { limitation } : {}),
        ...(platform ? { searchPlatform: platform } : {}),
        ...(platform && !limitation && !['douyin', 'baidu', 'toutiao'].includes(platform)
          ? { sharedPlatform: platform }
          : {}),
        ...(['x', 'youtube'].includes(platform) ? { sourceOnly: true } : {}),
        ...(PUBLIC_MEDIA_ALTERNATES[platform]
          ? { fallbackSourceId: PUBLIC_MEDIA_ALTERNATES[platform] }
          : {})
      }))
    ])
  );
}

function rankingPage(id) {
  if (id === 'qimao-public') return 'https://www.qimao.com/paihang/';
  if (id === 'novelcatch') return 'https://novelcatch.com/mcp';
  if (id === 'novelcatch-short') return 'https://novelcatch.com/short';
  return Object.values(RANKING_BOARDS)
    .flat()
    .find((row) => row[0] === id)?.[2];
}

function isOfficialRemoteRanking(id) {
  return ['x-trends', 'youtube-charts', 'tikhub-x', 'likepolling-youtube-us'].includes(id);
}

const TIKHUB_MEDIA_RANK_PAGES = new Map(
  RANKING_BOARDS.media
    .filter(
      ([, , , limitation, platform]) =>
        !limitation && !['baidu', 'toutiao', 'youtube'].includes(platform)
    )
    .map(([, , url, , platform]) => ['tikhub-' + platform, url])
);
const tikhubMediaRankPage = (id) => TIKHUB_MEDIA_RANK_PAGES.get(id);

module.exports = { rankingBoards, rankingPage, tikhubMediaRankPage, isOfficialRemoteRanking };
