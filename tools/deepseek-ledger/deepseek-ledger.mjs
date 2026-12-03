#!/usr/bin/env node
/**
 * DeepSeek 平台账单一次性导出脚本（充值订单 + 赠金 + 消费明细）
 *
 * 背景：DeepSeek 开放平台没有公开的消费/账单 API，只有 `GET /user/balance`（API key 可读）。
 * 平台网页（platform.deepseek.com）背后的登录态接口能拿到官方数据：
 *   - 充值/赠金订单：GET /auth-api/v0/users/get_all_invoice
 *   - 消费明细：    GET /api/v0/usage/export?start=&end=&tz=   （ZIP，内含 cost-*.csv / amount-*.csv）
 *   - 账户摘要：    GET /api/v0/users/get_user_summary
 * 这些是**私有接口**，需要平台登录态（userToken）而不是 API key；网页改版或 token 过期都会失效。
 *
 * 本脚本：
 *   1) 从本机 Chrome/Edge（以及 Brave/Chromium）的 Local Storage（LevelDB 明文）自动读取
 *      platform.deepseek.com 的 userToken；也可以 --token / 环境变量 / --token-file 手动给。
 *   2) 按时间段拉取充值订单、赠金订单，以及分窗口（31 天上限）拉消费明细并解析 ZIP/CSV。
 *   3) 汇总成 CSV + JSON，落在 --out 目录。
 *
 * 只读：脚本不写浏览器、不写平台、不上传任何东西；token 只在本进程内存里用。
 * 需要 Node 20+（用内置 fetch / zlib），无第三方依赖。
 *
 * 用法示例：
 *   node deepseek-ledger.mjs --scan                         # 只检查能否自动读到 token（不联网）
 *   node deepseek-ledger.mjs --check                        # 校验 token + 读账户摘要
 *   node deepseek-ledger.mjs --from 2026-10-01 --to 2026-11-29
 *   node deepseek-ledger.mjs --from 2026-01-01 --to 2026-11-29 --out .\out\2026
 *   node deepseek-ledger.mjs --selftest                     # 离线自测（不联网）
 *
 * 注意：网络请求要在能上外网的终端里跑（DSH 的 shell 沙箱是断网的）。
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import zlib from 'node:zlib'

const BASE = 'https://platform.deepseek.com'
const TZ_DEFAULT = 28800 // 北京时间
const DAY = 86400
const MAX_WINDOW_DAYS = 30 // 平台导出单区间上限 31 天，留一天余量

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

function log(...args) {
  console.log(...args)
}

function die(message, code = 1) {
  console.error(`\n✗ ${message}\n`)
  process.exit(code)
}

function mask(token) {
  const t = String(token || '')
  if (t.length <= 10) return '***'
  return `${t.slice(0, 6)}…${t.slice(-4)}`
}

function hasArg(argv, name) {
  return argv.some((a) => a === name || a.startsWith(`${name}=`))
}

function argValue(argv, name) {
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === name) return argv[i + 1]
    if (a.startsWith(`${name}=`)) return a.slice(name.length + 1)
  }
  return undefined
}

function todayLocal(tz) {
  const now = new Date(Date.now() + tz * 1000)
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`
}

function parseDay(text, fallback) {
  const value = String(text || '').trim()
  if (!value) return fallback
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) die(`日期格式应为 YYYY-MM-DD：${value}`)
  return value
}

function dayStartEpoch(day, tz) {
  const [y, m, d] = day.split('-').map(Number)
  return Math.floor(Date.UTC(y, m - 1, d) / 1000) - tz
}

function addDays(day, delta) {
  const [y, m, d] = day.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d) + delta * 86400000)
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

function dayRangeList(from, to) {
  const out = []
  let cur = from
  while (cur <= to) {
    out.push(cur)
    cur = addDays(cur, 1)
  }
  return out
}

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function money(value) {
  return String(Math.round((Number(value) || 0) * 1e8) / 1e8)
}

/** 把订单里的时间字段统一成毫秒时间戳；识别不了返回 null。 */
function parseTimestamp(value, tz = TZ_DEFAULT) {
  if (value == null) return null
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value
  const s = String(value).trim()
  if (/^\d{10}$/.test(s)) return Number(s) * 1000
  if (/^\d{13}$/.test(s)) return Number(s)
  if (/^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?/.test(s)) {
    const iso = s.includes('T') || s.endsWith('Z') ? s : s.replace(' ', 'T')
    const candidate = /(Z|[+-]\d{2}:?\d{2})$/.test(iso)
      ? iso
      : `${iso.length <= 10 ? `${iso}T00:00:00` : iso}${tz >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(tz) / 3600)).padStart(2, '0')}:${String(Math.floor((Math.abs(tz) % 3600) / 60)).padStart(2, '0')}`
    const ms = Date.parse(candidate)
    return Number.isNaN(ms) ? null : ms
  }
  return null
}

/** 从对象里按字段名特征找时间字段（订单结构可能变）。 */
function pickTime(obj, keys = []) {
  for (const k of keys) {
    if (obj[k] != null) {
      const ms = parseTimestamp(obj[k])
      if (ms != null) return ms
    }
  }
  const loose = Object.keys(obj).find((k) => /(paid_at|time|date|create|created)/i.test(k) && parseTimestamp(obj[k]) != null)
  return loose ? parseTimestamp(obj[loose]) : null
}

// ---------------------------------------------------------------------------
// CSV / ZIP 解析
// ---------------------------------------------------------------------------

export function parseCsv(text) {
  let src = String(text || '')
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1)
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i]
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"'
          i += 1
        } else inQuotes = false
      } else field += c
    } else if (c === '"') inQuotes = true
    else if (c === ',') {
      row.push(field)
      field = ''
    } else if (c === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (c !== '\r') field += c
  }
  if (field !== '' || row.length) {
    row.push(field)
    rows.push(row)
  }
  if (!rows.length) return []
  const header = rows.shift().map((h) => String(h).trim())
  return rows
    .filter((r) => r.some((x) => String(x).trim() !== ''))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])))
}

function crc32(buf) {
  let c = ~0
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ~c >>> 0
}

/** 自测用：生成一个 store（不压缩）ZIP。 */
export function makeZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, text] of entries) {
    const data = Buffer.from(text, 'utf8')
    const nameBuf = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8) // method 0 store
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, nameBuf, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)
    offset += 30 + nameBuf.length + data.length
  }
  const centralBuf = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBuf, eocd])
}

export function parseZip(buf) {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('不是有效的 ZIP（找不到 EOCD）')
  const count = buf.readUInt16LE(eocd + 10)
  let off = buf.readUInt32LE(eocd + 16)
  const out = new Map()
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('ZIP 中央目录损坏')
    const method = buf.readUInt16LE(off + 10)
    const compSize = buf.readUInt32LE(off + 20)
    const nameLen = buf.readUInt16LE(off + 28)
    const extraLen = buf.readUInt16LE(off + 30)
    const commentLen = buf.readUInt16LE(off + 32)
    const localOff = buf.readUInt32LE(off + 42)
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen)
    if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error('ZIP 本地头损坏')
    const lNameLen = buf.readUInt16LE(localOff + 26)
    const lExtraLen = buf.readUInt16LE(localOff + 28)
    const dataStart = localOff + 30 + lNameLen + lExtraLen
    const comp = buf.subarray(dataStart, dataStart + compSize)
    let data
    if (method === 0) data = Buffer.from(comp)
    else if (method === 8) data = zlib.inflateRawSync(comp)
    else throw new Error(`不支持的 ZIP 压缩方式 ${method}（${name}）`)
    out.set(name, data)
    off += 46 + nameLen + extraLen + commentLen
  }
  return out
}

// ---------------------------------------------------------------------------
// 从浏览器 Local Storage（LevelDB 明文）读 userToken
// ---------------------------------------------------------------------------

const BROWSER_ROOTS = [
  { name: 'edge', dir: 'Microsoft\\Edge\\User Data' },
  { name: 'chrome', dir: 'Google\\Chrome\\User Data' },
  { name: 'brave', dir: 'BraveSoftware\\Brave-Browser\\User Data' },
  { name: 'chromium', dir: 'Chromium\\User Data' },
]

function localAppData() {
  return process.env.LOCALAPPDATA || ''
}

function readFileLoose(file) {
  try {
    return readFileSync(file)
  } catch {
    return null
  }
}

/** 在缓冲区里找 userToken，返回候选 token 列表（带 origin 标记）。 */
function extractTokensFromBuffer(buf, fileLabel) {
  const found = []
  const latin = buf.toString('latin1')
  const utf16 = buf.toString('utf16le')
  const key = 'userToken'
  const positions = new Set()
  for (const source of [latin, utf16]) {
    let idx = 0
    while ((idx = source.indexOf(key, idx)) >= 0) {
      positions.add({ source, idx })
      idx += key.length
    }
  }
  for (const { source, idx } of positions) {
    const before = source.slice(Math.max(0, idx - 4000), idx)
    const after = source.slice(idx, idx + 800)
    // 取这个 key 所属 localStorage origin（LevelDB 里形如 `_https://host\x00\x01userToken`）
    let origin = ''
    const originIdx = before.lastIndexOf('_http')
    if (originIdx >= 0) {
      const originText = before.slice(originIdx + 1)
      const m = /^(https?:\/\/[A-Za-z0-9.:\-_]+)/.exec(originText)
      if (m) origin = m[1]
    }
    const candidates = []
    const jsonValue = /"value"\s*:\s*"([^"]{16,400})"/.exec(after)
    if (jsonValue) candidates.push(jsonValue[1])
    for (const m of after.matchAll(/"([A-Za-z0-9._~+/=-]{20,400})"/g)) candidates.push(m[1])
    for (const m of after.matchAll(/(?<![A-Za-z0-9._~+/=-])([A-Za-z0-9_-]{32,200})(?![A-Za-z0-9._~+/=-])/g)) candidates.push(m[1])
    for (const token of candidates) {
      if (token === key) continue
      if (/^(https?|platform|deepseek|userToken)$/i.test(token)) continue
      found.push({ token, origin, file: fileLabel })
    }
  }
  return found
}

/**
 * 扫描本机 Chromium 系浏览器的 Local Storage，返回候选平台 token（按文件修改时间新→旧）。
 * Chrome/Edge 的 localStorage 是明文 LevelDB，不需要解密。
 *
 * 注意：只接受 localStorage 里出现 `userToken` 的站点。DeepSeek 平台**不一定**把登录态放
 * localStorage（也可能只放 cookie），这时这里扫不到 —— 用 --token / --token-clipboard 手动给。
 */
export function scanBrowserTokens(options = {}) {
  const root = options.localAppData || localAppData()
  const wantOrigin = options.origin === undefined ? 'platform.deepseek.com' : options.origin
  if (!root) return []
  const hits = []
  for (const browser of BROWSER_ROOTS) {
    const base = join(root, browser.dir)
    if (!existsSync(base)) continue
    let profiles = []
    try {
      profiles = readdirSafe(base)
    } catch {
      continue
    }
    for (const profile of profiles) {
      const leveldb = join(base, profile, 'Local Storage', 'leveldb')
      if (!existsSync(leveldb)) continue
      let entries = []
      try {
        entries = readdirSafe(leveldb)
      } catch {
        continue
      }
      for (const name of entries) {
        if (!/\.(ldb|log)$/i.test(name)) continue
        const file = join(leveldb, name)
        const buf = readFileLoose(file)
        if (!buf || !buf.length) continue
        for (const hit of extractTokensFromBuffer(buf, `${browser.name}:${profile}:${name}`)) {
          hits.push({ ...hit, browser: browser.name, profile, file: name, mtime: fileMtime(file) })
        }
      }
    }
  }
  // 去重 + 按文件时间倒序（越新越可能是当前登录态）
  const seen = new Set()
  const out = []
  for (const item of hits.sort((a, b) => b.mtime - a.mtime)) {
    const digest = createHash('sha256').update(item.token).digest('hex')
    if (seen.has(digest)) continue
    seen.add(digest)
    out.push(item)
  }
  return out.filter((item) => !wantOrigin || (item.origin || '').includes(wantOrigin))
}

function readdirSafe(dir) {
  return readdirSync(dir)
}

function fileMtime(file) {
  try {
    return statSync(file).mtimeMs
  } catch {
    return 0
  }
}

/** 清掉用户粘贴时常见的壳：引号、Bearer 前缀、换行。 */
function sanitizeToken(value) {
  let text = String(value || '').trim().replace(/^["']|["']$/g, '')
  if (/^authorization\s*:/i.test(text)) text = text.replace(/^authorization\s*:\s*/i, '')
  if (/^bearer\s+/i.test(text)) text = text.replace(/^bearer\s+/i, '')
  return text.trim().replace(/[\r\n]+/g, '')
}

// ---------------------------------------------------------------------------
// 平台接口
// ---------------------------------------------------------------------------

class AuthError extends Error {}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'

function headers(token, tz) {
  return {
    accept: '*/*',
    'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
    referer: `${BASE}/usage`,
    'user-agent': UA,
    'x-client-bundle-id': 'com.deepseek.chat',
    'x-client-locale': 'zh_CN',
    'x-client-platform': 'web',
    'x-client-timezone-offset': String(tz),
    'x-client-version': '1.0.1',
    'x-device-id': 'deepseek-ledger-script',
    'x-device-model': '',
    authorization: `Bearer ${token}`,
  }
}

async function apiJson(token, path, { tz = TZ_DEFAULT, timeoutMs = 60000 } = {}) {
  const url = `${BASE}${path}`
  let res
  try {
    res = await fetch(url, { headers: headers(token, tz), signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    throw new Error(`网络请求失败：${url}（${error?.cause?.code || error?.message || error}）`)
  }
  const text = await res.text()
  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error(`接口返回非 JSON（HTTP ${res.status}）：${text.slice(0, 200)}`)
  }
  if (body.code === 40002) throw new AuthError('平台返回 40002：缺少 Token（userToken 无效或没带上）')
  if (body.code === 40003) throw new AuthError('平台返回 40003：Token 无效或已过期，请重新登录平台后重跑')
  if (res.status === 401 || res.status === 403) throw new AuthError(`HTTP ${res.status}：登录态失效`)
  if (!res.ok) throw new Error(`HTTP ${res.status}：${text.slice(0, 200)}`)
  if (body.code !== undefined && body.code !== 0) throw new Error(`接口返回 code=${body.code} msg=${body.msg ?? ''}`)
  return body.data ?? {}
}

async function fetchInvoices(token, tz) {
  const data = await apiJson(token, '/auth-api/v0/users/get_all_invoice', { tz })
  const invoices = data?.biz_data?.invoices ?? {}
  return {
    paymentOrders: Array.isArray(invoices.payment_orders) ? invoices.payment_orders : [],
    bonusOrders: Array.isArray(invoices.bonus_orders) ? invoices.bonus_orders : [],
    raw: data,
  }
}

async function fetchSummary(token, tz) {
  const data = await apiJson(token, '/api/v0/users/get_user_summary', { tz })
  return data
}

/** 拉一个导出窗口（≤ 30 天），返回 { cost: [], amount: [] }。 */
async function fetchExportWindow(token, startEpoch, endEpoch, tz) {
  const path = `/api/v0/usage/export?start=${startEpoch}&end=${endEpoch}&tz=${tz}`
  const url = `${BASE}${path}`
  let res
  try {
    res = await fetch(url, { headers: headers(token, tz), signal: AbortSignal.timeout(120000) })
  } catch (error) {
    throw new Error(`网络请求失败：${url}（${error?.cause?.code || error?.message || error}）`)
  }
  const type = (res.headers.get('content-type') || '').toLowerCase()
  if (type.includes('application/json')) {
    const body = await res.json().catch(() => ({}))
    if (body?.code === 40002 || body?.code === 40003) throw new AuthError(`平台返回 ${body.code}：${body.msg}`)
    if (String(body?.data?.biz_msg || '').includes('INVALID_PARAM')) throw new Error('导出区间被平台拒绝（INVALID_PARAM）')
    throw new Error(`导出接口返回异常：${JSON.stringify(body).slice(0, 300)}`)
  }
  if (!type.includes('zip') && !type.includes('octet-stream')) {
    const text = await res.text().catch(() => '')
    throw new Error(`导出接口返回了意外内容（HTTP ${res.status}, type=${type || '空'}）：${text.slice(0, 200)}`)
  }
  const archive = parseZip(Buffer.from(await res.arrayBuffer()))
  const result = { cost: [], amount: [] }
  for (const [name, data] of archive) {
    const lower = name.toLowerCase()
    if (!lower.endsWith('.csv')) continue
    const rows = parseCsv(data.toString('utf8'))
    if (lower.startsWith('cost')) result.cost = rows
    else if (lower.startsWith('amount')) result.amount = rows
  }
  return result
}

async function fetchUsage(token, fromEpoch, toEpoch, tz, onProgress) {
  const cost = []
  const amount = []
  let start = fromEpoch
  let window = 0
  while (start < toEpoch) {
    const end = Math.min(start + MAX_WINDOW_DAYS * DAY, toEpoch)
    window += 1
    onProgress?.(window, start, end)
    const part = await fetchExportWindow(token, start, end, tz)
    cost.push(...part.cost)
    amount.push(...part.amount)
    start = end
    if (window > 200) throw new Error('窗口数超过 200，范围太长了，请缩小 --from/--to')
    await new Promise((r) => setTimeout(r, 300))
  }
  return { cost, amount }
}

// ---------------------------------------------------------------------------
// 聚合
// ---------------------------------------------------------------------------

function normalizeCost(rows) {
  return rows.map((row) => ({
    date: String(row.start_time_iso ?? row.start_time ?? '').slice(0, 10),
    model: row.model || '工具调用(function_call)',
    wallet: row.wallet_type === 'Granted' ? 'Granted' : 'Paid',
    currency: row.currency || 'CNY',
    cost: num(row.cost),
  }))
}

function normalizeUsage(rows) {
  return rows.map((row) => {
    const price = row.price === '' || row.price === undefined ? null : num(row.price)
    const amount = num(row.amount)
    return {
      date: String(row.start_time_iso ?? row.start_time ?? '').slice(0, 10),
      model: row.model || '工具调用(function_call)',
      apiKey: row.api_key_name || '(未知)',
      type: row.type || '',
      price,
      amount,
      cost: price === null ? 0 : price * amount,
    }
  })
}

function normalizeOrder(order) {
  const ms = pickTime(order, ['paid_at', 'paid_time', 'created_at', 'create_time', 'time'])
  return {
    id: order.payment_order_id ?? order.order_id ?? order.id ?? '',
    paidAtMs: ms,
    paidAt: ms == null ? '' : new Date(ms).toISOString(),
    amount: num(order.amount ?? order.pay_amount ?? order.total_amount),
    currency: order.currency ?? order.pay_currency ?? 'CNY',
    status: order.payment_order_status ?? order.status ?? '',
    channel: order.payment_channel ?? order.channel ?? '',
    raw: order,
  }
}

function normalizeBonus(order) {
  const ms = pickTime(order, ['created_at', 'create_time', 'time', 'paid_at', 'granted_at'])
  return {
    timeMs: ms,
    time: ms == null ? '' : new Date(ms).toISOString(),
    amount: num(order.amount ?? order.granted_amount ?? order.bonus_amount),
    currency: order.currency ?? 'CNY',
    note: order.description ?? order.note ?? order.desc ?? order.title ?? '',
    raw: order,
  }
}

export function aggregate({ costRows, usageRows, paymentOrders, bonusOrders, from, to, tz = TZ_DEFAULT }) {
  const fromMs = (dayStartEpoch(from, tz)) * 1000
  const toMsExclusive = (dayStartEpoch(to, tz) + DAY) * 1000
  const inRange = (date) => date >= from && date <= to

  const cost = normalizeCost(costRows).filter((r) => inRange(r.date))
  const usage = normalizeUsage(usageRows).filter((r) => inRange(r.date))
  const orders = paymentOrders
    .map(normalizeOrder)
    .filter((o) => o.paidAtMs != null && o.paidAtMs >= fromMs && o.paidAtMs < toMsExclusive)
  const bonus = bonusOrders
    .map(normalizeBonus)
    .filter((b) => b.timeMs != null && b.timeMs >= fromMs && b.timeMs < toMsExclusive)

  const addTo = (map, key, field, value) => {
    const row = map.get(key) ?? { [field]: 0 }
    row[field] += value
    map.set(key, row)
  }

  const consumption = { Paid: {}, Granted: {} } // 币种 -> 金额
  const recharge = {}
  const grants = {}
  const byDay = new Map() // `date|currency` -> { recharge, granted, consumptionPaid, consumptionGranted }
  const byModel = new Map() // model|wallet -> 金额
  for (const row of cost) {
    consumption[row.wallet][row.currency] = (consumption[row.wallet][row.currency] ?? 0) + row.cost
    const dayKey = `${row.date}|${row.currency}`
    const day = byDay.get(dayKey) ?? { date: row.date, currency: row.currency, recharge: 0, granted: 0, consumptionPaid: 0, consumptionGranted: 0 }
    if (row.wallet === 'Granted') day.consumptionGranted += row.cost
    else day.consumptionPaid += row.cost
    byDay.set(dayKey, day)
    const modelKey = `${row.model}|${row.wallet}|${row.currency}`
    byModel.set(modelKey, (byModel.get(modelKey) ?? 0) + row.cost)
  }
  for (const order of orders) {
    recharge[order.currency] = (recharge[order.currency] ?? 0) + order.amount
    const dayKey = `${(order.paidAt || '').slice(0, 10)}|${order.currency}`
    const day = byDay.get(dayKey) ?? { date: (order.paidAt || '').slice(0, 10), currency: order.currency, recharge: 0, granted: 0, consumptionPaid: 0, consumptionGranted: 0 }
    day.recharge += order.amount
    byDay.set(dayKey, day)
  }
  for (const grant of bonus) {
    grants[grant.currency] = (grants[grant.currency] ?? 0) + grant.amount
    const dayKey = `${(grant.time || '').slice(0, 10)}|${grant.currency}`
    const day = byDay.get(dayKey) ?? { date: (grant.time || '').slice(0, 10), currency: grant.currency, recharge: 0, granted: 0, consumptionPaid: 0, consumptionGranted: 0 }
    day.granted += grant.amount
    byDay.set(dayKey, day)
  }

  const sumOf = (obj) => Object.values(obj).reduce((a, b) => a + b, 0)
  return {
    range: { from, to },
    orders,
    bonus,
    cost,
    usage,
    recharge,
    grants,
    consumption,
    byDay: [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date) || a.currency.localeCompare(b.currency)),
    byModel: [...byModel.entries()].map(([key, value]) => {
      const [model, wallet, currency] = key.split('|')
      return { model, wallet, currency, cost: value }
    }),
    totals: {
      recharge: sumOf(recharge),
      granted: sumOf(grants),
      consumptionPaid: sumOf(consumption.Paid),
      consumptionGranted: sumOf(consumption.Granted),
      consumption: sumOf(consumption.Paid) + sumOf(consumption.Granted),
      orders: orders.length,
      bonusOrders: bonus.length,
    },
  }
}

// ---------------------------------------------------------------------------
// 输出
// ---------------------------------------------------------------------------

function csvCell(value) {
  const s = String(value ?? '')
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

function toCsv(header, rows) {
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

function writeCsv(file, header, rows) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, '\uFEFF' + toCsv(header, rows), 'utf8')
}

function fmt(moneyValue, currency) {
  return `${money(moneyValue)} ${currency}`
}

function currencyTotals(obj) {
  const entries = Object.entries(obj || {}).filter(([, v]) => v)
  if (!entries.length) return '0'
  return entries.map(([currency, value]) => `${money(value)} ${currency}`).join(' + ')
}

function sumCurrencyMaps(a, b) {
  const out = {}
  for (const src of [a, b]) for (const [currency, value] of Object.entries(src || {})) out[currency] = (out[currency] ?? 0) + value
  return out
}

function summaryLines(result) {
  const lines = []
  lines.push(`统计区间：${result.range.from} ~ ${result.range.to}（时区 UTC+8）`)
  lines.push(`充值订单：${result.totals.orders} 笔，合计 ${currencyTotals(result.recharge)}`)
  lines.push(`赠金：${result.totals.bonusOrders} 笔，合计 ${currencyTotals(result.grants)}`)
  lines.push(
    `消费：Paid ${currencyTotals(result.consumption.Paid)}；Granted ${currencyTotals(result.consumption.Granted)}；合计 ${currencyTotals(sumCurrencyMaps(result.consumption.Paid, result.consumption.Granted))}`,
  )
  lines.push(`（消费 = 平台用量导出；充值 = 支付订单。两者口径见 README 的「对账」一节）`)
  return lines
}

function writeOutputs(outDir, result, extra = {}) {
  mkdirSync(outDir, { recursive: true })
  writeCsv(join(outDir, '充值订单.csv'), ['订单号', '支付时间', '金额', '币种', '状态', '渠道'], result.orders.map((o) => [o.id, o.paidAt, money(o.amount), o.currency, o.status, o.channel]))
  writeCsv(join(outDir, '赠金订单.csv'), ['时间', '金额', '币种', '说明', '原始JSON'], result.bonus.map((b) => [b.time, money(b.amount), b.currency, b.note, JSON.stringify(b.raw)]))
  writeCsv(join(outDir, '消费明细.csv'), ['日期', '模型', '钱包类型', '币种', '费用'], result.cost.map((r) => [r.date, r.model, r.wallet, r.currency, money(r.cost)]))
  writeCsv(join(outDir, '用量明细.csv'), ['日期', '模型', 'API Key', '用量类别', '折合金额', '数量'], result.usage.map((r) => [r.date, r.model, r.apiKey, r.type, money(r.cost), r.amount]))
  writeCsv(join(outDir, '按日汇总.csv'), ['日期', '币种', '充值', '赠金', 'Paid消费', 'Granted消费'], result.byDay.map((d) => [d.date, d.currency, money(d.recharge), money(d.granted), money(d.consumptionPaid), money(d.consumptionGranted)]))
  writeCsv(join(outDir, '按模型汇总.csv'), ['模型', '钱包类型', '币种', '费用'], result.byModel.map((m) => [m.model, m.wallet, m.currency, money(m.cost)]))
  const summary = {
    generatedAt: new Date().toISOString(),
    range: result.range,
    totals: result.totals,
    rechargeByCurrency: result.recharge,
    grantsByCurrency: result.grants,
    consumptionByWallet: result.consumption,
    ...extra,
  }
  writeFileSync(join(outDir, '汇总.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
  return summary
}

// ---------------------------------------------------------------------------
// 自测（离线）
// ---------------------------------------------------------------------------

function selftest() {
  let failed = 0
  const check = (name, cond, detail = '') => {
    if (cond) log(`  ✓ ${name}`)
    else {
      failed += 1
      log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
    }
  }

  log('\n[1/3] ZIP / CSV 解析')
  const zip = makeZip([
    ['cost-2026-11.csv', 'start_time_iso,model,name,wallet_type,currency,cost\r\n2026-11-01T00:00:00+08:00,deepseek-flash,deepseek-flash,Paid,CNY,1.23\r\n2026-11-02T00:00:00+08:00,deepseek-v4-pro,deepseek-v4-pro,Granted,CNY,0.5\r\n'],
    ['amount-2026-11.csv', 'start_time_iso,model,api_key_name,type,price,amount\r\n2026-11-01T00:00:00+08:00,deepseek-flash,k1,input_cache_hit_tokens,0.00000004,1000\r\n'],
  ])
  const parsed = parseZip(zip)
  check('ZIP 条目数 = 2', parsed.size === 2, `实际 ${parsed.size}`)
  const costRows = parseCsv(parsed.get('cost-2026-11.csv').toString('utf8'))
  check('cost CSV 行数 = 2', costRows.length === 2, `实际 ${costRows.length}`)
  check('cost 行字段正确', costRows[0].model === 'deepseek-flash' && costRows[0].wallet_type === 'Paid')
  const amountRows = parseCsv(parsed.get('amount-2026-11.csv').toString('utf8'))
  check('amount CSV 行数 = 1', amountRows.length === 1)
  const quoted = parseCsv('a,b\r\n"x,1","he said ""hi"""\r\n')
  check('CSV 引号/逗号处理', quoted[0].a === 'x,1' && quoted[0].b === 'he said "hi"')

  log('\n[2/3] 聚合与区间过滤')
  const result = aggregate({
    costRows: [
      { start_time_iso: '2026-11-01T00:00:00+08:00', model: 'deepseek-flash', wallet_type: 'Paid', currency: 'CNY', cost: 1.5 },
      { start_time_iso: '2026-11-02T00:00:00+08:00', model: 'deepseek-flash', wallet_type: 'Granted', currency: 'CNY', cost: 0.5 },
      { start_time_iso: '2026-10-01T00:00:00+08:00', model: 'deepseek-flash', wallet_type: 'Paid', currency: 'CNY', cost: 99 },
    ],
    usageRows: [
      { start_time_iso: '2026-11-01T00:00:00+08:00', model: 'deepseek-flash', api_key_name: 'k1', type: 'output_tokens', price: 0.0000008, amount: 1000 },
    ],
    paymentOrders: [
      { payment_order_id: 'o1', paid_at: 1793980800, amount: 50, currency: 'CNY', payment_order_status: 'success', payment_channel: 'alipay' },
      { payment_order_id: 'o2', paid_at: 1793980800 + 40 * 86400, amount: 100, currency: 'CNY', payment_order_status: 'success' },
    ],
    bonusOrders: [{ created_at: 1793980800, amount: 10, currency: 'CNY', description: '新人赠金' }],
    from: '2026-11-01',
    to: '2026-11-30',
  })
  check('充值合计 = 50', result.totals.recharge === 50, `实际 ${result.totals.recharge}`)
  check('充值订单数 = 1（区间外被过滤）', result.totals.orders === 1)
  check('Paid 消费 = 1.5', result.totals.consumptionPaid === 1.5)
  check('Granted 消费 = 0.5', result.totals.consumptionGranted === 0.5)
  check('赠金 = 10', result.totals.granted === 10)
  check('区间外消费被过滤', result.cost.every((r) => r.date >= '2026-11-01' && r.date <= '2026-11-30'))

  log('\n[2b] 输出文件')
  const tmpOut = mkdtempSync(join(tmpdir(), 'ds-ledger-selftest-'))
  try {
    writeOutputs(tmpOut, result)
    const expected = ['充值订单.csv', '赠金订单.csv', '消费明细.csv', '用量明细.csv', '按日汇总.csv', '按模型汇总.csv', '汇总.json']
    const names = readdirSync(tmpOut)
    check('7 个输出文件齐全', expected.every((f) => names.includes(f)), `实际 ${names.join(',')}`)
    const summary = JSON.parse(readFileSync(join(tmpOut, '汇总.json'), 'utf8'))
    check('汇总.json 充值合计 = 50', summary.totals.recharge === 50, `实际 ${summary.totals.recharge}`)
    check('充值订单.csv 带 BOM（Excel 友好）', readFileSync(join(tmpOut, '充值订单.csv'))[0] === 0xef)
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }

  log('\n[3/3] 浏览器 token 扫描（只读，不打印完整 token）')
  const tokens = scanBrowserTokens()
  check('扫描不抛错', Array.isArray(tokens))
  log(`  · 本机候选 token 数：${tokens.length}` + (tokens[0] ? `（${tokens[0].browser}:${tokens[0].profile}，${mask(tokens[0].token)}）` : '（没扫到，可改用 --token 手动给）'))

  if (failed) {
    log(`\n自测失败：${failed} 项\n`)
    process.exit(1)
  }
  log('\n自测通过 ✓\n')
  process.exit(0)
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

async function main() {
  const argv = process.argv.slice(2)
  if (hasArg(argv, '--help') || hasArg(argv, '-h')) {
    log(`用法：node deepseek-ledger.mjs [选项]

  --from YYYY-MM-DD     起始日期（含），默认 30 天前
  --to   YYYY-MM-DD     结束日期（含），默认今天
  --out  DIR            输出目录，默认 ./out/<from>_<to>
  --token TOKEN         直接给平台 userToken
  --token-file FILE     从文件读 token
  --token-clipboard     从剪贴板读 token（复制 cookie 值后用）
  --any-origin          自动读 token 时不过滤站点（会先拿 chat.deepseek.com 的试）
  --scan                只扫描本机浏览器 token，不联网
  --check               只校验 token（拉账户摘要）
  --selftest            离线自测（ZIP/CSV/聚合/token 扫描）
  --tz 28800            时区偏移秒数，默认北京时间
  --debug               打印更多过程信息（不打印完整 token）
`)
    return
  }
  if (hasArg(argv, '--selftest')) selftest()

  const tz = Number(argValue(argv, '--tz') ?? TZ_DEFAULT)
  const debug = hasArg(argv, '--debug')
  const to = parseDay(argValue(argv, '--to'), todayLocal(tz))
  const from = parseDay(argValue(argv, '--from'), addDays(to, -29))
  if (from > to) die(`--from(${from}) 不能晚于 --to(${to})`)
  const outDir = resolve(argValue(argv, '--out') || join(process.cwd(), 'out', `${from}_${to}`))

  // 读 token：--token > 环境变量 > token 文件 > 剪贴板 > 浏览器 Local Storage
  let token = sanitizeToken(argValue(argv, '--token') || process.env.DEEPSEEK_PLATFORM_TOKEN || '')
  if (!token) {
    const tokenFile = argValue(argv, '--token-file')
    if (tokenFile) token = sanitizeToken(readFileSync(tokenFile, 'utf8'))
  }
  if (!token && hasArg(argv, '--token-clipboard')) {
    try {
      const text = execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-Clipboard -Raw'], { encoding: 'utf8' })
      token = sanitizeToken(text)
      if (token && debug) log(`从剪贴板读到 token：${mask(token)}（长度 ${token.length}）`)
    } catch (error) {
      log(`（读剪贴板失败：${error.message}，可改用 --token 直接给）`)
    }
  }
  const allowAnyOrigin = hasArg(argv, '--any-origin')
  if (!token && !hasArg(argv, '--no-token-scan')) {
    const tokens = scanBrowserTokens(allowAnyOrigin ? { origin: '' } : {})
    if (tokens.length) {
      token = tokens[0].token
      if (debug) log(`扫描到 ${tokens.length} 个候选 token，取最新的 ${tokens[0].origin || '未知站点'}（${tokens[0].browser}:${tokens[0].profile}）`)
    }
  }

  if (hasArg(argv, '--scan')) {
    const strict = scanBrowserTokens()
    const loose = scanBrowserTokens({ origin: '' })
    if (strict.length) {
      log('✓ 找到 platform.deepseek.com 的 userToken（来自 Local Storage）：')
      for (const t of strict) log(`  ${mask(t.token)}  len=${t.token.length}  ${t.origin}  ${t.browser}:${t.profile}:${t.file}`)
    } else if (loose.length) {
      log('✗ 没找到 platform.deepseek.com 自己的 userToken —— 平台很可能把登录态放在 cookie 里，而不是 Local Storage。')
      log('  本机其它站点扫到的 userToken（多为 chat.deepseek.com，不一定能被平台接口接受）：')
      for (const t of loose) log(`  ${mask(t.token)}  ${t.origin || '未知站点'}  ${t.browser}:${t.profile}`)
      log('')
      log('  拿平台 token 的最快方式（二选一，约 30 秒）：')
      log('   A. 登录 https://platform.deepseek.com/ → F12 → Application → Cookies → https://platform.deepseek.com')
      log('      → 复制 userToken 的值，然后跑：node deepseek-ledger.mjs --token-clipboard --from ... --to ...')
      log('   B. 登录平台 → F12 → Network → 任一 /api/v0/ 请求 → Request Headers → 复制 Authorization 里 Bearer 后面那串。')
    } else {
      log('✗ 没扫到任何 userToken。请先登录 https://platform.deepseek.com/ 再试，或用 --token / --token-clipboard 手动给。')
    }
    return
  }

  if (!token) {
    die(
      '没有可用的平台登录态。\n' +
        '  · 自动读 Local Storage 只对"平台把 userToken 存在 localStorage"的环境有效；\n' +
        '  · 平台多数情况下把登录态放在 cookie 里，请手动取一次：登录平台 → F12 → Application → Cookies → platform.deepseek.com → 复制 userToken，\n' +
        '    然后：node deepseek-ledger.mjs --token-clipboard --from 2026-10-01 --to 2026-11-29\n' +
        '  · 或 --token <值> / --token-file <文件> / 环境变量 DEEPSEEK_PLATFORM_TOKEN。',
    )
  }
  if (debug) log(`使用 token：${mask(token)}（长度 ${token.length}）`)

  try {
    if (hasArg(argv, '--check')) {
      log('校验登录态（拉账户摘要）…')
      const summary = await fetchSummary(token, tz)
      log('✓ 登录态有效')
      log('账户摘要：' + JSON.stringify(summary).slice(0, 1200))
      return
    }

    log(`区间：${from} ~ ${to}（UTC+8）`)
    log('拉取充值/赠金订单…')
    const { paymentOrders, bonusOrders } = await fetchInvoices(token, tz)
    log(`  ${paymentOrders.length} 笔支付订单，${bonusOrders.length} 笔赠金订单`)

    let summary = null
    try {
      summary = await fetchSummary(token, tz)
    } catch (error) {
      if (error instanceof AuthError) throw error
      log(`（账户摘要拉取失败，跳过：${error.message}）`)
    }

    const fromEpoch = dayStartEpoch(from, tz)
    const toEpoch = dayStartEpoch(addDays(to, 1), tz)
    log('拉取消费明细（平台导出，按 30 天窗口切片）…')
    const { cost, amount } = await fetchUsage(token, fromEpoch, toEpoch, tz, (n, s, e) => {
      if (debug) log(`  窗口 ${n}: ${new Date(s * 1000).toISOString().slice(0, 10)} ~ ${new Date(e * 1000).toISOString().slice(0, 10)}`)
    })
    log(`  cost 行 ${cost.length} 条，amount 行 ${amount.length} 条（切窗边界可能重复，下面去重）`)

    const dedupe = (rows, keyOf) => {
      const seen = new Set()
      return rows.filter((row) => {
        const key = keyOf(row)
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
    }
    const costUniq = dedupe(cost, (r) => [r.start_time_iso, r.model, r.name, r.wallet_type, r.currency, r.cost].join('|'))
    const amountUniq = dedupe(amount, (r) => [r.start_time_iso, r.model, r.api_key_name, r.type, r.price, r.amount].join('|'))
    log(`  去重后：cost ${costUniq.length} 条，amount ${amountUniq.length} 条`)

    const result = aggregate({ costRows: costUniq, usageRows: amountUniq, paymentOrders, bonusOrders, from, to, tz })
    const outSummary = writeOutputs(outDir, result, { accountSummary: summary })

    log('')
    for (const line of summaryLines(result)) log(line)
    log('')
    log(`输出目录：${outDir}`)
    log(`  充值订单.csv / 赠金订单.csv / 消费明细.csv / 用量明细.csv / 按日汇总.csv / 按模型汇总.csv / 汇总.json`)
    if (outSummary.accountSummary) log('（账户摘要已写入 汇总.json 的 accountSummary 字段，可用于对账）')
  } catch (error) {
    if (error instanceof AuthError) die(error.message)
    die(`${error.message}\n提示：脚本需要在能访问 platform.deepseek.com 的终端里运行；token 过期请重新登录平台后重跑。`)
  }
}

main()
