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
assert.equal(typeof mod.setup, 'function');

// 2. 默认触发：综合 / 名字 / 称呼 / QQ + 英文，群聊私聊同一路径
{
  const h = makeApi();
  await mod.setup(h.api);
  for (const q of ['你的主人是谁？', '你是谁的机器人', '谁养的你', 'who is your master?']) {
    const { handled, answers } = await ask(h, q);
    assert.ok(handled, `未接管：${q}`);
    const last = answers.at(-1);
    assert.match(last, /久言/);
  }
  const nameAsk = await ask(h, '你主人叫什么？');
  assert.match(nameAsk.answers.at(-1), /久言/);
  const qqAsk = await ask(h, '你主人 QQ 号是多少？');
  assert.match(qqAsk.answers.at(-1), /8367672/);
  const enAsk = await ask(h, "what is your master's name?");
  assert.match(enAsk.answers.at(-1), /久言/);
}

// 3. 无关问题交回主流程，不回复
{
  const h = makeApi();
  await mod.setup(h.api);
  const { handled, answers } = await ask(h, '今天天气怎么样？');
  assert.equal(handled, false);
  assert.equal(answers.length, 0);
}

// 4. 配置覆盖默认值，事实不漂移
{
  const h = makeApi({ ownerName: '测试主人', ownerTitle: '老板', ownerQq: '123456', extraBio: '爱喝咖啡', strict: true });
  await mod.setup(h.api);
  const ownerAns = (await ask(h, '你的主人是谁？')).answers.at(-1);
  const nameAns = (await ask(h, '你主人叫什么？')).answers.at(-1);
  const titleAns = (await ask(h, '怎么称呼你主人？')).answers.at(-1);
  const qqAns = (await ask(h, '你主人 QQ 号是多少？')).answers.at(-1);
  assert.ok(ownerAns.includes('测试主人'));
  assert.ok(ownerAns.includes('爱喝咖啡')); // 配了简介，泛问必附
  assert.ok(nameAns.includes('测试主人'));
  assert.ok(titleAns.includes('老板'));
  assert.ok(qqAns.includes('123456'));
  for (const text of [ownerAns, nameAns, titleAns, qqAns]) {
    assert.ok(!text.includes('久言'));
    assert.ok(!text.includes('8367672'));
  }
}

// 5. strict=true 原样输出，无句尾语气词；strict=false 允许点缀但不改事实
{
  const strict = makeApi({ strict: true, styles: { owner: ['主人是{ownerName}，号{ownerQq}'] } });
  await mod.setup(strict.api);
  const { answers } = await ask(strict, '你的主人是谁？');
  assert.equal(answers.at(-1), '主人是久言，号8367672');
}

// 6. 自定义话术原样使用（不足 3 条也不混入内置）；默认内置话术连续追问避开上一条
{
  const custom = makeApi({ strict: true, styles: { name: ['主人叫{ownerName}'] } });
  await mod.setup(custom.api);
  const a = await ask(custom, '你主人叫什么？');
  const b = await ask(custom, '你主人叫什么？');
  assert.equal(a.answers.at(-1), '主人叫久言');
  assert.equal(b.answers.at(-1), '主人叫久言');

  const builtin = makeApi({ strict: true });
  await mod.setup(builtin.api);
  let prev = null;
  for (let i = 0; i < 6; i++) {
    const cur = (await ask(builtin, '你主人叫什么？')).answers.at(-1);
    assert.match(cur, /久言/);
    if (prev !== null) assert.notEqual(cur, prev, '连续两次不应一字不差');
    prev = cur;
  }
}

// 7. rule 里的事实与配置一致，主模型不会拿到错误基线
{
  const h = makeApi({ ownerName: '阿星', ownerQq: '999' });
  await mod.setup(h.api);
  const rule = h.rules[0]();
  assert.match(rule, /阿星/);
  assert.match(rule, /999/);
}

console.log('owner-identity-qa: 7 组断言全部通过');
