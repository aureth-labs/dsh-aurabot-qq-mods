import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const usage = 'node build.mjs <Aurabot 1.3.0-beta.1 官方源码目录> <新建的暂存目录>'
if (process.argv.length !== 4) throw new Error(usage)
const source = realpathSync(process.argv[2])
const dest = resolve(process.argv[3])
const scriptDir = dirname(fileURLToPath(import.meta.url))
const manifest = JSON.parse(readFileSync(join(scriptDir, 'manifest.json')))
const patch = join(scriptDir, 'aurabot-beta1.patch')
const digest = data => createHash('sha256').update(data).digest('hex')
if (digest(readFileSync(patch)) !== manifest.patchSha256) throw new Error('宿主补丁校验失败')
function file(root, key) {
  if (!/^[\p{L}0-9_.\-/]+$/u.test(key) || key.split('/').some(s => !s || s === '.' || s === '..')) {
    throw new Error('无效的清单文件名')
  }
  return join(root, key)
}
for (const [key, expected] of Object.entries(manifest.source)) {
  const input = realpathSync(file(source, key))
  const within = relative(source, input)
  if (within.startsWith('..') || isAbsolute(within) || digest(readFileSync(input)) !== expected) {
    throw new Error('请使用指定提交的官方源码，校验失败：' + key)
  }
}
mkdirSync(dest) // Requires a new directory; never writes to the running host.
for (const [key, expected] of Object.entries(manifest.source)) {
  const data = readFileSync(file(source, key))
  if (digest(data) !== expected) throw new Error('原件发生变化：' + key)
  const target = file(dest, key)
  mkdirSync(dirname(target), {recursive:true})
  writeFileSync(target, data, {flag:'wx'})
}
const env = {...process.env, GIT_CEILING_DIRECTORIES:dirname(dest)}
delete env.GIT_DIR
delete env.GIT_WORK_TREE
for (const args of [['apply','--check',patch],['apply','--whitespace=nowarn',patch]]) {
  execFileSync('git',['-c','core.autocrlf=false',...args],{cwd:dest,env,stdio:'inherit'})
}
for (const [key, expected] of Object.entries({...manifest.source,...manifest.updated})) {
  if (digest(readFileSync(file(dest,key))) !== expected) throw new Error('输出校验失败：'+key)
}
// npm's upstream allowlist omits its separately distributed attribution document.
const pkgPath = join(dest,'package.json')
const pkg = JSON.parse(readFileSync(pkgPath))
if (!pkg.files.includes('THIRD-PARTY-NOTICES.md')) pkg.files.push('THIRD-PARTY-NOTICES.md')
writeFileSync(pkgPath,JSON.stringify(pkg,null,2)+'\n')
console.log('宿主暂存完成。'+Object.keys(manifest.updated).length+' 个适配程序已核对。')
