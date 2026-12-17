// 直接跑：node modules/voice-model-runtime/test/vram.test.mjs
import assert from 'node:assert/strict'
import { bestGpu, canFit, describeSmi, parseSmi, pickFit } from '../lib/vram.mjs'
import { describeProfiles, parseLineProfiles, parseProfiles, pickProfile } from '../lib/profile.mjs'
import { fillTemplate } from '../lib/exec.mjs'

const cases = []
function test(name, run) {
  cases.push({ name, run })
}

const SAMPLE = `0, NVIDIA GeForce RTX 4060 Laptop GPU, 8188, 6123, 1800
1, NVIDIA GeForce RTX 3060, 12288, 1024, 11000`

test('读得懂 nvidia-smi 的 csv', () => {
  const rows = parseSmi(SAMPLE)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].name, 'NVIDIA GeForce RTX 4060 Laptop GPU')
  assert.equal(rows[0].freeMiB, 1800)
})

test('表头行不会被当成数据', () => {
  const rows = parseSmi('name, memory.free\n0, RTX 4090, 24576, 1000, 23000')
  assert.equal(rows.length, 1)
})

test('空输出就是没读到', () => {
  assert.deepEqual(parseSmi(''), [])
  assert.equal(bestGpu([]), null)
})

test('多卡挑空闲最多的', () => {
  const gpu = bestGpu(parseSmi(SAMPLE))
  assert.equal(gpu.index, 1)
})

test('余量不够就不算装得下', () => {
  assert.equal(canFit(4000, 8188), true)
  assert.equal(canFit(7800, 8188), false)
  assert.equal(canFit(7800, 8188, 0), true)
})

test('挑得出装得下的最大档', () => {
  const profiles = [
    { name: '大', vramMiB: 7700 },
    { name: '中', vramMiB: 4000 },
    { name: '小', vramMiB: 1600 },
  ]
  assert.equal(pickFit(profiles, 8188).name, '中')
  assert.equal(pickFit(profiles, 1000), null)
})

test('说得清显存', () => {
  const words = describeSmi(parseSmi(SAMPLE), 512)
  assert.ok(words.includes('4060') || words.includes('3060'))
  assert.ok(/空 11000/.test(words) || /空 1800/.test(words))
})

test('行式档位能读', () => {
  const list = parseLineProfiles('大|/models/big|7700\n小|/models/small|1600\n# 注释')
  assert.equal(list.length, 2)
  assert.equal(list[0].name, '大')
})

test('JSON 档位也能读', () => {
  const list = parseProfiles('[{"name":"中","path":"/m/mid","vramMiB":4000}]')
  assert.equal(list[0].vramMiB, 4000)
})

test('JSON 写坏了退回行式', () => {
  const list = parseProfiles('[{"name":"中" 坏了\n中式|/m|4000')
  assert.equal(list.length, 1)
  assert.equal(list[0].name, '中式')
})

test('缺字段的档位直接丢掉', () => {
  assert.deepEqual(parseProfiles('||7700'), [])
  assert.deepEqual(parseProfiles('大|/m|abc'), [])
})

test('按名字找档位不分大小写', () => {
  const list = parseLineProfiles('Small|/m|1600')
  assert.equal(pickProfile(list, 'small').name, 'Small')
  assert.equal(pickProfile(list, '没有'), null)
})

test('档位表说得像人话', () => {
  assert.ok(describeProfiles([]).includes('还没配档位'))
  const words = describeProfiles(parseLineProfiles('大|/m|7700\n小|/m2|1600'))
  assert.ok(words.startsWith('小'))
})

test('命令模板塞得进参数', () => {
  const out = fillTemplate('run --model "{path}" --port {port}', { path: '/m/a', port: 9880 })
  assert.equal(out, 'run --model "/m/a" --port 9880')
})

let failed = 0
for (const item of cases) {
  try {
    item.run()
    console.log('✓ ' + item.name)
  } catch (error) {
    failed += 1
    console.error('✗ ' + item.name + '\n  ' + error.message)
  }
}
console.log(`\n${cases.length - failed}/${cases.length} 通过`)
if (failed > 0) process.exitCode = 1
