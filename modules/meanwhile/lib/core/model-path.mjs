import {normalize} from 'node:path'

// 仅允许本机绝对目录。Windows 拒绝共享路径、设备路径和 PATH 分隔符。
export function modelPath(value=''){
  if(typeof value!=='string')throw Error('模型目录应为文本')
  const path=value.trim().replace(/^"(.+)"$/,'$1')
  if(!path)return ''
  const local=process.platform==='win32'?/^[a-z]:[\\/][^:;"<>|?*]*$/i.test(path):/^\/(?!\/)/.test(path)
  if(!local||/[\x00-\x1f]/.test(path))throw Error('请填写可信的本机绝对目录，或留空连接已启动的服务')
  return normalize(path)
}
