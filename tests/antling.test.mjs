import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import AntLingPlugin, { _internal } from '../index.mjs'

const { usageFromConsole, unwrapConsole, isSessionMissing } = _internal
const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function installFetch(handlers) {
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url)
    calls.push({ url: u, init })
    for (const [pattern, handler] of handlers) {
      if (u.includes(pattern)) return typeof handler === 'function' ? handler(u, init) : handler
    }
    throw new Error(`unexpected fetch: ${u}`)
  }
  return calls
}

test('usage 读取控制台余额与赠金并映射为 magpie 额度', async () => {
  const plugin = await AntLingPlugin({})
  const calls = installFetch([
    ['/api/recharge/balance', jsonResponse({
      success: true,
      data: { balance: '100.00', availableBalance: '52.5' },
    })],
    ['/api/recharge/credits', jsonResponse({
      success: true,
      data: {
        credits: [
          { id: 'c1', creditAmount: 20, remainingAmount: 12.5, expireTime: '2099-01-15T00:00:00.000Z', priceKeys: [] },
          { id: 'c2', creditAmount: 10, remainingAmount: 5, expireTime: '2099-02-01T00:00:00.000Z', priceKeys: ['ling-3.2-flash'] },
        ],
      },
    })],
  ])
  const auth = {
    type: 'api',
    key: 'sk-test-not-real',
    metadata: { consoleCookie: 'sid=test-session', accountName: '百灵主号' },
  }
  const out = await plugin.auth.usage(async () => auth)

  assert.equal(out.error, undefined)
  assert.equal(out.balance, undefined)
  assert.equal(out.plan, '百灵开放平台')
  assert.equal(out.user, '百灵主号')
  assert.equal(out.windows.length, 2)
  assert.deepEqual(out.windows[0], {
    name: '赠金（2 笔）',
    used: 100 * 12.5 / 30,
    amount: 12.5,
    limit: 30,
    unit: '¥',
    display: '剩余 ¥17.50 / ¥30.00 · 其中 ¥12.50 于 2099-01-15 08:00 到期作废',
    runsOutAt: '2099-01-15T00:00:00.000Z',
    runsOut: 12.5,
  })
  // availableBalance = 赠金 + 充值：并入统一的余额窗口，外层不再单独显示 balance；
  // 钱包窗口不带 resetsAt（充值不到期），本月券的到期由赠金窗口的 runsOutAt 表达
  assert.deepEqual(out.windows[1], {
    name: '余额（赠金 + 充值）',
    balance: 52.5,
    balanceText: '¥ 52.50（赠金 ¥17.50 2099-01-15 08:00 到期 + 充值 ¥35.00 长期有效）',
    display: '¥ 52.50（赠金 ¥17.50 2099-01-15 08:00 到期 + 充值 ¥35.00 长期有效）',
    unit: '¥',
  })
  assert.equal(out.windows[1].resetsAt, undefined)
  assert.equal('used' in out.windows[1], false)

  assert.equal(calls.length, 2)
  assert.ok(calls.every((c) => c.init.headers.Cookie === 'sid=test-session'))
  assert.ok(calls.every((c) => c.init.headers.Referer === 'https://chat.ant-ling.com/platform/finance/recharge'))
})

test('全部是赠金时：余额窗口直接写明当月底到期作废，不显示“充值 ¥0.00”', () => {
  const out = usageFromConsole(
    { balance: '9.85', availableBalance: '9.85' },
    { credits: [{ id: 'monthly', creditAmount: 10, remainingAmount: 9.85, expireTime: '2027-01-31T15:59:59Z' }] },
  )
  assert.equal(out.windows.length, 2)
  assert.deepEqual(out.windows[0], {
    name: '赠金',
    used: 100 * (10 - 9.85) / 10,
    amount: 0.15,
    limit: 10,
    unit: '¥',
    display: '剩余 ¥9.85 / ¥10.00 · 2027-01-31 23:59 到期作废',
    runsOutAt: '2027-01-31T15:59:59.000Z',
    runsOut: 9.85,
  })
  assert.deepEqual(out.windows[1], {
    name: '余额（赠金）',
    balance: 9.85,
    balanceText: '¥ 9.85（全部 ¥9.85 为赠金，2027-01-31 23:59 到期作废）',
    display: '¥ 9.85（全部 ¥9.85 为赠金，2027-01-31 23:59 到期作废）',
    unit: '¥',
  })
  assert.equal(out.windows[1].resetsAt, undefined)
  assert.equal(out.windows[1].runsOutAt, undefined)
})

test('usage 未绑定控制台会话时给出可操作提示，不再显示暂无额度数据', async () => {
  const plugin = await AntLingPlugin({})
  let called = 0
  globalThis.fetch = async () => { called += 1; throw new Error('should not be called') }

  const out = await plugin.auth.usage(async () => ({ type: 'api', key: 'sk-test', metadata: {} }))
  assert.equal(called, 0)
  assert.deepEqual(out.windows, [])
  assert.match(out.error, /浏览器登录/)
  assert.match(out.error, /赠金/)
})

test('控制台会话过期时提示重新浏览器登录，而不是误报 API Key 失效', async () => {
  const plugin = await AntLingPlugin({})
  installFetch([
    ['/api/recharge/balance', jsonResponse({
      success: false,
      errorCode: 'USER_NOT_LOGIN',
      errorMsg: 'error.user.not.login.name',
    })],
    ['/api/recharge/credits', jsonResponse({
      success: false,
      errorCode: 'USER_NOT_LOGIN',
      errorMsg: 'error.user.not.login.name',
    })],
  ])
  const out = await plugin.auth.usage(async () => ({
    type: 'api',
    key: 'sk-test',
    metadata: { consoleCookie: 'sid=test-session' },
  }))
  assert.deepEqual(out.windows, [])
  assert.match(out.error, /会话已失效/)
  assert.equal(out.signIn, undefined)
})

test('没有赠金时仍显示钱包余额，不显示暂无额度数据', async () => {
  const plugin = await AntLingPlugin({})
  installFetch([
    ['/api/recharge/balance', jsonResponse({ success: true, data: { balance: '0', availableBalance: '0.00' } })],
    ['/api/recharge/credits', jsonResponse({ success: true, data: { credits: [] } })],
  ])
  const out = await plugin.auth.usage(async () => ({
    type: 'api',
    key: 'sk-test',
    metadata: { consoleCookie: 'sid=test-session' },
  }))
  assert.equal(out.error, undefined)
  assert.equal(out.balance, undefined)
  assert.equal(out.windows.length, 1)
  assert.deepEqual(out.windows[0], {
    name: '余额（赠金 + 充值）',
    balance: 0,
    balanceText: '¥ 0.00（无可用余额）',
    display: '¥ 0.00（无可用余额）',
    unit: '¥',
  })
  assert.equal(out.windows[0].resetsAt, undefined)
})

test('已过期或余额为零的赠金不计入总额', () => {
  const out = usageFromConsole(
    { balance: '9.99', availableBalance: '9.99' },
    {
      credits: [
        { creditAmount: 10, remainingAmount: 8, expireTime: '2000-01-01T00:00:00Z' },
        { creditAmount: 10, remainingAmount: 0, expireTime: '2099-01-01T00:00:00Z' },
        { creditAmount: 3, remainingAmount: 2.25, expireTime: null },
      ],
    },
    { accountName: 'test' },
  )
  assert.equal(out.balance, undefined)
  assert.equal(out.windows.length, 2)
  assert.equal(out.windows[0].name, '赠金')
  assert.equal(out.windows[0].used, 25)
  assert.equal(out.windows[0].amount, 0.75)
  assert.equal(out.windows[0].limit, 3)
  assert.equal(out.windows[0].display, '剩余 ¥2.25 / ¥3.00')
  assert.equal(out.windows[0].runsOutAt, undefined)
  assert.deepEqual(out.windows[1], {
    name: '余额（赠金 + 充值）',
    balance: 9.99,
    balanceText: '¥ 9.99（赠金 ¥2.25 + 充值 ¥7.74 长期有效）',
    display: '¥ 9.99（赠金 ¥2.25 + 充值 ¥7.74 长期有效）',
    unit: '¥',
  })
  assert.equal(out.windows[1].resetsAt, undefined)
})

test('兼容解包后的响应与数字字符串', () => {
  const out = usageFromConsole(
    { balance: 5, availableBalance: '7.25' },
    [{ creditAmount: '5', remainingAmount: '3.5', expireTime: null }],
  )
  assert.equal(out.balance, undefined)
  assert.equal(out.windows.length, 2)
  assert.equal(out.windows[0].used, 30)
  assert.equal(out.windows[0].amount, 1.5)
  assert.equal(out.windows[0].limit, 5)
  assert.equal(out.windows[0].display, '剩余 ¥3.50 / ¥5.00')
  assert.deepEqual(out.windows[1], {
    name: '余额（赠金 + 充值）',
    balance: 7.25,
    balanceText: '¥ 7.25（赠金 ¥3.50 + 充值 ¥3.75 长期有效）',
    display: '¥ 7.25（赠金 ¥3.50 + 充值 ¥3.75 长期有效）',
    unit: '¥',
  })
  assert.equal(out.windows[1].resetsAt, undefined)
})

test('unwrapConsole 解包 data 并把控制台业务错误抛出', () => {
  assert.deepEqual(unwrapConsole({ success: true, data: { credits: [] } }), { credits: [] })
  assert.deepEqual(unwrapConsole({ credits: [] }), { credits: [] })
  assert.throws(
    () => unwrapConsole({ success: false, errorCode: 'USER_NOT_LOGIN', errorMsg: 'not login' }),
    (err) => err.code === 'USER_NOT_LOGIN' && /not login/.test(err.message),
  )
})

test('isSessionMissing 覆盖控制台错误码与 HTTP 401/403', () => {
  const notLogin = Object.assign(new Error('error.user.not.login.name'), { code: 'USER_NOT_LOGIN' })
  assert.equal(isSessionMissing(notLogin), true)
  assert.equal(isSessionMissing(new Error('HTTP 403: forbidden')), true)
  assert.equal(isSessionMissing(new Error('HTTP 500')), false)
  assert.equal(isSessionMissing(new Error('network down')), false)
})

test('接口异常时保留明确的错误说明', async () => {
  const plugin = await AntLingPlugin({})
  installFetch([
    ['/api/recharge/balance', jsonResponse({ message: 'boom' }, 500)],
    ['/api/recharge/credits', jsonResponse({ message: 'boom' }, 500)],
  ])
  const out = await plugin.auth.usage(async () => ({
    type: 'api',
    key: 'sk-test',
    metadata: { consoleCookie: 'sid=test-session' },
  }))
  assert.deepEqual(out.windows, [])
  assert.match(out.error, /百灵额度读取失败：HTTP 500/)
})

test('loader 与两种登录方式保持可用', async () => {
  const plugin = await AntLingPlugin({})
  assert.deepEqual(
    plugin.auth.methods.map((m) => [m.type, m.label]),
    [
      ['api', 'API Key（百灵开放平台）'],
      ['oauth', '浏览器登录（补全赠金 / 余额）'],
    ],
  )
  const loaded = await plugin.auth.loader(async () => ({ type: 'api', key: 'sk-test' }))
  assert.equal(loaded.baseURL, 'https://api.ant-ling.com/v1')
  assert.equal(loaded.apiKey, 'sk-test')
})
