# CC Desk 手机控制（路线 A）

让 MobiCodex 在手机上给 CC Desk Tunnel 的会话发消息、审批、回答提问、停止。只适用于 CC Desk Tunnel 客户端 **0.3.2**（协议 17）：这个版本的服务端只接受会话所在电脑上、带执行通道的那条连接发来的写操作，也就是 CC Desk 窗口自己的连接。服务端 0.3.3 起官方支持从另一台设备操作会话，能升级的话不需要这个补丁。

## 它做什么

- **不改原版**：复制一份客户端到 `~/Applications/CC Desk Tunnel（手机控制）.app`，只改副本 `app.asar` 里的转发层 `electron/proxy-bridge.mjs`（加 5 处挂钩），再放进 `electron/mobicodex-control.mjs` 和 `electron/mobicodex-opening.mjs`。
- **本机接口**：副本的主进程开一个 Unix socket（目录 `~/.mobicodex/ccdesk/`，权限 0700；socket 0600），不开网络端口。
- **只放行五种指令**：`message.send`、`approval.reply`、`run.cancel`、`run.continue`、`run.task.stop`。删会话、改设置、登录、终端等一律拒绝。
- **借窗口的连接发出**：指令进的是窗口现有的连接，服务端看到的就是这台电脑在操作，命令照样在这台电脑上执行，手机发的消息在窗口里和自己打字一样。
- **不打扰窗口**：服务端对这些指令的回复截回给 socket，不给窗口；只有手机在操作、窗口没打开的会话，其实时事件不转给窗口（窗口会把任何会话的用量读数当成当前会话的）。窗口打开了那个会话，就照常实时显示。
- **读消息不走这里**：服务端每条连接同时只能跟一个会话，借窗口的连接读会把窗口正在看的会话顶掉。MobiCodex 网关用自己的连接读（不建执行通道）。服务端按设备隔离会话时，网关以窗口报的同一个设备身份读：挂钩记下窗口登录时的设备名和设备 ID（不记凭据），经本机接口告诉网关。

## 安装

```sh
node integrations/cc-desk/patch.mjs install
```

脚本先核对原版：版本必须是 0.3.2，转发层文件的 SHA-256 必须与原版一致，否则拒绝。生成副本后逐个文件读回核对，并在独立 Node 进程里加载一次改过的转发层。

然后退出 CC Desk，打开副本。副本与原版共用同一套设置和登录（不用重新登录），两者不能同时开（CC Desk 每个配置目录只允许一个实例）。

- 副本复制时去掉了下载隔离标记：原版当初下载后你已批准过；副本的签名封印不再覆盖改过的 `app.asar`（`codesign --verify` 会报 sealed resource invalid），带着隔离标记会被系统拦下。可执行文件本身没变。
- 第一次打开副本，系统可能弹钥匙串授权（CC Desk 读取保存的登录凭据），点「始终允许」；拒绝的话在副本里重新输入一次凭据即可。
- `node integrations/cc-desk/patch.mjs status` 查看原版、副本和本机接口的状态。

## 还原

退出副本，打开原版即可，原版从未改动，服务端也没有任何改动。不再需要时 `node integrations/cc-desk/patch.mjs remove` 把副本移到废纸篓。网关找不到本机接口会自动回到只读。

## 接入手机（网关）

1. 在这台电脑的终端里运行（凭据只在这里输入一次，存进钥匙串，不写进任何文件、命令行参数或环境变量）：

   ```sh
   node dist-plugin/mobile-codex/scripts/mobile-codex.mjs ccdesk login
   ```

   服务地址、证书指纹和这台电脑的设备 ID 默认取 CC Desk 自己的设置（不读它保存的凭据）；不一样时加 `--url wss://…/ws`、`--fingerprint <SHA-256>`。登录前先连一次服务端核对凭据和证书。
2. 重启网关（`stop` 再 `start`）。手机的 Agent 列表里出现“CC Desk”。
3. `ccdesk status` 查看是否配置、钥匙串里有没有凭据、找没找到本机接口；`ccdesk logout` 删除凭据和配置。

网关读消息用自己的连接（每个打开的会话一条，最多 8 条），写操作只经本机接口。

- 服务端开着 `PROXY_SESSION_VISIBILITY=device` 时，每台电脑只看得到自己的会话，网关得说自己是这台电脑。服务端还会按连接报的名字给这台电脑的所有会话改名，所以网关用的设备名和 ID 必须和窗口报的一字不差（取自本机接口，不自己猜：CC Desk 用启动时的主机名，主机名会变）。
- 窗口断开，网关的读连接也跟着断开，不在服务端上替这台电脑占着席位；关连接时不发 `leave`（从这台电脑最后一条连接发出，会立刻结束它正在跑的任务）。
- 所以开的是原版 CC Desk 时，手机上看不到 CC Desk 的会话，会提示打开副本。服务端共享可见时，其他电脑的会话只能看、不能发，卡片上写明原因。

## 本机接口协议

每个 CC Desk 配置目录（每个连接）一个 socket：`~/.mobicodex/ccdesk/<配置目录的哈希>.sock`，旁边的同名 `.json` 写着 `profile`、`service`（服务地址）、`pid`、`controlVersion`。每行一个 JSON：

```json
{"id":"1","op":"status"}
{"id":"2","op":"command","command":{"type":"message.send","requestId":"<uuid>","sessionId":"<uuid>","text":"……"}}
```

- 应答：`{"id":"2","ok":true,"response":{"ok":true,"sessionId":"…"}}`；`response` 是服务端的回复，`response.ok` 为假时带 `code`、`message`（比如 `other_device`）。
- 本地拒绝：`{"id":"2","ok":false,"error":{"code":"not_ready","message":"…"}}`，`code` 为 `not_ready`、`not_connected`、`not_allowed`、`bad_request`、`duplicate`、`timeout`、`connection_closed` 之一。
- 连上时和状态变化时推送 `{"event":"state","state":{"connected":true,"writable":true,"adapter":"claude-code","connectionId":"…","serviceVersion":"0.3.2","protocolVersion":17,"device":{"id":"…","name":"…"},"controlVersion":1}}`。`writable` 在执行通道就绪后才为真；`device` 是窗口登录时报的设备 ID 和设备名（窗口带了平台时也带 `platform`），窗口还没登录时为 `null`。
- `requestId` 就是这条消息的 ID：超时或连接中断后用同一个 `requestId` 重发，服务端不会重复执行。

## 开场行（可选）

CC Desk 的每个会话都在服务端一个空目录里开始，这台电脑上项目自己的规则和进展，不说就没人读。在 `~/.mobicodex/ccdesk/` 放一个 `openings.json`，副本就会在会话的第一条消息末尾（空一行）加上你写好的一行，窗口、手机和定时任务发起的都算。没有这个文件，什么都不加；删掉文件立即停用，不用重启。

```json
{ "openings": [
  { "id": "其他", "paths": ["/"], "line": "先读 ~/notes/rules.md。", "now": ["/Users/me/notes/rules.md"] },
  { "id": "网站", "paths": ["/Users/me/site"], "line": "先读 ~/notes/rules.md 和 ~/notes/site.md。", "again": "网站的说明有更新，重读一遍。",
    "now": ["/Users/me/notes/rules.md"], "later": ["/Users/me/notes/site.md"] },
  { "id": "不加", "paths": ["/Users/me/site/jobs"], "line": null }
] }
```

- 按会话的项目目录找，路径最长的一条生效；`/` 管其余所有目录，`"line": null` 表示不加。
- 同一个会话只说一次。以下情况再说一次（用 `again`，没有就用 `line`）：`now` 里的文件内容变了；`later` 里的文件变了，而且离上次说过去了 6 小时；上下文压缩过（会话在后台时压缩的也算：服务端给会话记录打了标记，那一轮结束后看得到）。三种原因用同一句 `again`，所以别写成“说明有更新”这种只对一种情况成立的话。
- `/compact`、`/review 文件` 这类斜杠命令不加（`/Users/…/图.png 看看` 这种以路径开头的话不算命令，照加）；加上后超过服务端的 16000 字上限也不加，留给下一条。
- 服务端拒绝“编号相同、内容不同”的重发，所以每条消息加过什么记在 `<配置目录的哈希>.openings.json`（0600），重发时原样加回去。里面没有你写的消息，只有会话 ID、时间和加过的那一行；`read` 是看到会话真的打开了 `now` 第一个文件的时间，`tools` 是看到它干了别的、还没读的时间；只有窗口或手机正跟着的会话看得到，两个都没有就是不知道。
- 加的这一行会显示在你自己的消息里。

## 定时任务不再丢

服务端同时进行的运行有上限（按内存估算，小机器只有 3 个，所有用户合用），满了就拒绝新任务（`capacity`）；读取任何一个会话的状态时（约十秒）也会拒绝新消息（`native_busy`）。原版客户端遇到拒绝只提示一次“定时任务未发出”，不再重试，留下一个空会话。副本里：

- 任务的消息被“过一会儿就好”的原因拒绝，换新的 `requestId` 重发，间隔从 1 秒逐渐拉长到 15 秒，最多 2 小时。退出 CC Desk 就不再发了，记为 `failed`（原因 `quit`）。
- 窗口自己只等 10 秒，等不到就会误报“未发出”，所以第一次被拒时、或者 8 秒还没有回音时，就先回它“已发送”，真正的结果记在 `<配置目录的哈希>.tasks.json`（0600，最近 30 条）：`waiting` 还在发，`sent` 发出去了，`stopped` 等的时候任务被停用、删掉或改了内容，`failed` 两小时都没发出去、被拒绝或客户端退出了。
- 断线时还没发出去的，重连后接着发。正在路上的，用**原来的** `requestId` 再发一次：服务端把同一个会话里编号相同的消息当成同一条，不管隔了几次连接，所以已经到了的不会做两遍。
- 每次重发前看一眼客户端的任务清单：发出之后才停用或删掉的，不再发；本来就停用、你手动点「立即运行」的，照发。改名不算删掉；改了内容的周期任务，等着的那次按原来的内容发。
- 同一个任务（名字、内容、项目都相同）还没发出去时再点「立即运行」，只会让那条马上再试，不会发两份（新开会话的任务会多留一个空会话）；改了内容再点，只发新的。
- 只认客户端自己写的开头（`[定时任务「名字」· 计划时间 年-月-日 时:分]`），你自己打字发的消息、手机发的消息不受影响。
- 给任务新建的会话，先发任务的消息，再放行窗口读它的状态（最多等 5 秒）。
- 拒绝的原因和重试次数记在客户端日志里（`scheduled task refused (…)`）。
- 到点时电脑睡着、CC Desk 没开或没连上超过 10 分钟，客户端自己会跳过那一次，这里管不到。

## 边界

- 副本要开着手机才能操作；服务端按设备隔离会话时，连看也要副本开着。
- 本机以同一账号运行的程序都能用这个接口，与它们本来就能读这个账号的文件、凭据是同一信任级别；不对网络开放。
- CC Desk 客户端升级后要重新生成副本；脚本只认 0.3.2 的原版文件。

## 测试

- `pnpm test:ccdesk`：asar 读写、挂钩、指令过滤与回复路由、本机接口、开场行、定时任务重发（CI 运行）。
- `apps/relay/tests/ccDesk.test.mjs`（也在 `pnpm test:ccdesk` 里）：网关的 CC Desk 接入，对着进程内的假服务端和假本机接口。
- 本地端到端（需要 CC Desk 服务端程序，不在本仓库）：`test/e2e-fixture.mjs` 让改过的转发层连离线模拟模式的服务端；`test/e2e-electron.mjs` 用副本本身、独立配置目录登录模拟服务端，经本机接口发消息并截图；`test/e2e-gateway.mjs` 让网关的 CC Desk 接入对着模拟服务端和改过的转发层，从手机这一侧发消息、审批、回答提问、停止（先构建 relay）。
