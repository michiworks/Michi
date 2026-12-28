# 跨机器设置同步

更新：2026-11-26 · 阶段：实现中

实现位置：分支 `feat/settings-sync`。前置提交 `bcfbd5ab2`（PUT /prefs 区分亲手修改、自动重发和缓存补写，已在 `dev`）。

## 目标与当前结论

在 Mac 上改的设置，远程机器 也用上；在手机上给 远程机器 改的设置，Mac 下次连上也收到。平时感觉不到同步的存在。

方案（2026-11-26 定稿，取代 11-24 的混合逻辑时钟、Loro、默认值覆盖、类别开关和转交）：

- 每台机器的 `config.json` 为每个共享设置记一个修改时间 `at`（毫秒）和机器名 `by`，只在这一项的值被人真的改了时更新。缓存补写、迁移、默认值的 `at` 是 0。不看文件的修改时间：`config.json` 的其他内容、自动写入和同步写回都会改它。
- 两台机器交换一份只含共享设置的文件（`SharedPrefsFile`），逐项保留较新的那个（`newerSharedPrefEntry`：先比 `at`，再比 `by`）。凭证、权限和只属于这台机器的设置不在文件里。
- 由持有连接的一方（Mac 后端）搬运：先拉对方的文件并合并进本机，再把本机的推给对方。远程机器 不需要能连到 Mac。
- 合并进来的值要立刻生效：PUT /prefs 原有的连带处理、SQLite 里那份通知级别、已打开的窗口都更新。

这样做和 Chrome、Firefox 的设置同步一样：一份可同步设置清单，按单项判断新旧。早期 Firefox Sync 把所有设置存成一条记录，一处不一致就整体覆盖，后来改掉了（[WEP 108](https://wiki.mozilla.org/Services/Sync/WEP/108)）。

## 设计

### 哪些设置同步

`shared/src/prefs.ts` 的 `SERVER_PREF_SYNC` 给 `SERVER_PREF_KEYS` 每一项声明 `shared` 或 `local`，用 `satisfies` 保证新设置必须声明。

- **shared**：外观（配色、字体、字号、圆角、代码块、侧栏样式等）、通知级别、追问、Kiro 后台标题、首页推荐、Your instructions。
- **local**：和屏幕有关的宽度，打开链接的方式，提示音，Trash 保留期，实验开关，只能从界面改的 Workflows，Claude 的 prompt cache 和子代理模型。

已移除的 `messageFont` 不再列入共享设置；旧文件中的值被忽略，正文字体跟随 `uiFont`。

默认模型、权限、助手名称和规则不在 `SERVER_PREF_KEYS` 里，第一版不同步。

### 时间戳

存在 `config.json` 顶层的 `prefsSync`：`{ [key]: { at, by } }`。和设置值在同一次 `updateJsonConfig`（加锁、整体原子替换）里写入。

| 写入 | `at` |
|---|---|
| `writePrefsChecked` 的 edits、auto 真正改了值 | 当前时间 |
| 老格式 `writePrefs`（老窗口、Agent `update_settings`、通知级别）真正改了值 | 当前时间 |
| seeds（缓存补写）、`migrateFromSqlite` | 不打，视为 0 |
| `importSharedPrefs` 合并进来的值 | 保留对方的 `at` 和 `by` |
| 值没变 | 不变 |

`by` 是 `os.hostname()`。两台机器的系统时间都自动校时；时钟差几秒时，几乎同时的两次修改可能保留错一个，可以接受。

### 合并（`importSharedPrefs`）

逐项：只收 `SHARED_SERVER_PREFS` 里的项，值的类型要和 `SERVER_PREF_DEFAULTS` 一致、长度有上限（`userInstructions` 用 `USER_INSTRUCTIONS_MAX_LENGTH`），`at` 超前当前时间一天以上的丢弃。对方的项更新时，连同 `at`、`by` 一起写入；否则不动。返回改了哪些项。

第一次开启时让用户选一次用哪台的设置：选本机就 `claimSharedPrefs()`，把本机明确设过的共享设置都标成现在；选对方就带 `preferTheirs` 合并。

### 生效（`applyChangedPrefs`）

server.ts 用 `setPrefsWrittenHandler` 登记 PUT /prefs 写入后的连带处理。合并后对改到的项：运行这个处理；通知级别变了就更新 SQLite 里给桌面通知用的那份；通知已打开的窗口重新读取。窗口只更新用户在这个窗口里没改过的项。

### 搬运和接口

- `GET /api/settings-sync`：返回本机的 `SharedPrefsFile`。`PUT /api/settings-sync`：合并请求里的文件、应用改动，再返回本机合并后的文件。拒绝手机来的请求和云端模式，条目数有上限。
- Mac 后端（`settingsSyncer.ts`）对开了同步的连接交换：隧道连上（含重连）时、启动时对已连上的、本机共享设置被人改了以后（`onSharedPrefsChanged`）等 1 秒、以及连着时每 2 分钟一次（远程机器 上手机或 Agent 改的设置不必等重连）。只走已连上的隧道（`SshTunnelManager.connectedApiUrl`，不会新建 SSH）。对方返回 404（旧版）就跳过，下次连上再试。请求带连接的令牌，不跟随重定向，10 秒超时。
- 开关存在 Mac 的连接记录里（`syncSettings`），Settings › Machines 那台机器的一行里打开（`POST /api/backend-connections/:id/settings-sync`），打开时问一次用哪台的设置。先读对方的文件，读不到（离线、旧版）就不打开，本机设置也不动；读到后按所选方向处理，再交换一次。开关在成功后才拨过去。
- 交换和导出前先调用 `readSettingsPrefs()`，设置还只在旧版 SQLite 里的安装先迁移过来。
- `UserInstructionsSection` 往远端逐台写的循环保留给没开同步的连接。

## 状态

| 能力 | 实现 | 验证及环境 | 证据 |
|---|---|---|---|
| 保存时区分修改来源 | 已实现 | 自动化 | `bcfbd5ab2` |
| 设置清单与交换格式 | 已实现 | 类型检查 | `shared/src/prefs.ts` |
| 时间戳、导出、合并（lane A） | 已实现 | 自动化 | `backend/src/services/prefsSync.ts`、`backend/test/prefsSync.test.ts` |
| 合并后生效（lane B） | 已实现 | 自动化 | `backend/src/services/prefsApply.ts`、`frontend/src/state/prefs.tsx` |
| 接口、搬运、开关（lane C） | 已实现 | 自动化 | `backend/src/routes/settingsSync.ts`、`backend/src/services/settingsSyncer.ts`、`frontend/src/components/terminal/pages/settings/ConnectionsPane.tsx` |

## 剩余工作与完成条件

- [x] A：时间戳、导出、合并、`claimSharedPrefs`、`onSharedPrefsChanged`，后端测试覆盖上面的表格。
- [x] B：`applyChangedPrefs` 接上 server.ts；前端窗口在设置被外部改动后更新未改过的项。
- [x] C：两个接口、Mac 端搬运、连接开关和第一次选择，后端和前端测试。
- [ ] 合入前：三条线合到一起后，在隔离实例里模拟两台机器：Mac 离线改主题、远程机器 改字体，连上后两项都在；关掉开关后不再交换。
- [ ] 发布前：在真实的 Mac 和 远程机器 上验证一次。

下一步：在真实的 Mac 和 远程机器 上打开同步验证一次；远程机器 要先更新到含这些提交的版本，否则开关会提示对方是旧版。
