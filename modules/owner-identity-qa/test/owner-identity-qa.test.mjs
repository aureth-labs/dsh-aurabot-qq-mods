import assert from 'node:assert/strict';
import mod from '../index.js';

// 模拟插件 api：设置可注入，消息处理函数与回复可被捕获。
function makeApi(settings = {}) {
  const replies = [];
  const handlers = [];
  const rules = [];
  const api = {
    settings: () => ({ ...settings }),
    reply: async (_msg, text) => { replies.push(text); return true; },
    on: (name, fn) => { if (name === 'message') handlers.push(fn); },
    rule: (fn) => { rules.push(fn); },
    log: { info() {}, warn() {}, debug() {}, error() {} }
  };
  return { api, replies, handlers, rules };
}

const msg = (text) => ({ text, kind: 'group', chatId: 'group:1', userId: '2' });

async function ask(harness, text) {
  let handled = false;
  for (const fn of harness.handlers) {
    const result = await fn(msg(text));
    if (result === true) handled = true;
  }
  return { handled, answers: harness.replies };
}

// 1. 元信息一致
assert.equal(mod.id, 'owner-identity-qa');
assert.equal(mod.api, 1);
assert.equal(mod.version, '1.1.0');
assert.equal(typeof mod.setup, 'function');
assert.deepEqual(Object.keys(mod.defaults.styles).sort(), ['bio', 'isMaster', 'name', 'qq', 'title', 'who']);

// 2. 三类重点话术 + 名字/称呼 + 英文，群聊私聊同一路径
{
  const h = makeApi();
  await mod.setup(h.api);
  for (const q of ['你的主人是谁？', '谁养的你', 'who is your master?']) {
    const { handled, answers } = await ask(h, q);
    assert.ok(handled, `未接管：${q}`);
    assert.match(answers.at(-1), /久言/);
  }
  assert.match((await ask(h, '你是谁的机器人？')).answers.at(-1), /久言/);
  assert.match((await ask(h, '你主人叫什么？')).answers.at(-1), /久言/);
  assert.match((await ask(h, '怎么称呼你主人？')).answers.at(-1), /老大/);
  assert.match((await ask(h, '你主人 QQ 号是多少？')).answers.at(-1), /8367672/);
  assert.match((await ask(h, "what is your master's name?")).answers.at(-1), /久言/);
}

// 3. 无关问题交回主流程，不回复
{
  const h = makeApi();
  await mod.setup(h.api);
  const { handled, answers } = await ask(h, '今天天气怎么样？');
  assert.equal(handled, false);
  assert.equal(answers.length, 0);
}

// 4. 配置覆盖默认值，ownerExtra 生效，事实不漂移
{
  const h = makeApi({ ownerName: '测试主人', ownerTitle: '老板', ownerQq: '123456', ownerExtra: '爱喝咖啡', strict: true });
  await mod.setup(h.api);
  const ownerAns = (await ask(h, '你的主人是谁？')).answers.at(-1);
  const nameAns = (await ask(h, '你主人叫什么？')).answers.at(-1);
  const titleAns = (await ask(h, '怎么称呼你主人？')).answers.at(-1);
  const qqAns = (await ask(h, '你主人 QQ 号是多少？')).answers.at(-1);
  assert.ok(ownerAns.includes('测试主人'));
  assert.ok(ownerAns.includes('爱喝咖啡')); // 配了 ownerExtra，泛问必附
  assert.ok(nameAns.includes('测试主人'));
  assert.ok(titleAns.includes('老板'));
  assert.ok(qqAns.includes('123456'));
  for (const text of [ownerAns, nameAns, titleAns, qqAns]) {
    assert.ok(!text.includes('久言'));
    assert.ok(!text.includes('8367672'));
  }
}

// 5. styles 新键 who / isMaster / qq 生效，strict=true 原样输出
{
  const h = makeApi({ strict: true, styles: {
    who: ['WHO:{ownerName}/{ownerQq}'],
    isMaster: ['MASTER:{ownerName}'],
    qq: ['QQ:{ownerQq}']
  } });
  await mod.setup(h.api);
  assert.equal((await ask(h, '你的主人是谁？')).answers.at(-1), 'WHO:久言/8367672');
  assert.equal((await ask(h, '你是谁的机器人？')).answers.at(-1), 'MASTER:久言');
  assert.equal((await ask(h, '你主人 QQ 号是多少？')).answers.at(-1), 'QQ:8367672');
}

// 6. 旧键 owner 兼容映射到 who
{
  const h = makeApi({ strict: true, styles: { owner: ['OLD:{ownerName}'] } });
  await mod.setup(h.api);
  assert.equal((await ask(h, '你的主人是谁？')).answers.at(-1), 'OLD:久言');
}

// 7. 带权随机：Math.random=0 时命中第一条；同一组连问因上一条权重置 0 而命中下一条
{
  const realRandom = Math.random;
  Math.random = () => 0;
  try {
    const h = makeApi({ strict: true, styles: { name: [
      { text: '甲{ownerName}', weight: 1 },
      { text: '乙{ownerName}', weight: 1 },
      { text: '丙{ownerName}', weight: 1 }
    ] } });
    await mod.setup(h.api);
    const first = (await ask(h, '你主人叫什么？')).answers.at(-1);
    const second = (await ask(h, '你主人叫什么？')).answers.at(-1);
    const third = (await ask(h, '你主人叫什么？')).answers.at(-1);
    assert.ok(['甲久言', '乙久言', '丙久言'].includes(first));
    assert.notEqual(second, first); // 上一条权重置 0，必换一条
    assert.notEqual(third, second); // 再次避开刚用过的那条
  } finally {
    Math.random = realRandom;
  }
}

// 8. 内置话术连续追问避开上一条；strict=false 允许语气点缀但不改事实
{
  const h = makeApi();
  await mod.setup(h.api);
  let prev = null;
  for (let i = 0; i < 8; i += 1) {
    const cur = (await ask(h, '你是谁的机器人？')).answers.at(-1);
    assert.match(cur, /久言/);
    if (prev !== null) assert.notEqual(cur, prev, '连续两次不应一字不差');
    prev = cur;
  }
}

// 9. rule 里的事实与配置一致，主模型不会拿到错误基线
{
  const h = makeApi({ ownerName: '阿星', ownerQq: '999' });
  await mod.setup(h.api);
  const rule = h.rules[0]();
  assert.match(rule, /阿星/);
  assert.match(rule, /999/);
}

console.log('owner-identity-qa: 9 组断言全部通过');
