/**
 * world-link / lib/data.mjs
 * -------------------------------------------------------------------------
 * 世界数值表。这些数是从房间服务端 server.mjs 的常量抄过来的，两边必须一致，
 * 否则「她算出来该去做的事」和「服务端认的结果」会对不上。
 *
 * 时间口径：1 现实秒 = 1 游戏分钟，1440 游戏分钟 = 一天（约 24 现实分钟）。
 * 单位口径：坐标米（世界边界 ±90），金币枚，饱食度 0–100。
 *
 * 改这里之前先去 server.mjs 确认原值；test/sim.test.mjs 会守「数值不越界」。
 */

export const TIME = {
  minutesPerDay: 1440,
  /** 服务端 MOVE_SPEED = 1.15 m/s */
  moveSpeed: 1.15,
};

export const LIMITS = {
  /** 世界边界：坐标夹在 ±90 */
  bound: 90,
  /** 采集/交互距离 3 米 */
  interact: 3,
  /** 摆放/建造距离 5 米 */
  buildRange: 5,
  /** 每人最多几间房子 */
  houseLimit: 4,
};

/** 饥饿（server.mjs 的 HUNGER 段） */
export const HUNGER = {
  max: 100,
  /** 每分钟掉多少：一天约 23 点，四天多才饿空 */
  perMinute: 0.016,
  /** 低于这个开始喊饿 */
  hungryAt: 35,
  /** 低于这个服务端会替她自动进食 */
  autoEatAt: 18,
  /** 低于这个走路速度减半 */
  weakAt: 10,
};

/** 各种吃的补多少饱食（也决定「先吃哪个」：值越大越优先） */
export const FOOD_VALUE = {
  cake: 100, pie: 88, soup: 85, cooked_fish: 80, noodle: 78, bread: 72,
  fish_rare: 62, salad: 60, fish_common: 46, honey: 40, tea: 34, juice: 30,
  mushroom: 26, egg: 20, wheat: 20, berry: 16, weed: 12,
};

export const FOOD_LABEL = {
  cake: '一块蛋糕', pie: '一块果派', soup: '一碗汤', cooked_fish: '一条烤鱼',
  noodle: '一碗面', bread: '一个面包', fish_rare: '一条稀有的鱼', salad: '一盘沙拉',
  fish_common: '一条鱼', honey: '一口蜂蜜', tea: '一杯茶', juice: '一杯果汁',
  mushroom: '一朵蘑菇', egg: '一个鸡蛋', wheat: '一把麦穗', berry: '一把浆果', weed: '一撮水草',
};

export const FOOD_IDS = Object.keys(FOOD_VALUE);

/** 湖边喝水回多少饱食（每秒一次上限，实际冷却 8 秒） */
export const DRINK_FULLNESS = 6;

/** 小鱼杂货铺：卖价（金币）。坐标 (12,56)，柜台 3 米内才能交易 */
export const SHOP_POS = { x: 12, z: 56, name: '小鱼杂货铺' };

export const SHOP_ITEMS = {
  egg: 3, juice: 4, bread: 5, tea: 6, salad: 7, mushroom: 4, honey: 6,
  soup: 8, noodle: 9, pie: 11, cake: 14,
  bait: 2,
  seed_wheat: 3, seed_flower: 3, seed_berry: 3,
  plank: 3, brick: 3, rope: 4,
  lamp: 9, chair: 7, bed: 15, wind_chime: 8,
  rod: 12,
};

/** 杂货铺收货价（金币）：把采到的东西卖回去 */
export const SELL_PRICES = {
  wood: 1, stone: 1, fiber: 1, flower: 2, berry: 2, wheat: 2,
  shell: 3, ore: 4, fish_common: 4, fish_rare: 9, junk: 1,
  mushroom: 2, reed: 1, cotton: 2, clay: 1, honey: 5,
  plank: 2, brick: 2, rope: 2, weed: 1, cooked_fish: 7,
};

/** 加工：原料 → 加工件 */
export const CRAFT_RECIPES = {
  plank: { wood: 2 },
  brick: { stone: 2, clay: 1 },
  rope: { fiber: 3 },
};

/** 建造配方：材料全部来自采集/加工，不出现拿不到的物品 */
export const BUILD_RECIPES = {
  house: { wood: 10 },
  workbench: { plank: 4, stone: 2 },
  stove: { brick: 4, stone: 2 },
  fence: { plank: 2 },
  gate: { plank: 3, stone: 1 },
  campfire: { wood: 3, stone: 3 },
  bench: { plank: 3 },
  sign: { plank: 1 },
  bridge: { plank: 6, stone: 2 },
  dock: { plank: 8, rope: 2 },
  scarecrow: { plank: 2, fiber: 3, wheat: 2 },
  planter: { plank: 2, clay: 1, flower: 2 },
  chest: { plank: 4, rope: 1 },
  swing: { plank: 3, rope: 4 },
  lamp_post: { plank: 2, stone: 2, fiber: 2 },
  birdhouse: { plank: 2, reed: 2 },
};

/** 每种采集物敲几下碎、碎了出来什么 */
export const MINE_HP = {
  tree: 3, rock: 3, bush: 2, flower: 1, log: 3, berry: 2, mushroom: 1,
  wheat: 2, ore: 4, shell: 1, reed: 2, cotton: 2, clay: 3, hive: 2,
};

export const OBJECT_ITEM = {
  tree: 'wood', log: 'wood', rock: 'stone', bush: 'fiber', flower: 'flower',
  berry: 'berry', mushroom: 'mushroom', wheat: 'wheat', ore: 'ore',
  shell: 'shell', reed: 'reed', cotton: 'cotton', clay: 'clay', hive: 'honey',
};

/** 种植：种下到成熟多少游戏分钟，收几份 */
export const GROW_MINUTES = 120;
export const PLANT_SEEDS = {
  seed_wheat: { crop: 'wheat', yield: 2, label: '麦子' },
  seed_flower: { crop: 'flower', yield: 2, label: '花' },
  seed_berry: { crop: 'berry', yield: 2, label: '浆果' },
};

/** 做饭：灶上能做什么 */
export const KITCHEN_RECIPES = {
  salad: { need: { berry: 2, weed: 2 }, label: '一盘沙拉' },
  juice: { need: { berry: 3 }, label: '一杯果汁' },
  noodle: { need: { wheat: 2, egg: 1 }, label: '一碗面' },
  pie: { need: { wheat: 2, berry: 2 }, label: '一块果派' },
};

/** 地图：小镇与野外区（服务端 TOWN / WILD_ZONES） */
export const TOWN = {
  name: '肥鱼小镇',
  cx: 0, cz: 56, x1: -22, z1: 36, x2: 22, z2: 76,
  plaza: { x: 0, z: 56, r: 7 },
  plots: [
    { x: 13, z: 41 }, { x: -13, z: 41 }, { x: 13, z: 49 }, { x: -13, z: 49 },
    { x: 13, z: 63 }, { x: -13, z: 63 }, { x: 13, z: 71 }, { x: -13, z: 71 },
  ],
};

export const LAKE = { cx: 34, cz: -30, r: 26, band: 8, cooldownMs: 4000 };

export const WILD_ZONES = [
  { id: 'forest', name: '森林', kind: 'wood', cx: -54, cz: 54, r: 20 },
  { id: 'quarry', name: '采石场', kind: 'stone', cx: 54, cz: 42, r: 15 },
  { id: 'meadow', name: '草甸', kind: 'fiber', cx: -52, cz: 16, r: 13 },
  { id: 'field', name: '麦田', kind: 'wheat', cx: -52, cz: -44, r: 11 },
  { id: 'lakeside', name: '湖边', kind: 'fish', cx: 34, cz: -30, r: 26 },
];

export const zoneById = (id) => WILD_ZONES.find((z) => z.id === id) || null;

/** 服务端开局给多少钱（新档存档时的 wallet） */
export const START_COINS = 20;

/* ---------------------------------------------------------------- 小工具 */

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export const dist = (ax, az, bx, bz) => Math.hypot(Number(bx) - Number(ax), Number(bz) - Number(az));

/** 走到某点要多少游戏分钟（= 现实秒），按服务端 1.15 m/s */
export function travelMinutes(fromX, fromZ, toX, toZ) {
  const d = dist(fromX, fromZ, toX, toZ);
  return Math.max(1, Math.round(d / TIME.moveSpeed));
}

/** 现在是不是在湖边水岸带（离湖心距离落在 r±band 那圈里） */
export function shoreGap(x, z) {
  return Math.abs(dist(x, z, LAKE.cx, LAKE.cz) - LAKE.r);
}
