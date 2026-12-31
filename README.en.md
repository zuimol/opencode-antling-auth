# opencode-antling-auth

[中文](README.md) | [English](README.en.md)

**magpie / OpenCode provider plugin: Ant Ling open platform API.**

This plugin signs in to the Ant Ling open platform API (`https://api.ant-ling.com/v1`): use your own Ant Ling API Key with the OpenAI-compatible endpoint in magpie / OpenCode. In magpie, a browser sign-in can also read your console balance and gift credits.

```bash
# Install in magpie
magpie plugin add opencode-antling-auth

# Install in OpenCode
opencode auth login   # choose antling and paste your API Key
```

## Platform

| Item | Value |
|---|---|
| Console | https://chat.ant-ling.com/platform/api |
| API endpoint | `https://api.ant-ling.com/v1` |
| Protocol | OpenAI-compatible (`/v1/chat/completions`, `/v1/models`) |
| Auth | `Authorization: Bearer <API Key>` |

## Get an API Key

1. Open https://chat.ant-ling.com/platform/api
2. Go to "密钥管理" (API key management) and create / copy an API Key
3. Paste it when running `magpie plugin login antling` (or OpenCode's `auth login`)

The authorize step validates the key against `/v1/models` (read-only; it does not consume balance).

## Sign-in methods

### API Key (Ant Ling open platform)

Enter your own Ant Ling API Key in magpie / OpenCode. The first field is the credential label (a name for the account); the second field is where you paste the API Key.

### Browser sign-in (fill in gift credits / balance)

magpie also provides "浏览器登录（补全赠金 / 余额）" (browser sign-in to fill in gift credits / balance), which obtains the console session required by the billing endpoints:

1. Open magpie → Providers → Ant Ling (or run `magpie plugin login antling`).
2. Choose **"浏览器登录（补全赠金 / 余额）"** and enter **the same API Key** as the current account.
3. Sign in to the Ant Ling console in the dedicated browser window that opens; on success the plugin saves the session and refreshes usage automatically.

- The plugin launches a dedicated Chrome/Edge window (with a temporary profile directory; it does not read or affect your everyday browser profile), waits for sign-in via CDP, then reads the `chat.ant-ling.com` cookies and stores them in the account's `metadata.consoleCookie`. No manual cookie copying is needed.
- Requires Chrome or Edge installed locally; set the `MAGPIE_ANTLING_BROWSER` environment variable to a browser executable path to override.
- If a regular browser tab also opens, ignore it and use the dedicated window.

## Usage display (`auth.usage`)

Usage data comes from the Ant Ling console's read-only billing endpoints:

- `GET https://chat.ant-ling.com/api/recharge/balance`
- `GET https://chat.ant-ling.com/api/recharge/credits`

These endpoints require the console Cookie session; the model API Key (`sk-…`) alone cannot query billing data. The plugin shows the following in magpie:

- **Gift credits**: aggregates all unexpired credits with a positive remaining amount. It reports a real progress window with `used` / `amount` / `limit` / `unit: "¥"`, computed from the sum of `creditAmount` and the sum of `remainingAmount`; `display` is `剩余 ¥x / ¥y · 2027-01-31 23:59 到期作废` (remaining / total, followed by expiry; with several credits it says which part expires when). It also sets `runsOutAt` / `runsOut` from the earliest-expiring credit for expiry reminders.
- **Balance**: uses the console `availableBalance` as the wallet balance, names the window by what it actually contains, and states expiry semantics explicitly: when everything is gift credit the window is `余额（赠金）` and `balanceText` / `display` reads `¥ 9.85（全部 ¥9.85 为赠金，2027-01-31 23:59 到期作废）`; when both gift credit and top-up exist it is `余额（赠金 + 充值）` and spells out `赠金 ¥x … 到期 + 充值 ¥y 长期有效`; when only top-up exists it is `余额（充值）`, `全部为充值余额，长期有效`. This is a pure balance window and does not set `resetsAt` (gift credit expires rather than resets, and top-up money does not expire); expiry is expressed by the gift-credits window's `runsOutAt` / `runsOut` and by this window's text. The outer top-level `balance` text is no longer reported separately; this window is the single place for it.
- **Ant Ling open platform**: returned as the `plan` name.
- If there are no gift credits but there is a wallet balance, the balance window is still shown. On API errors or an expired session, the plugin returns a clear error instead of showing "暂无额度数据" (no usage data).

> Billing rules (official "计量计费服务升级说明" / billing service upgrade notice, FAQ #9 and #11): `availableBalance` is the sum of gift-credit vouchers and top-up balance. The monthly ¥10 Token voucher is issued on the 1st of each month, is valid only for that month, and does not roll over at month end; top-up balance does not expire. Gift-voucher expiry follows `credits[].expireTime` from the console and is reported via the gift-credits window's `runsOutAt`; top-up balance has no expiry time.

### Where sign-in information is stored

- magpie stores plugin sign-in information in `plugin-auth.json` under its config directory (`~/.config/magpie/plugin-auth.json` or `$XDG_CONFIG_HOME/magpie/plugin-auth.json`, mode 600), in the same format as OpenCode's `auth.json`. This plugin does not write any other config file.
- **API Key sign-in**: the Ant Ling API Key is stored in the account record in `plugin-auth.json`; `metadata` records the credential label, model count, and endpoint base URL.
- **Browser sign-in**: stores the same API Key and writes the console session cookie to the account's `metadata.consoleCookie`.
- `consoleCookie` is kept only in the local magpie account metadata, alongside the existing API Key. The plugin sends it only to the two read-only endpoints on `chat.ant-ling.com` described above, for usage display, and to no other address.
- In OpenCode, the API Key is stored by OpenCode in its own `auth.json`; the browser sign-in flow that fills in gift credits / balance is used in magpie.
- The console session can expire. When it does, the card shows "百灵控制台会话已失效" (Ant Ling console session expired); run the "浏览器登录（补全赠金 / 余额）" flow again.

## Upgrading / migrating from v0.1.0

- The existing API Key sign-in, model calls, and loader remain compatible. Existing users can keep using models without signing in again.
- Existing accounts that want gift credits and balance displayed must sign in once with **"浏览器登录（补全赠金 / 余额）"**, entering the same API Key as the current account, to add `metadata.consoleCookie` to the account.
- Do not re-submit the same key through "API Key（百灵开放平台）": plain API Key sign-in does not include the console session metadata and overwrites the existing `consoleCookie`. If that happens, run the browser sign-in flow again to restore it.
- Without a bound console session, the usage area shows the "未绑定百灵控制台会话" (no Ant Ling console session bound) hint; model calls are unaffected. The API Key itself cannot read gift credits.

## Models

The config provides an initial Ling series catalog (a placeholder; the models actually available are subject to upstream `/v1/models`):

| Model ID | Name | Image input | Reasoning |
|---|---|---|---|
| `ling-3.2-flash` | Ling 3.2 Flash | No | Yes |
| `ling-3.1-flash` | Ling 3.1 Flash | No | Yes |
| `ling-3.0-flash-vl` | Ling 3.0 Flash VL | Yes | No |
| `ling-3.0-flash` | Ling 3.0 Flash | No | Yes |
| `ling-3.0-tiny` | Ling 3.0 Tiny | No | No |

After installing and signing in, run:

```bash
magpie provider models antling
```

magpie fetches and caches the real model catalog from upstream `GET https://api.ant-ling.com/v1/models`; the models actually available to the account are those returned by that endpoint.

## Custom endpoint

Default is `https://api.ant-ling.com/v1`. To override:

- change the provider's `baseUrl` option in magpie, or
- set the `ANT_LING_BASE_URL` environment variable

## Tests

```bash
node --check index.mjs
npm test
```

`tests/antling.test.mjs` contains 11 tests covering usage mapping (gift-credit progress window and balance window), all-gift expiry wording, missing-session / expired-session hints, wallet balance when there are no credits, expired-credit filtering, response unwrapping, session-expiry detection, API error hints, and ensuring the loader and both sign-in methods remain available.

## License

MIT
