/**
 * 最小 ZIP 读写：只支持 store / deflate，够 Aurabot 备份包用。
 *
 * 不引第三方依赖：模块要在插件进程里跑，依赖越少越好。
 * 写入时文件名按 UTF-8（flag 0x0800），与插件自己的 zip 读取器兼容。
 */

import { deflateRawSync, inflateRawSync } from 'node:zlib'

const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const EOCD = 0x06054b50
const MAX32 = 0xfffffff0
const DEFLATE_MAX = 64 * 1024 * 1024
const STORE_EXT = /\.(png|jpe?g|gif|webp|mp3|mp4|m4a|ogg|opus|webm|zip|7z|rar|pth|index|onnx|safetensors)$/i

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function dosTime(date) {
  const d = date instanceof Date ? date : new Date(date || Date.now())
  const year = Math.max(1980, d.getFullYear())
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  }
}

function findEocd(buf) {
  const start = Math.max(0, buf.length - 22 - 0xffff)
  for (let i = buf.length - 22; i >= start; i--) if (buf.readUInt32LE(i) === EOCD) return i
  return -1
}

/**
 * 读 zip 的中央目录，返回条目数组（不展开数据）。
 *
 * 每个条目形如：
 *   {
 *     name: string,        // 条目路径，不使用反斜杠
 *     method: 0 | 8,       // 0 = store，8 = deflate
 *     size: number,        // 解压后字节数（取自中央目录，可能为 0 或写入端估算值）
 *     packed: number,      // 压缩后字节数
 *     crc: number,         // 写入端的 CRC32，可用于校验 read() 的结果
 *     flags: number,       // 通用标志位（0x0800 = 文件名为 UTF-8）
 *     mtime: number,       // 毫秒时间戳
 *     read(): Buffer,      // 惰性解压，每次调用都重新解一份；大包不会一次性全部展开
 *   }
 *
 * 注意：条目本身**不带** data 字段，数据只能通过 `entry.read()` 取。
 * 需要一次性拿到全部内容时写 `readZip(buf).map((e) => ({ name: e.name, data: e.read() }))`。
 * `size` 来自中央目录，不是实际解压长度；要严格限制内存占用时，应以
 * `e.read().length` 或 `e.size` 的较小值判断，并在解压异常时兜底。
 */
export function readZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('不是有效的 zip')
  const eocd = findEocd(buf)
  if (eocd < 0) throw new Error('zip 目录损坏（找不到 EOCD）')
  const count = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOff = buf.readUInt32LE(eocd + 16)
  if (cdOff + cdSize > buf.length) throw new Error('zip 目录越界')

  const out = []
  let p = cdOff
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CENTRAL) throw new Error('zip 中央目录损坏')
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const crc = buf.readUInt32LE(p + 16)
    const packed = buf.readUInt32LE(p + 20)
    const size = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const offset = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    p += 46 + nameLen + extraLen + commentLen
    if (offset + 30 > buf.length || buf.readUInt32LE(offset) !== LOCAL) throw new Error('zip 本地头损坏：' + name)
    const localName = buf.readUInt16LE(offset + 26)
    const localExtra = buf.readUInt16LE(offset + 28)
    const start = offset + 30 + localName + localExtra
    if (start + packed > buf.length) throw new Error('zip 文件数据越界：' + name)
    const packedBuf = buf.subarray(start, start + packed)
    const dosDate = buf.readUInt16LE(offset + 12)
    const dosClock = buf.readUInt16LE(offset + 10)
    const date = new Date(
      ((dosDate >> 9) & 0x7f) + 1980,
      ((dosDate >> 5) & 0x0f) - 1,
      dosDate & 0x1f,
      (dosClock >> 11) & 0x1f,
      (dosClock >> 5) & 0x3f,
      (dosClock & 0x1f) * 2,
    )
    out.push({
      name, method, size, packed, crc, flags,
      mtime: Number.isNaN(date.getTime()) ? Date.now() : date.getTime(),
      read() {
        if (method === 0) return Buffer.from(packedBuf)
        if (method === 8) return inflateRawSync(packedBuf)
        throw new Error('不支持的 zip 压缩方式：' + method + '（' + name + '）')
      },
    })
  }
  return out
}

/**
 * 生成 zip。entries: [{ name, data: Buffer, mtime?: number|Date }]
 * 大文件/已压缩媒体用 store，其余用 deflate。
 */
export function makeZip(entries, now = new Date()) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const item of entries) {
    const name = String(item.name || '')
    const data = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data || '')
    if (!name || name.includes('\\')) throw new Error('zip 文件名不合法：' + name)
    const { time, date } = dosTime(item.mtime || now)
    const method = data.length <= DEFLATE_MAX && !STORE_EXT.test(name) ? 8 : 0
    const body = method === 8 ? deflateRawSync(data) : data
    const nameBuf = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(LOCAL, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    nameBuf.copy(local, 30)
    if (offset + local.length + body.length > MAX32) throw new Error('zip 超过 4GB，无法生成')
    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(CENTRAL, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(time, 12)
    central.writeUInt16LE(date, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)
    locals.push(local, body)
    centrals.push(central)
    offset += local.length + body.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(EOCD, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, cd, end])
}
