/**
 * 蚂蚁百灵（Ant Ling）的 magpie / OpenCode v1 供应商插件。
 *
 * 平台：https://chat.ant-ling.com （API 控制台 /platform/api）
 * 端点：https://api.ant-ling.com/v1 （OpenAI 兼容：/v1/chat/completions、/v1/models）
 * 鉴权：Authorization: Bearer <API Key>
 *
 * ## 它做什么
 *
 *   1. `config` 钩子声明供应商 `antling` 与初始模型清单；
 *   2. `auth.methods` 提供标准 API Key 录入（authorize 会真实请求
 *      /v1/models 校验 key，只读接口、不消耗余额）；
 *   3. `auth.loader` 把 key 交给 magpie，按 @ai-sdk/openai-compatible
 *      发 `Authorization: Bearer <key>`；
 *   4. `auth.usage` 读取百灵控制台的可用余额与赠金（`/api/recharge/balance`、
 *      `/api/recharge/credits`）。这两个接口用控制台登录态（Cookie）鉴权，
 *      API Key 本身查不到账务数据；因此另提供一个“浏览器登录（补全赠金 / 余额）”
 *      方式：打开独立 Chrome/Edge 窗口，登录 chat.ant-ling.com 后自动读取会话
 *      Cookie 并存入账号 metadata，不手工复制 Cookie。
 *
 * ## 模型清单
 *
 * 百灵的公开模型 id 目录不固定，config 里给的是初始清单；装好插件后运行
 *
 *     magpie provider models antling
 *
 * magpie 会从上游 `/v1/models` 拉取真实目录（需要已登录）。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join as joinPath } from 'node:path'
import { buildModels, DEFAULT_BASE_URL } from './models.mjs'

export const PROVIDER = 'antling'

const CONSOLE_BASE = 'https://chat.ant-ling.com'
const CONSOLE_URL = `${CONSOLE_BASE}/platform/finance/recharge`
const USER_AGENT = 'magpie-antling-auth/0.2.0'
const CONSOLE_TIMEOUT_MS = 20_000

export default async function AntLingPlugin(input = {}) {
  const opts = input?.magpie?.options ?? input?.magpie?.option ?? {}
  const baseUrl = String(
    opts.baseUrl ??
    opts.baseURL ??
    globalThis.process?.env?.ANT_LING_BASE_URL ??
    DEFAULT_BASE_URL,
  ).replace(/\/+$/, '')

  return {
    // ------------------------------------------------------------ 供应商与模型
    config: async (cfg) => {
      cfg.provider ??= {}
      // ??=：不覆盖用户在 magpie 里已有的 antling 配置
      cfg.provider[PROVIDER] ??= {
        name: '百灵 Ant Ling',
        npm: '@ai-sdk/openai-compatible', // chat completions
        api: baseUrl,
        models: buildModels(),
      }
    },

    // ---------------------------------------------------------------- 登录
    auth: {
      provider: PROVIDER,
      keysUrl: `${CONSOLE_BASE}/platform/api`,
      maxConcurrency: 8,

      methods: [
        {
          type: 'api',
          label: 'API Key（百灵开放平台）',
          placeholder: 'ant-ling-…',
        prompts: [
        { type: 'text', key: 'accountName', message: '第一栏＝凭证标识：给它起个名字（如「百灵主号」），不是 Key', required: false },
        { type: 'text', key: 'apiKey', message: '第二栏＝粘贴百灵 API Key（chat.ant-ling.com/platform/api → 密钥管理）', placeholder: 'ant-ling-…', required: true },
      ],
        async authorize(inputs) {
            const key =
              typeof inputs === 'string'
                ? inputs.trim()
                : String(inputs?.key ?? inputs?.apiKey ?? '').trim()
            if (key.length === 0) {
              return { type: 'failed', error: '需要粘贴百灵 API Key（chat.ant-ling.com/platform/api → 密钥管理）' }
            }

            // 真实校验：/v1/models 需要鉴权、只读、不消耗余额。
            try {
              const res = await fetch(`${baseUrl}/models`, {
                headers: { Authorization: `Bearer ${key}` },
                signal: AbortSignal.timeout(15_000),
              })
              if (res.ok) {
                let count
                try {
                  const body = await res.json()
                  count = Array.isArray(body?.data) ? body.data.length : undefined
                } catch { /* 保留成功结果即可 */ }
                return {
                  type: 'success',
                  key,
                  metadata: {
                    accountName: typeof inputs?.accountName === 'string' && inputs.accountName.trim() ? inputs.accountName.trim() : undefined,
                    models: count,
                    baseUrl,
                  },
                }
              }
              const bodyText = await res.text().catch(() => '')
              if (res.status === 401) {
                return { type: 'failed', error: `API Key 无效（${codeOf(bodyText) || '401'}）——请到 chat.ant-ling.com/platform/api 重新复制` }
              }
              return { type: 'failed', error: `上游返回 HTTP ${res.status}：${bodyText.slice(0, 200)}` }
            } catch (error) {
              return { type: 'failed', error: `网络错误：${error?.message ?? error}` }
            }
          },
        },
        {
          type: 'oauth',
          label: '浏览器登录（补全赠金 / 余额）',
          prompts: [
            { type: 'text', key: 'apiKey', message: '百灵 API Key（与已有账号同一个 Key，用于把控制台会话合并到该账号）', placeholder: 'sk-…', required: true },
            { type: 'text', key: 'accountName', message: '凭证标识（可选，如「百灵主号」）', required: false },
          ],
          async authorize(inputs) {
            return browserLoginAuthorize(inputs, baseUrl)
          },
        },
      ],

      /** 每个账号的请求参数：OpenAI 兼容，Bearer 即可 */
      async loader(getAuth) {
        const auth = await getAuth()
        const key = typeof auth?.key === 'string' ? auth.key : ''
        if (key.length === 0) {
          const error = new Error('百灵：未登录（缺少 API Key）')
          error.signIn = 'required'
          throw error
        }
        return { baseURL: baseUrl, apiKey: key }
      },

      /**
       * 余额 / 赠金来自百灵控制台（Cookie 登录态）。没有会话时返回可操作的提示，
       * 而不是让 magpie 显示「暂无额度数据」。
       */
      async usage(getAuth, _provider, usageOptions = {}) {
        const auth = await getAuth()
        const md = auth?.metadata || {}
        const cookie = String(md.consoleCookie || md.cookie || '').trim()
        if (!cookie) {
          return {
            windows: [],
            error: '未绑定百灵控制台会话：在 Providers 里对百灵选「浏览器登录（补全赠金 / 余额）」登录一次即可显示赠金和余额（API Key 本身查不到赠金）',
          }
        }
        try {
          const [balanceData, creditsData] = await Promise.all([
            fetchConsoleJson('/api/recharge/balance', cookie, usageOptions),
            fetchConsoleJson('/api/recharge/credits', cookie, usageOptions),
          ])
          return usageFromConsole(balanceData, creditsData, { accountName: md.accountName })
        } catch (error) {
          if (isSessionMissing(error)) {
            return {
              windows: [],
              error: '百灵控制台会话已失效：重新执行「浏览器登录（补全赠金 / 余额）」登录一次即可恢复赠金显示',
            }
          }
          return { windows: [], error: `百灵额度读取失败：${error?.message ?? error}` }
        }
      },
    },
  }
}

// ---------------------------------------------------------------------------
// 百灵控制台账务接口
// ---------------------------------------------------------------------------

function toNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value)
  return undefined
}

function fmtMoney(value) {
  const n = toNumber(value)
  if (n === undefined) return ''
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/** ISO 时刻 → 北京时间 "YYYY-MM-DD HH:mm"（文案里给人看的到期时间） */
function fmtBeijingMinute(value) {
  const ms = Date.parse(value)
  if (Number.isNaN(ms)) return ''
  const bj = new Date(ms + 8 * 3600_000).toISOString()
  return `${bj.slice(0, 10)} ${bj.slice(11, 16)}`
}

function round(value, digits = 6) {
  const f = 10 ** digits
  return Math.round(value * f) / f
}

function isoOf(value) {
  if (value == null || value === '') return ''
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? '' : d.toISOString()
}

function consoleErrorText(json) {
  return String(json?.errorMsg || json?.errorDetail || json?.message || json?.error || '').trim()
}

function unwrapConsole(json) {
  if (json == null || typeof json !== 'object') throw new Error('百灵控制台返回为空')
  if (json.success === false) {
    const err = new Error(consoleErrorText(json) || json.errorCode || '百灵控制台请求失败')
    err.code = String(json.errorCode || '')
    err.console = true
    throw err
  }
  if ('data' in json && json.data !== undefined) return json.data
  return json
}

function timeoutSignal(signal, ms = CONSOLE_TIMEOUT_MS) {
  const timeout = AbortSignal.timeout(ms)
  if (!signal) return timeout
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeout])
  return signal
}

async function fetchConsoleJson(pathname, cookie, options = {}) {
  const res = await fetch(CONSOLE_BASE + pathname, {
    headers: {
      Accept: 'application/json',
      Cookie: cookie,
      'User-Agent': USER_AGENT,
      Referer: CONSOLE_URL,
    },
    signal: timeoutSignal(options?.signal),
  })
  const text = await res.text().catch(() => '')
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { /* 非 JSON 响应按 HTTP 错误处理 */ }
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}${consoleErrorText(json) ? ': ' + consoleErrorText(json) : ''}`)
    err.code = String(json?.errorCode || res.status)
    throw err
  }
  if (json == null) throw new Error('百灵控制台返回了无法解析的内容')
  return unwrapConsole(json)
}

/**
 * 控制台余额 + 赠金 → magpie auth.usage 结果。
 *
 * balanceData: { balance, availableBalance }
 * creditsData: { credits: [{ creditAmount, remainingAmount, expireTime, priceKeys, id }] }
 */
function usageFromConsole(balanceData, creditsData, { accountName } = {}) {
  const balanceObj = balanceData && typeof balanceData === 'object' ? balanceData : {}
  const available = toNumber(balanceObj.availableBalance) ?? toNumber(balanceObj.balance)

  const rawCredits = Array.isArray(creditsData?.credits)
    ? creditsData.credits
    : Array.isArray(creditsData) ? creditsData : []
  const activeCredits = rawCredits.filter((credit) => {
    if (!credit || typeof credit !== 'object') return false
    const remaining = toNumber(credit.remainingAmount) ?? 0
    if (remaining <= 0) return false
    const expires = isoOf(credit.expireTime)
    if (expires && Date.parse(expires) <= Date.now()) return false
    return true
  })

  const windows = []
  const creditsRemaining = round(activeCredits.reduce(
    (sum, credit) => sum + (toNumber(credit.remainingAmount) ?? 0),
    0,
  ))
  const creditsTotal = round(activeCredits.reduce(
    (sum, credit) => sum + (toNumber(credit.creditAmount) ?? 0),
    0,
  ))
  const expiring = activeCredits
    .map((credit) => ({
      iso: isoOf(credit.expireTime),
      remaining: toNumber(credit.remainingAmount) ?? 0,
    }))
    .filter((credit) => credit.iso)
    .sort((a, b) => Date.parse(a.iso) - Date.parse(b.iso))
  const soonest = expiring[0]
  const soonestAt = soonest ? fmtBeijingMinute(soonest.iso) : ''
  const soonestLeft = soonest ? round(Math.min(creditsRemaining, soonest.remaining)) : 0
  if (creditsRemaining > 0 && creditsTotal > 0) {
    let giftDisplay = `剩余 ¥${fmtMoney(creditsRemaining)} / ¥${fmtMoney(creditsTotal)}`
    if (soonestAt) {
      giftDisplay += soonestLeft >= creditsRemaining
        ? ` · ${soonestAt} 到期作废`
        : ` · 其中 ¥${fmtMoney(soonestLeft)} 于 ${soonestAt} 到期作废`
    }

    const window = {
      name: activeCredits.length > 1 ? `赠金（${activeCredits.length} 笔）` : '赠金',
      // 用「本金总额 / 剩余」算真实进度：余额不变时也能在卡片和路由组上画进度条
      used: creditsTotal > 0 ? (100 * (creditsTotal - creditsRemaining)) / creditsTotal : 100,
      amount: round(creditsTotal - creditsRemaining),
      limit: creditsTotal,
      unit: '¥',
      display: giftDisplay,
    }
    if (soonest) {
      window.runsOutAt = soonest.iso
      window.runsOut = soonestLeft
    }
    windows.push(window)
  }

  if (available === undefined && windows.length === 0) {
    throw new Error('控制台没有返回可用余额或赠金')
  }

  const out = { windows, plan: '百灵开放平台' }
  // 官方计费升级说明：availableBalance = 赠金抵扣券 + 充值余额之和；每月 1 日
  // 发放的 10 元 Token 抵扣券仅当月有效、月末到期不结转；充值余额不过期。
  // 外层 balance 不再单独显示，统一并入「余额（赠金 + 充值）」钱包窗口。
  // 钱包窗口不要带 resetsAt：magpie 会把钱包当周期窗口显示「Resets <月末>」，
  // 并把它当作月末刷新/到期的窗口参与路由；本月赠金券的到期由上面的「赠金」
  // 窗口用 runsOutAt / runsOut 表达，充值余额没有到期时间。
  if (available !== undefined) {
    const recharged = round(Math.max(0, available - creditsRemaining))
    let name = '余额（赠金 + 充值）'
    let note
    if (creditsRemaining > 0 && recharged > 0) {
      // 赠金当月有效、充值长期有效：分开写清，不把整笔钱说成会过期
      note = `赠金 ¥${fmtMoney(creditsRemaining)}${soonestAt ? ` ${soonestAt} 到期` : ''} + 充值 ¥${fmtMoney(recharged)} 长期有效`
    } else if (creditsRemaining > 0) {
      name = '余额（赠金）'
      if (soonestAt) {
        const lapsing = soonestLeft >= creditsRemaining
          ? `全部 ¥${fmtMoney(creditsRemaining)}`
          : `其中 ¥${fmtMoney(soonestLeft)}`
        note = `${lapsing} 为赠金，${soonestAt} 到期作废`
      } else {
        note = `全部 ¥${fmtMoney(creditsRemaining)} 为赠金，无到期时间`
      }
    } else if (recharged > 0) {
      name = '余额（充值）'
      note = `全部 ¥${fmtMoney(recharged)} 为充值余额，长期有效`
    } else {
      note = '无可用余额'
    }
    const walletText = `¥ ${fmtMoney(available)}（${note}）`
    windows.push({
      name,
      balance: available,
      balanceText: walletText,
      display: walletText,
      unit: '¥',
    })
  }
  if (accountName) out.user = String(accountName)
  return out
}

function isSessionMissing(error) {
  const code = String(error?.code || '')
  const message = String(error?.message || '')
  return code === 'USER_NOT_LOGIN'
    || /USER_NOT_LOGIN|error\.user\.not\.login|HTTP 401|HTTP 403|未登录/i.test(message)
}

// ---------------------------------------------------------------------------
// 浏览器登录（Chrome/Edge + CDP）：只取 chat.ant-ling.com 的控制台会话 Cookie
// ---------------------------------------------------------------------------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function browserCandidates() {
  const list = []
  if (process.env.MAGPIE_ANTLING_BROWSER) list.push(process.env.MAGPIE_ANTLING_BROWSER)
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)
    for (const root of roots) {
      list.push(joinPath(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))
      list.push(joinPath(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    }
    list.push('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
    list.push('C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe')
    list.push('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe')
    list.push('C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe')
    list.push(joinPath(homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'))
  } else if (process.platform === 'darwin') {
    list.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    list.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')
  } else {
    list.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge')
  }
  return [...new Set(list)]
}

function findBrowser() {
  for (const p of browserCandidates()) {
    try {
      if (p && existsSync(p)) return p
    } catch { /* 试下一个 */ }
  }
  return null
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

function openCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    let ws
    try {
      ws = new WebSocket(wsUrl)
    } catch (err) {
      reject(err)
      return
    }
    const pending = new Map()
    let seq = 0
    ws.addEventListener('message', (ev) => {
      let msg
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data))
      } catch {
        return
      }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'))
        else p.resolve(msg.result)
      }
    })
    ws.addEventListener('open', () => resolve({
      ws,
      send(method, params = {}) {
        return new Promise((res, rej) => {
          const id = ++seq
          pending.set(id, { resolve: res, reject: rej })
          ws.send(JSON.stringify({ id, method, params }))
        })
      },
      close() {
        try { ws.close() } catch { /* 已关闭 */ }
      },
    }))
    ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')))
  })
}

function ensureProfileDir(preferred) {
  const candidates = []
  if (preferred) candidates.push(preferred)
  candidates.push(joinPath(tmpdir(), 'magpie-antling-login-profile'))
  let lastErr = null
  for (const dir of candidates) {
    try {
      mkdirSync(dir, { recursive: true })
      return dir
    } catch (err) {
      lastErr = err
    }
  }
  throw new Error(`无法创建浏览器登录配置目录：${lastErr?.message || '未知错误'}`)
}

async function startBrowserLogin({ profileDir } = {}) {
  const exe = findBrowser()
  if (!exe) throw new Error('找不到 Chrome 或 Edge 浏览器（可设环境变量 MAGPIE_ANTLING_BROWSER 指向 chrome.exe）')
  const dir = ensureProfileDir(profileDir)
  const port = await getFreePort()
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${dir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1200,900',
    CONSOLE_URL,
  ]
  const proc = spawn(exe, args, { stdio: 'ignore' })
  proc.on('error', () => {})
  const started = Date.now()
  let up = false
  while (Date.now() - started < 20_000) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (r.ok) { up = true; break }
    } catch { /* 还没起来 */ }
    await sleep(300)
  }
  if (!up) {
    try { proc.kill() } catch { /* 已退出 */ }
    throw new Error('浏览器启动超时：没有等到调试端口')
  }
  return { proc, port, exe, dir }
}

function stopBrowserLogin(state) {
  try { state?.proc?.kill() } catch { /* 已退出 */ }
}

async function getBrowserPage(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/list`)
    if (!r.ok) return null
    const list = await r.json()
    return list.find((t) => t.type === 'page' && String(t.url || '').includes('ant-ling'))
      || list.find((t) => t.type === 'page')
      || null
  } catch {
    return null
  }
}

async function readBrowserCookie(cdp) {
  try { await cdp.send('Network.enable', {}) } catch { /* 已启用 */ }
  const r = await cdp.send('Network.getCookies', {
    urls: [CONSOLE_BASE + '/', CONSOLE_URL],
  })
  const cookies = Array.isArray(r?.cookies) ? r.cookies : []
  const m = new Map()
  for (const c of cookies) {
    if (c?.name) m.set(c.name, c.value ?? '')
  }
  return [...m].map(([k, v]) => `${k}=${v}`).join('; ')
}

async function waitForBrowserLogin(state, { timeoutMs = 300_000, intervalMs = 1500, signal } = {}) {
  const started = Date.now()
  let cdp = null
  try {
    while (Date.now() - started < timeoutMs) {
      if (signal?.aborted) return { ok: false, error: '已取消浏览器登录' }
      try {
        if (!cdp) {
          const page = await getBrowserPage(state.port)
          if (page?.webSocketDebuggerUrl) cdp = await openCdp(page.webSocketDebuggerUrl)
        }
        if (cdp) {
          const cookie = await readBrowserCookie(cdp)
          if (cookie) {
            try {
              const [balanceData, creditsData] = await Promise.all([
                fetchConsoleJson('/api/recharge/balance', cookie),
                fetchConsoleJson('/api/recharge/credits', cookie),
              ])
              const usage = usageFromConsole(balanceData, creditsData)
              return { ok: true, cookie, usage }
            } catch { /* 还没登录成功，或页面临时跳转，继续等 */ }
          }
        }
      } catch {
        cdp = null
      }
      await sleep(intervalMs)
    }
    return { ok: false, error: '浏览器登录超时：请重新点击「浏览器登录（补全赠金 / 余额）」再试' }
  } finally {
    try { cdp?.close() } catch { /* 已关闭 */ }
  }
}

async function browserLoginAuthorize(inputs, baseUrl) {
  const apiKey = String(inputs?.apiKey ?? inputs?.key ?? '').trim()
  if (!apiKey) throw new Error('请先填写百灵 API Key（与已有账号同一个 Key）')

  // 校验 Key 与模型数量；仍只读、不消耗余额。
  let modelCount
  try {
    const res = await fetch(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const body = await res.json().catch(() => ({}))
    if (Array.isArray(body?.data)) modelCount = body.data.length
  } catch (error) {
    throw new Error(`百灵 API Key 校验失败：${error?.message ?? error}`)
  }

  const state = await startBrowserLogin()
  return {
    url: CONSOLE_URL,
    instructions: '已打开专用百灵控制台窗口（独立 Chrome/Edge 配置，不影响平时浏览器）。请在这个窗口里用与 API Key 相同的账号登录 chat.ant-ling.com；登录成功后会自动保存控制台会话并显示赠金/余额，无需手工复制 Cookie。若同时弹出了普通浏览器标签页，请忽略它，用专用窗口。',
    method: 'auto',
    async callback(_code, opts = {}) {
      try {
        const r = await waitForBrowserLogin(state, { signal: opts?.signal })
        if (!r.ok) return { type: 'failed', error: r.error }
        const accountName = typeof inputs?.accountName === 'string' && inputs.accountName.trim()
          ? inputs.accountName.trim()
          : undefined
        return {
          type: 'success',
          key: apiKey,
          metadata: {
            ...(accountName ? { accountName } : {}),
            ...(modelCount !== undefined ? { models: modelCount } : {}),
            baseUrl,
            consoleCookie: r.cookie,
          },
        }
      } catch (error) {
        return { type: 'failed', error: `浏览器登录失败：${error?.message ?? error}` }
      } finally {
        stopBrowserLogin(state)
      }
    },
  }
}

function codeOf(bodyText) {
  try {
    const j = JSON.parse(bodyText)
    return j?.error?.code ?? j?.code ?? ''
  } catch { return '' }
}

export const _internal = {
  PROVIDER,
  CONSOLE_BASE,
  CONSOLE_URL,
  unwrapConsole,
  fetchConsoleJson,
  usageFromConsole,
  isSessionMissing,
  findBrowser,
  browserCandidates,
  startBrowserLogin,
  stopBrowserLogin,
  waitForBrowserLogin,
  readBrowserCookie,
  ensureProfileDir,
  browserLoginAuthorize,
  toNumber,
  fmtMoney,
}
