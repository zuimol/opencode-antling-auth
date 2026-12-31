# opencode-antling-auth

[中文](README.md) | [English](README.en.md)

**magpie / OpenCode 供应商插件：蚂蚁百灵（Ant Ling）开放平台 API。**

本插件登录百灵开放平台 API（`https://api.ant-ling.com/v1`）：用自己的百灵 API Key 接入 OpenAI 兼容端点，magpie / OpenCode 直接可用；在 magpie 中还可以通过浏览器登录读取控制台余额与赠金。

```bash
# magpie 安装插件
magpie plugin add opencode-antling-auth

# OpenCode 安装
opencode auth login   # 选择 antling，粘贴 API Key
```

## 平台信息

| 项目 | 值 |
|---|---|
| 控制台 | https://chat.ant-ling.com/platform/api |
| API 端点 | `https://api.ant-ling.com/v1` |
| 协议 | OpenAI 兼容（`/v1/chat/completions`、`/v1/models`） |
| 鉴权 | `Authorization: Bearer <API Key>` |

## 获取 API Key

1. 打开 https://chat.ant-ling.com/platform/api
2. 进入「密钥管理」创建 / 复制 API Key
3. `magpie plugin login antling`（或 OpenCode 的 `auth login`）时粘贴

authorize 阶段会用 `/v1/models`（只读、不消耗余额）真实校验 key。

## 登录方式

### API Key（百灵开放平台）

在 magpie / OpenCode 中录入自己的百灵 API Key。第一栏是凭证标识（给账号起的名字），第二栏粘贴 API Key。

### 浏览器登录（补全赠金 / 余额）

magpie 中另提供「浏览器登录（补全赠金 / 余额）」，用于获取控制台账务接口所需的登录态：

1. 打开 magpie → 供应商 → 百灵（或运行 `magpie plugin login antling`）。
2. 选择 **「浏览器登录（补全赠金 / 余额）」**，填入与当前账号**相同的 API Key**。
3. 在弹出的专用浏览器窗口登录百灵控制台；成功后插件会自动保存会话并刷新额度。

- 插件启动一个独立的 Chrome/Edge 窗口（使用临时配置目录，不读取也不影响日常浏览器配置），通过 CDP 等待登录成功，然后读取 `chat.ant-ling.com` 的 Cookie 并存入账号 `metadata.consoleCookie`，无需手动复制 Cookie。
- 需要本机安装 Chrome 或 Edge；可通过环境变量 `MAGPIE_ANTLING_BROWSER` 指定浏览器可执行文件路径。
- 若同时弹出了普通浏览器标签页，请忽略它，使用专用窗口。

## 额度显示（`auth.usage`）

额度数据来自百灵控制台的只读账务接口：

- `GET https://chat.ant-ling.com/api/recharge/balance`
- `GET https://chat.ant-ling.com/api/recharge/credits`

这两个接口使用控制台 Cookie 登录态；模型 API Key（`sk-…`）本身查不到账务数据。插件在 magpie 中显示：

- **赠金**：汇总所有未过期且仍有余额的赠金，按 `creditAmount` 合计与 `remainingAmount` 合计上报真实的 `used` / `amount` / `limit` / `unit: "¥"` 进度窗口；`display` 为 `剩余 ¥x / ¥y · 2027-01-31 23:59 到期作废`（多笔时写「其中 ¥z 于 … 到期作废」）；同时带上最早到期赠金的 `runsOutAt` / `runsOut`，用于到期提醒。
- **余额**：使用控制台 `availableBalance` 作为钱包余额，按实际构成动态命名并写明到期语义：全部是赠金时叫「余额（赠金）」，`balanceText` / `display` 为 `¥ 9.85（全部 ¥9.85 为赠金，2027-01-31 23:59 到期作废）`；赠金与充值都有时叫「余额（赠金 + 充值）」，分别写「赠金 ¥x … 到期 + 充值 ¥y 长期有效」；只有充值时叫「余额（充值）」，写「全部为充值余额，长期有效」。钱包窗口是纯余额窗口，不写 `resetsAt`（赠金是到期作废、充值不过期，都不是周期重置）；到期由「赠金」窗口的 `runsOutAt` / `runsOut` 与本窗口文案表达。外层不再单独显示顶层 `balance` 文本，统一由该窗口呈现。
- **百灵开放平台**：返回的 `plan` 名称。
- 没有赠金但有钱包余额时，仍显示余额窗口；接口异常或会话过期时会给出明确错误提示，而不是显示「暂无额度数据」。

> 计费口径（官方《计量计费服务升级说明》FAQ #9、#11）：`availableBalance` 为赠金抵扣券与充值余额之和；月度 ¥10 Token 抵扣券每月 1 日发放、仅当月有效，月末到期不结转；充值余额没有到期时间。赠金券到期以控制台 `credits[].expireTime` 为准，由赠金窗口的 `runsOutAt` 表示；充值余额不设到期时间。

### 登录信息存在哪里

- magpie 把插件的登录信息保存在它的配置目录下的 `plugin-auth.json`（`~/.config/magpie/plugin-auth.json` 或 `$XDG_CONFIG_HOME/magpie/plugin-auth.json`，权限 600），格式与 OpenCode 的 `auth.json` 相同。本插件不另写配置文件。
- **API Key 登录**：百灵 API Key 保存在 `plugin-auth.json` 的账号记录中；`metadata` 记录凭证标识、模型数量与接入地址。
- **浏览器登录**：保存同一把 API Key，并把控制台会话 Cookie 写入该账号的 `metadata.consoleCookie`。
- `consoleCookie` 只保存在本机 magpie 的账号 metadata 中，与已有的 API Key 同级保管；插件只把它发送给 `chat.ant-ling.com` 的上述两个只读接口，用于显示额度，不发送到其他地址。
- OpenCode 中的 API Key 由 OpenCode 保存在自己的 `auth.json`；浏览器登录补全赠金 / 余额的功能在 magpie 中使用。
- 控制台会话会过期；过期后卡片会提示「百灵控制台会话已失效」，重新走一次「浏览器登录（补全赠金 / 余额）」即可。

## 从 v0.1.0 升级 / 迁移

- 原有 API Key 登录、模型调用与 loader 保持兼容，老用户无需重新登录即可继续使用模型。
- 老账号若要显示赠金与余额，需要用 **「浏览器登录（补全赠金 / 余额）」** 登录一次，并填入与当前账号相同的 API Key，为账号补上 `metadata.consoleCookie`。
- 不要用「API Key（百灵开放平台）」方式重新提交同一把 Key：普通 API Key 登录不带控制台会话 metadata，会覆盖已有的 `consoleCookie`。若已发生，重新走一次「浏览器登录（补全赠金 / 余额）」即可补回。
- 未绑定控制台会话时，额度区域显示「未绑定百灵控制台会话」的操作提示，不影响模型调用；API Key 本身查不到赠金。

## 模型清单

config 里给的是 Ling 系列初始目录（占位，实际可用模型以上游 `/v1/models` 为准）：

| 模型 ID | 名称 | 图片输入 | 推理 |
|---|---|---|---|
| `ling-3.2-flash` | Ling 3.2 Flash | 否 | 是 |
| `ling-3.1-flash` | Ling 3.1 Flash | 否 | 是 |
| `ling-3.0-flash-vl` | Ling 3.0 Flash VL | 是 | 否 |
| `ling-3.0-flash` | Ling 3.0 Flash | 否 | 是 |
| `ling-3.0-tiny` | Ling 3.0 Tiny | 否 | 否 |

装好并登录后运行：

```bash
magpie provider models antling
```

magpie 会从上游 `GET https://api.ant-ling.com/v1/models` 拉取真实模型目录并缓存；账号实际可用的模型以该接口返回为准。

## 自定义接入地址

默认 `https://api.ant-ling.com/v1`。如需覆盖：

- magpie 里改 provider 的 `baseUrl` 选项，或
- 环境变量 `ANT_LING_BASE_URL`

## 测试

```bash
node --check index.mjs
npm test
```

`tests/antling.test.mjs` 包含 11 项测试，覆盖额度映射（赠金进度窗口与余额窗口）、全部为赠金时的到期文案、未绑定 / 会话过期提示、无赠金时的钱包余额、过期赠金过滤、响应解包、会话失效判定、接口异常提示，以及 loader 与两种登录方式保持可用。

## License

MIT
