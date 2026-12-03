/**
 * usage-widget 本机余额账本（Host 侧）。
 *
 * 背景：DeepSeek 没有公开的消费/充值接口，但 DSH 已登录的账户服务能读到「当前余额」。
 * 客户端每 60 秒采一次余额（见 client.js 的 refreshBalance），把样本 POST 到本模块，
 * 由本模块落成 JSONL（只存本机，不上传），再用相邻样本的差值反推：
 *   · 充值     = 充值余额（total − bonus）上升
 *   · 消费     = 总余额下降（含退款 / 赠金过期造成的下降，界面会注明）
 *   · 赠金变化 = bonus 余额变化（发放 / 过期）
 *
 * 已知限制（界面也会写）：
 *   · 只能记录「开始采样之后」的数据，历史补不回来；
 *   · 两次采样之间若同时有充值和消费，只能看到净变化；
 *   · 拿不到订单号 / 支付渠道 / 发票信息（那些要平台登录态接口）。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const KEEP_DAYS = 400
export const MAX_SAMPLES = 20000
/** 余额完全没变时，最多每隔这么久才补一个心跳样本。 */
const SAME_VALUE_HEARTBEAT_MS = 30 * 60 * 1000
/** 判定「余额变化」的最小金额（避免浮点噪声）。 */
const EPS = 0.0001

export function defaultDataDir() {
  const env = process.env.DSH_HOME
  const base = env && String(env).trim() ? String(env).trim() : join(homedir(), '.dsh')
  return join(base, 'usage-widget')
}

function round(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.round(n * 100) / 100
}

function pad2(value) {
  return String(value).padStart(2, '0')
}

function localDate(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function startOfLocalDay(ms) {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

function normalizeWallets(list) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const wallet of list) {
    if (!wallet) continue
    const currency = typeof wallet.currency === 'string' && wallet.currency.trim() ? wallet.currency.trim().toUpperCase() : 'CNY'
    const total = Number(wallet.total)
    if (!Number.isFinite(total)) continue
    const bonus = Number(wallet.bonus)
    out.push({ currency, total, bonus: Number.isFinite(bonus) ? bonus : 0 })
  }
  return out
}

/** 充值余额 = 总余额 − 赠金（平台 total 含 granted；没有赠金时就是 total）。 */
function paidOf(wallet) {
  return Math.max(0, (wallet.total || 0) - (wallet.bonus || 0))
}

function signature(wallets) {
  return wallets
    .map((w) => `${w.currency}:${w.total.toFixed(6)}:${w.bonus.toFixed(6)}`)
    .sort()
    .join('|')
}

function blankWindow() {
  return { recharge: 0, spend: 0, rechargeCount: 0, spendCount: 0, bonusGranted: 0, bonusExpired: 0 }
}

function blankWindows() {
  return { today: blankWindow(), week: blankWindow(), month: blankWindow() }
}

function addEvent(bucket, kind, amount) {
  if (!bucket || !Number.isFinite(amount) || Math.abs(amount) < EPS) return
  if (kind === 'recharge') {
    bucket.recharge += amount
    bucket.rechargeCount += 1
  } else if (kind === 'spend') {
    bucket.spend += amount
    bucket.spendCount += 1
  } else if (kind === 'bonusGranted') {
    bucket.bonusGranted += amount
  } else if (kind === 'bonusExpired') {
    bucket.bonusExpired += amount
  }
}

function roundWindow(bucket) {
  return {
    recharge: round(bucket.recharge),
    spend: round(bucket.spend),
    rechargeCount: bucket.rechargeCount,
    spendCount: bucket.spendCount,
    bonusGranted: round(bucket.bonusGranted),
    bonusExpired: round(bucket.bonusExpired),
  }
}

/**
 * @param {{ dir?: string, now?: () => number }} [options]
 */
export function createLedger(options = {}) {
  const dir = options.dir || defaultDataDir()
  const file = join(dir, 'balance-history.jsonl')
  const sessionFile = join(dir, 'session.json')
  const now = options.now || (() => Date.now())

  function readSession() {
    try {
      const parsed = JSON.parse(readFileSync(sessionFile, 'utf8'))
      if (!parsed || !Number.isFinite(parsed.startedAt)) return null
      return {
        startedAt: parsed.startedAt,
        endedAt: Number.isFinite(parsed.endedAt) ? parsed.endedAt : null,
      }
    } catch (_) {
      return null
    }
  }

  function writeSession(session) {
    try {
      mkdirSync(dir, { recursive: true })
    } catch (_) {
      /* ignore */
    }
    try {
      writeFileSync(sessionFile, session ? JSON.stringify(session) : '', 'utf8')
    } catch (_) {
      /* 写失败不影响主流程 */
    }
  }

  /** 开始一次手动统计：清掉上一次的记录，从当前余额基线重新累计。 */
  function startSession() {
    const session = { startedAt: now(), endedAt: null }
    writeSession(session)
    return session
  }

  /** 结束本次统计：保留最终结果，下次「开始」时才清空。 */
  function endSession() {
    const current = readSession()
    if (!current) return null
    if (current.endedAt) return current
    const session = { startedAt: current.startedAt, endedAt: now() }
    writeSession(session)
    return session
  }

  /**
   * 手动统计窗口的充值 / 消费：以「开始」前最后一个样本为基线，累加窗口内差值。
   */
  function sessionInfo(samples, session) {
    if (!session) return null
    const startMs = session.startedAt
    const endMs = session.endedAt || now()
    const info = {
      active: !session.endedAt,
      startedAt: startMs,
      endedAt: session.endedAt || 0,
      baselineAt: 0,
      currency: 'CNY',
      recharge: 0,
      spend: 0,
      rechargeCount: 0,
      spendCount: 0,
      pending: true,
    }
    if (samples.length === 0) return info

    let baseIndex = -1
    for (let i = 0; i < samples.length; i += 1) {
      if (samples[i].t <= startMs) baseIndex = i
    }
    const from = Math.max(0, baseIndex)
    const currencies = Array.from(new Set(samples.slice(from).flatMap((sample) => sample.wallets.map((wallet) => wallet.currency))))
    const currency = currencies.includes('CNY') ? 'CNY' : currencies[0] || 'CNY'
    const series = []
    for (let i = from; i < samples.length; i += 1) {
      const sample = samples[i]
      if (sample.t > endMs) break
      const wallet = sample.wallets.find((item) => item.currency === currency)
      if (!wallet) continue
      series.push({ t: sample.t, total: wallet.total, bonus: wallet.bonus, paid: paidOf(wallet) })
    }
    if (series.length < 2) return { ...info, currency, baselineAt: series.length ? series[0].t : 0 }
    info.baselineAt = series[0].t
    info.currency = currency
    info.pending = false
    for (let i = 1; i < series.length; i += 1) {
      const prev = series[i - 1]
      const cur = series[i]
      const deltaPaid = cur.paid - prev.paid
      const deltaBonus = cur.bonus - prev.bonus
      const deltaTotal = cur.total - prev.total
      const recharge = deltaPaid > EPS && deltaTotal > EPS ? Math.min(deltaPaid, deltaTotal) : 0
      const spend = deltaPaid < -EPS ? -deltaPaid : 0
      if (recharge > 0) {
        info.recharge += recharge
        info.rechargeCount += 1
      }
      if (spend > 0) {
        info.spend += spend
        info.spendCount += 1
      }
      void deltaBonus
    }
    info.recharge = round(info.recharge)
    info.spend = round(info.spend)
    return info
  }

  function read() {
    if (!existsSync(file)) return []
    let text
    try {
      text = readFileSync(file, 'utf8')
    } catch (_) {
      return []
    }
    const samples = []
    for (const line of text.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const parsed = JSON.parse(trimmed)
        const t = Number(parsed && parsed.t)
        const wallets = normalizeWallets(parsed && parsed.wallets)
        if (!Number.isFinite(t) || t <= 0 || wallets.length === 0) continue
        samples.push({ t, wallets })
      } catch (_) {
        /* 坏行忽略，账本不能因为一行坏数据整块失效 */
      }
    }
    samples.sort((a, b) => a.t - b.t)
    return samples
  }

  function persist(samples) {
    try {
      mkdirSync(dir, { recursive: true })
    } catch (_) {
      /* ignore */
    }
    try {
      if (samples.length === 0) {
        if (existsSync(file)) writeFileSync(file, '', 'utf8')
        return
      }
      writeFileSync(file, samples.map((sample) => JSON.stringify(sample)).join('\n') + '\n', 'utf8')
    } catch (_) {
      /* 写失败不影响插件主流程 */
    }
  }

  /** 追加一个样本；余额没变且距上次不足 30 分钟则跳过。 */
  function append(input) {
    const t = Number(input && input.t) || now()
    const wallets = normalizeWallets(input && input.wallets)
    if (wallets.length === 0) return { ok: false, error: 'no wallets' }
    const samples = read()
    const last = samples[samples.length - 1]
    if (last && signature(last.wallets) === signature(wallets) && t - last.t < SAME_VALUE_HEARTBEAT_MS) {
      return { ok: true, skipped: true, sampleCount: samples.length }
    }
    let next = samples.concat([{ t, wallets }])
    const cutoff = now() - KEEP_DAYS * 24 * 60 * 60 * 1000
    next = next.filter((item) => item.t >= cutoff)
    if (next.length > MAX_SAMPLES) next = next.slice(next.length - MAX_SAMPLES)
    persist(next)
    return { ok: true, skipped: false, sampleCount: next.length }
  }

  /**
   * 聚合成「充值 / 消费 / 赠金」视图（主币种 + 分币种窗口）。
   * @param {number} [days] 明细保留天数（默认 31）
   */
  function aggregates(days = 31) {
    const samples = read()
    if (samples.length === 0) {
      return {
        ok: true,
        empty: true,
        firstAt: 0,
        lastAt: 0,
        sampleCount: 0,
        primary: 'CNY',
        today: roundWindow(blankWindow()),
        week: roundWindow(blankWindow()),
        month: roundWindow(blankWindow()),
        byCurrency: {},
        session: sessionInfo([], readSession()),
        recentRecharges: [],
        daily: [],
      }
    }

    const nowMs = now()
    const todayStart = startOfLocalDay(nowMs)
    const weekStart = todayStart - 6 * 24 * 60 * 60 * 1000
    const monthStart = todayStart - 29 * 24 * 60 * 60 * 1000
    const detailDays = Math.max(1, Math.min(90, Number(days) || 31))
    const detailStart = todayStart - (detailDays - 1) * 24 * 60 * 60 * 1000

    const currencies = Array.from(new Set(samples.flatMap((sample) => sample.wallets.map((wallet) => wallet.currency))))
    const windows = {}
    for (const currency of currencies) windows[currency] = blankWindows()
    const dailyMap = new Map()
    const recharges = []

    for (const currency of currencies) {
      const series = []
      for (const sample of samples) {
        const wallet = sample.wallets.find((item) => item.currency === currency)
        if (!wallet) continue
        series.push({ t: sample.t, total: wallet.total, bonus: wallet.bonus, paid: paidOf(wallet) })
      }
      const buckets = windows[currency]
      for (let i = 1; i < series.length; i += 1) {
        const prev = series[i - 1]
        const cur = series[i]
        const deltaPaid = cur.paid - prev.paid
        const deltaBonus = cur.bonus - prev.bonus
        const deltaTotal = cur.total - prev.total

        const inToday = cur.t >= todayStart
        const inWeek = cur.t >= weekStart
        const inMonth = cur.t >= monthStart
        const targets = []
        if (inToday) targets.push(buckets.today)
        if (inWeek) targets.push(buckets.week)
        if (inMonth) targets.push(buckets.month)

        // 充值：充值余额和总余额同时上升（排除「赠金过期 → 充值余额被动变大」的假充值）
        const recharge = deltaPaid > EPS && deltaTotal > EPS ? Math.min(deltaPaid, deltaTotal) : 0
        // 消费：充值余额下降（赠金消耗、赠金过期不计入这里，单独记在赠金变化）
        const spend = deltaPaid < -EPS ? -deltaPaid : 0
        for (const target of targets) {
          if (recharge > 0) addEvent(target, 'recharge', recharge)
          if (spend > 0) addEvent(target, 'spend', spend)
          if (deltaBonus > EPS) addEvent(target, 'bonusGranted', deltaBonus)
          if (deltaBonus < -EPS) addEvent(target, 'bonusExpired', -deltaBonus)
        }

        if (cur.t >= detailStart) {
          const day = localDate(cur.t)
          const key = `${day}|${currency}`
          const row = dailyMap.get(key) || { date: day, currency, recharge: 0, spend: 0 }
          row.recharge += recharge
          row.spend += spend
          dailyMap.set(key, row)
        }
        if (recharge > 0) recharges.push({ t: cur.t, amount: recharge, currency })
      }
    }

    const primary = currencies.includes('CNY') ? 'CNY' : currencies[0] || 'CNY'
    const primaryWindows = windows[primary] || blankWindows()
    const daily = [...dailyMap.values()]
      .filter((row) => row.currency === primary)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((row) => ({ date: row.date, recharge: round(row.recharge), spend: round(row.spend) }))

    return {
      ok: true,
      empty: false,
      firstAt: samples[0].t,
      lastAt: samples[samples.length - 1].t,
      sampleCount: samples.length,
      primary,
      today: roundWindow(primaryWindows.today),
      week: roundWindow(primaryWindows.week),
      month: roundWindow(primaryWindows.month),
      byCurrency: Object.fromEntries(
        Object.entries(windows).map(([currency, buckets]) => [
          currency,
          {
            today: roundWindow(buckets.today),
            week: roundWindow(buckets.week),
            month: roundWindow(buckets.month),
          },
        ]),
      ),
      session: sessionInfo(samples, readSession()),
      recentRecharges: recharges
        .slice(-20)
        .reverse()
        .map((item) => ({ t: item.t, amount: round(item.amount), currency: item.currency })),
      daily,
    }
  }

  return { dir, file, read, append, aggregates, startSession, endSession, readSession }
}
