// 墨鲤全站领域类型定义（零静态假榜单，全部由云端接口实时驱动）

export interface NoticeItem {
  title: string;
  body: string;
  publishedAt: string;
}

export interface RankingEntry {
  rank: number;
  id: string;
  bookId?: string;
  platform?: string;
  boardId?: string;
  boardPeriod?: string;
  boardCollectedAt?: string;
  boardName?: string;
  kind?: 'novel' | 'media';
  snapshotId?: string;
  asOf?: string;
  fromCatalog?: boolean;
  coverUrl?: string;
  observedAt?: string;
  sourceMetric?: string;
  title: string;
  author?: string;
  category?: string;
  metric: string;
  metricPairs?: Array<{ label: string; value: string }>;
  delta?: string;
  deltaUp?: boolean;
  words?: string;
  status?: string;
  summary: string;
  tags: string[];
  url?: string;
  latestChapter?: string;
  boardTag?: string;
  goldenThree?: string[];
  sellingPoint?: string;
}

export interface BoardGroup {
  checkedAt?: string;
  lateSource?: string;
  id: string;
  name: string;
  kind: 'novel' | 'media';
  platform: string;
  sourceUrl?: string;
  metricName: string;
  updatedAt: string;
  collectedAt?: string;
  partial?: boolean;
  issue?: string;
  stale?: boolean;
  warnings?: string[];
  items: RankingEntry[];
}
