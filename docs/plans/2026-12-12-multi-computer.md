# 多台电脑：在手机上选择要控制的电脑（#71）

日期：2026-12-12

一部手机管理多台电脑上的网关。每台电脑跑自己的网关，用不同的 Relay ID 接到同一个 Broker，手机上用“连接档案”区分。Broker 已经支持多个 Relay ID，这次只改网关的 `/api/connection` 和 App。

## 1. 共同接口（两条线都按这里写，一个字都不要改）

### 1.1 网关 `GET /api/connection`

返回：

```json
{ "ok": true, "authenticated": true, "computer": { "id": "<string>", "name": "<string>" } }
```

- `computer.name` 按以下顺序取第一个非空值：
  1. gateway 配置顶层可选字段 `displayName`，trim 后的字符串；
  2. macOS `scutil --get ComputerName`，网关启动后第一次请求时读一次并缓存，失败就跳过；
  3. `os.hostname()`，去掉结尾的 `.local`。
- `computer.id`：配置了隧道时用 `tunnel.relayId`，否则用网关已有的实例 ID。
- 不返回任何令牌、密钥或路径。旧 App 只读 `ok` 和 `authenticated`，新字段对它们没有影响。

### 1.2 App 的 `ConnectionProfile`（`apps/mobile/src/app/types.ts`）

新增三个可选字段：

- `computerName?: string`：最近一次 `/api/connection` 返回的 `computer.name`；
- `computerId?: string`：最近一次返回的 `computer.id`；
- `customName?: string`：用户自己改的名字。

显示名统一用 `profileDisplayName(profile)` 计算，放在 `apps/mobile/src/features/connection/profiles.ts`：`customName ?? computerName ?? name`。

### 1.3 原生 Attention 插件 `configure`

保留现有参数，新增两个可选参数：

```ts
targets?: Array<{ profileId: string; name: string; endpoint: string; token: string }>;
activeProfileId?: string;
```

- **有 `targets` 时**：
  - 服务给每个 target 各开一条 `/api/attention/events` 连接，最多 4 个。
  - 通知标题前面加 `「<name>」`。
  - 通知被点开时，intent extra `mobicodex.profileId` 带上该 target 的 `profileId`。插件发给网页的 `attentionOpen` 事件 data 增加同名字段 `profileId`。
  - 通知上的审批按钮，发给产生这条通知的 target 的 endpoint 和 token。
  - `viewingKey`（正在看的会话不弹提醒）只对 `profileId == activeProfileId` 的 target 生效。
  - 离线提醒按 target 分别计算。
- **没有 `targets` 时**：行为和现在完全一样，只用单个 `endpoint` 和 `token`。
- `targets` 只放在内存里，和现在的 token 一样，进程被杀就忘掉。

## 2. 线 1：网关和网页端（`apps/relay`、`apps/mobile/src`）

1. **网关**：按 1.1 实现，并加测试，覆盖三种情况：`displayName` 优先、`scutil` 失败时回落到 hostname、没有隧道时用实例 ID。
2. **档案 hook**：抽出 `features/connection/useConnectionProfiles.ts`，负责加载、切换、新增、删除、改名、保存，内部沿用现有的 `saveConnectionProfiles`、`saveConnectionSettings` 和 `onApply`。`GlobalSettings` 改用这个 hook，行为不变。
3. **记录电脑名**：连接检查拉 `/api/connection` 成功后，把 `computer.name` 和 `computer.id` 写回当前档案，只在值有变化时保存。
4. **显示名和改名**：所有显示档案名的地方都用 `profileDisplayName`。“高级 › 手动连接”的下拉框旁边加一个“改名”按钮；名字改成空，就清掉 `customName`。
5. **电脑切换器**：
   - 在“选择 Agent”页顶部加一行 `电脑：<显示名> ▾`。只有一个档案时也显示，方便添加。
   - 点开后弹出底部面板，列出所有档案：显示名，加上在线、离线或检测中。在线状态用各自的 token 请求 `/api/connection` 判断，3 秒超时，不阻塞列表显示。面板最后是“添加电脑”。
   - 选中某台就切换过去（效果等同于设置里的切换），然后停在“选择 Agent”页。
   - Agent 会话页的顶栏不加任何东西：各 Agent 的顶栏要保持统一。
6. **配对**：
   - `PairingPanel` 配对成功后，如果得到的 endpoint（normalize 之后）和当前档案不同，就新建一个档案并切过去，不覆盖当前档案；相同就更新当前档案，和现在一样。
   - 切换器里的“添加电脑”打开设置并定位到配对面板，这时一律走“新建档案”分支。
7. **提醒**：
   - 调用 `Attention.configure` 时传 `targets`（所有有 token 的档案，最多 4 个）和 `activeProfileId`。
   - 收到 `attentionOpen` 时，如果带的 `profileId` 不是当前档案，先切过去再打开会话。
8. **测试**：
   - 网页单测覆盖：`profileDisplayName`、配对时“新建档案 / 更新当前档案”两个分支、档案 hook 的切换。
   - 跑 `corepack pnpm typecheck`、`corepack pnpm build`、`corepack pnpm test:mobile`，以及新增或改到的 relay 测试。

## 3. 线 2：安卓原生（`apps/mobile/android`）

1. `AttentionPlugin.configure` 解析 `targets` 和 `activeProfileId`，`AttentionConfig` 在内存里保存 target 列表。
2. `AttentionService` 把现在的单连接逻辑抽成每个 target 一个 worker：
   - 每个 worker 各自重连、各自计算离线。
   - 通知标题加 `「name」` 前缀。
   - `PendingIntent` 带上 `profileId`，requestCode 按 target 区分，避免不同 target 的通知互相覆盖。
3. `AttentionActionReceiver` 处理审批动作时，用对应 target 的 endpoint 和 token。
4. `MainActivity` 和插件把 `profileId` 放进 `attentionOpen` 事件。
5. 没有 `targets` 时行为不变，现有的单连接路径要保留。
6. 构建：`bash scripts/build-debug-apk-mac.sh`，或者仓库里现有的 gradle debug 构建命令。

## 4. 验收

- 两台电脑各自配对之后：
  - “选择 Agent”页能看到两台电脑，名字是电脑名，可以来回切换。
  - 停在 A 电脑的页面时，B 电脑的任务完成或待审批，会弹出带「B」前缀的通知；点开后自动切到 B 并打开对应会话。
- 只有一台电脑时，界面和提醒都和现在一样。
