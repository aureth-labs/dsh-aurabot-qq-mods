// 公历固定节日/纪念日数据：只按公历月日定义，跨年复用。
// 字段：key（唯一标识）、month、day、name、origin（一句话来历）。
export const SOLAR_FESTIVALS = [
  { key: 'new-year', month: 1, day: 1, name: '元旦', origin: '公历1月1日，是世界多数国家通行的新年第一天。' },
  { key: 'valentines-day', month: 2, day: 14, name: '情人节', origin: '公历2月14日，又称圣瓦伦丁节，是表达爱意的日子。' },
  { key: 'womens-day', month: 3, day: 8, name: '妇女节', origin: '公历3月8日，国际劳动妇女节，纪念女性争取平等权利的斗争。' },
  { key: 'arbor-day', month: 3, day: 12, name: '植树节', origin: '公历3月12日，中国法定的植树造林、绿化祖国的节日。' },
  { key: 'labour-day', month: 5, day: 1, name: '劳动节', origin: '公历5月1日，国际劳动节，纪念工人阶级争取权益的运动。' },
  { key: 'childrens-day', month: 6, day: 1, name: '儿童节', origin: '公历6月1日，国际儿童节，保障儿童权益、祝愿儿童快乐成长。' },
  { key: 'party-founding-day', month: 7, day: 1, name: '建党节', origin: '公历7月1日，中国共产党成立纪念日。' },
  { key: 'army-day', month: 8, day: 1, name: '建军节', origin: '公历8月1日，中国人民解放军建军纪念日，源自南昌起义。' },
  { key: 'teachers-day', month: 9, day: 10, name: '教师节', origin: '公历9月10日，中国教师节，表达对教师的尊敬与感谢。' },
  { key: 'national-day', month: 10, day: 1, name: '国庆节', origin: '公历10月1日，中华人民共和国成立纪念日。' },
  { key: 'double-tenth', month: 10, day: 10, name: '双十节', origin: '公历10月10日，辛亥革命纪念日，又称“双十节”。' },
  { key: 'national-memorial-day', month: 12, day: 13, name: '国家公祭日', origin: '公历12月13日，南京大屠杀死难者国家公祭日，铭记历史、缅怀同胞。' },
  { key: 'christmas-eve', month: 12, day: 24, name: '平安夜', origin: '公历12月24日，圣诞节前夜，有互赠苹果、团聚祈福的习俗。' },
  { key: 'christmas-day', month: 12, day: 25, name: '圣诞节', origin: '公历12月25日，庆祝耶稣诞生的传统节日。' }
];
