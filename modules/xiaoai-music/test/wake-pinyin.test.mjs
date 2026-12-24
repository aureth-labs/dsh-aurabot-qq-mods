import test from 'node:test';
import assert from 'node:assert/strict';
import { matchWakePrefix, describeWakeMatch, validateWakeConfig } from '../lib/speaker/wake.mjs';
import { parseProbeCommand } from '../lib/speaker/probe.mjs';
const wake = { names: ['蓝蓝'], greetingNames: [] };
test('one name matches homophones without tones and preserves the original question', () => {
 for (const name of ['蓝蓝','兰兰','篮篮','懒懒']) {
  const result=parseProbeCommand('小爱同学，'+name+'，播放《测试歌曲》，好吗？',{sessionRouting:true,wakeConfig:wake});
  assert.deepEqual(result,{action:'ask-test',text:'播放《测试歌曲》，好吗？'});
  assert.equal(describeWakeMatch(name+'测试',wake).heardPinyin,'lan lan');
 }
 assert.equal(parseProbeCommand('兰兰',{sessionRouting:true,wakeConfig:wake}).action,'wake-ack');
 for (const text of ['今天兰兰怎么样','南南你好','浪浪你好','兰你好','lanland你好']) assert.equal(matchWakePrefix(text,wake),null,text);
});
test('explicit pronunciation handles polyphonic names without accepting arbitrary alternative readings', () => {
 const value={names:['重重'],greetingNames:[],primaryPinyin:'chong chong'};
 assert.ok(matchWakePrefix('虫虫你好',value));assert.equal(matchWakePrefix('中中你好',value),null);
 assert.throws(()=>validateWakeConfig({...value,primaryPinyin:'chong'}));
 assert.ok(matchWakePrefix('丁丁你好',{...wake,names:['蓝蓝','丁丁']}));
 assert.equal(matchWakePrefix('丁丁你好',wake),null);
});

test('homophones share one reading while retaining exact spelling and longest-prefix matching', () => {
  const value={names:['蓝蓝','兰兰','兰兰子'],greetingNames:[]};
  assert.equal(describeWakeMatch('普通文字',value).targetPinyin,'lan lan，lan lan zi');
  assert.equal(describeWakeMatch('兰兰你好',value).name,'兰兰');
  assert.equal(matchWakePrefix('篮篮子你好',value)[0],'篮篮子');
});

test('pinyin wake aliases work for all names, including tone marks, fullwidth and separated syllables', () => {
  const wakeConfig = { names: ['饼饼', '蓝蓝', '小绿', '重重', '蓝蓝子'], greetingNames: [],
    pronunciations: ['', '', '', 'chong chong', ''] };
  const parse = text => parseProbeCommand(text, { sessionRouting: true, wakeConfig });
  for (const input of ['bingbing','bing bing','BING Bing','小爱同学，Bǐng Bǐng！','bing3bing3','ＢＩＮＧ　ＢＩＮＧ',
    '小爱同学，嗨，lan-lan','lanlan','xiao lü','Xiǎo Lǜ','xiaolv','chong chong','饼饼','冰冰']) {
    assert.equal(parse(input)?.action, 'wake-ack', input);
  }
  assert.deepEqual(parse('你好，Lan Lan Zi，查一下 A/B 版本？'), { action:'ask-test', text:'查一下 A/B 版本？' });
  assert.deepEqual(parse('bing bing Hello world!'), {action:'ask-test',text:'Hello world!'});
  assert.deepEqual(parse('bingbing，停止'), {action:'stop'});
  assert.deepEqual(parse('BING BING暂停'), {action:'pause'});
  for (const input of ['请问bingbing','bing','Bing BingX','bingbing1','bingbing123','bingbing_name','bingbing@example.com',
    'bingbing.com','bing bing-long','zhongzhong','bingling','b i n g b i n g','bing bingbing']) {
    assert.equal(parse(input), null, input);
  }
});

test('typed pinyin names and custom readings preserve their saved meaning', () => {
  const saved = validateWakeConfig({ names:['Bing Bing','小绿'], greetingNames:[], pronunciations:['','xiǎo lǜ'] });
  for (const text of ['Bing Bing', 'bingbing', '冰冰', 'xiao lv']) assert.ok(matchWakePrefix(text, saved), text);
  assert.equal(matchWakePrefix('bingbingX', saved), null);
  const value = validateWakeConfig({ names:['蓝蓝'], greetingNames:[], pronunciations:['lanlan'] });
  assert.ok(matchWakePrefix('LAN LAN', value));
});
