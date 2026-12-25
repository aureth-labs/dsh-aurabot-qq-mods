// 农历节日数据：按农历月日定义，每年公历日期不同，查询时经 lunar-javascript 转换。
// 字段：key（唯一标识）、month（农历月）、day（农历日）。
// 除夕按农历腊月最后一天计算，因此单独标记为 lastDayOfMonth。
export const LUNAR_FESTIVALS = [
  { key: 'spring-festival', month: 1, day: 1, name: '春节', origin: '农历新年的第一天，是中国最隆重的传统佳节，象征辞旧迎新与阖家团圆。' },
  { key: 'lantern-festival', month: 1, day: 15, name: '元宵节', origin: '农历正月十五，又称上元节，有赏灯、吃元宵、猜灯谜的传统。' },
  { key: 'dragon-boat-festival', month: 5, day: 5, name: '端午节', origin: '农历五月初五，相传为纪念屈原，有赛龙舟、吃粽子的习俗。' },
  { key: 'qixi-festival', month: 7, day: 7, name: '七夕', origin: '农历七月初七，源于牛郎织女的传说，被视为中国的情人节。' },
  { key: 'ghost-festival', month: 7, day: 15, name: '中元节', origin: '农历七月十五，又称盂兰盆节，是祭祀先祖、追思亲人的传统节日。' },
  { key: 'mid-autumn-festival', month: 8, day: 15, name: '中秋节', origin: '农历八月十五，以月圆喻团圆，有赏月、吃月饼的习俗。' },
  { key: 'double-ninth-festival', month: 9, day: 9, name: '重阳节', origin: '农历九月初九，有登高、赏菊、敬老的传统，又称老人节。' },
  { key: 'laba-festival', month: 12, day: 8, name: '腊八节', origin: '农历腊月初八，有喝腊八粥的习俗，是春节前的传统节点。' },
  { key: 'new-year-eve', month: 12, day: -1, lastDayOfMonth: true, name: '除夕', origin: '农历一年的最后一天，家人团聚守岁，迎接新年到来。' }
];

// lunar-javascript 的 Lunar 没有“当月天数”方法；除夕按农历腊月的最后一天计算。
// 实现：只要当前是腊月，且下一天进入正月，今天就是除夕（可能是廿九或三十）。
export function matchLunarFestival(lunar, item, tomorrowLunar) {
  if (lunar.getMonth() !== item.month) return false;
  if (item.lastDayOfMonth) {
    return Boolean(tomorrowLunar && tomorrowLunar.getMonth() === 1 && tomorrowLunar.getDay() === 1);
  }
  return lunar.getDay() === item.day;
}
