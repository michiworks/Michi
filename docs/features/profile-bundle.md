# 个人配置包（.michi-profile）

更新：2026-11-26 · 阶段：可合入

实现位置：分支 `feat/profile-bundle`。

## 目标与当前结论

把一台机器上 Michi 的设置、记忆、技能、委派、定时任务和 Companion 设置打成一个加密文件，带到另一台 Michi；也可以从 Settings › Data & backup 直接发给已连接的远程 Michi。对话、凭据、权限授权和本机状态（远程连接、路径、会话）不带。

参考：VS Code Settings Sync 不同步 machine scope 设置；JetBrains 导入前让用户按组件勾选；Raycast `.rayconfig` 一律用口令加密；Bitwarden 口令保护导出；OWASP 给出的 scrypt 最低参数（N=2^17, r=8, p=1）；age 读取时限制 work factor 上限。

## 状态

| 能力 | 实现 | 验证及环境 | 证据 |
|---|---|---|---|
| 加密格式：scrypt 派生密钥，AES-256-GCM 加密 gzip 后的 JSON，其余字段作为附加数据参与认证；读取时 logN 上限 18 | 已实现 | 自动化 | `backend/src/services/profileBundle/crypto.ts`、`backend/test/profileBundle.test.ts` |
| 导出：prefs（不含 machine-specific settings）、运行时与模型（不含 `claudeConfigDir`）、active 记忆、库技能、user/workspace 委派、workspace 指令、定时任务、Companion；只带被引用的 workspace 外壳；不含助手的系统 workspace | 已实现 | 自动化；用真实数据形状在临时库里演练 | `collect.ts` |
| 预览（不写入）与按类别导入：workspace 按名称匹配，找不到就新建空 workspace；记忆按 id 或同 scope 同文本去重；技能同名不同内容时保留本机的；定时任务一律暂停；重复导入不产生新数据 | 已实现 | 自动化；真实数据演练：319 条记忆、2 个技能、9 个定时任务，`failed: []`，第二次预览全部为 same | `importer.ts` |
| 只允许 Michi 界面调用（UI token），并保持 owner 隔离（cloud 模式只导出当前用户的数据） | 已实现 | 自动化 | `routes/profileBundle.ts` |
| 桌面代理在给请求加上远程 bearer token 之前，先检查本机的 UI token。适用于远程只允许界面调用的路由：profile-bundle、委派策略写入、workflow 保存和信任。以前本机 agent 可以经代理读到远程的记忆，或改写远程的委派策略。 | 已实现 | 自动化 | `middleware/uiToken.ts` `isUiOnlyRemoteRoute`、`backendConnections.test.ts` |
| Settings 界面：导出（口令输两次）、下载或发给远程 Michi、导入时按类别预览 | 已实现 | 单测与 E2E（mock API）；手机宽度下没有横向溢出 | `ProfileTransferSection.tsx`、`e2e/specs/profileBundle.spec.ts` |

## 剩余工作与完成条件

- [ ] 真实两台机器之间端到端测一次：本机发到 c-，远程更新到含本功能的版本后导入。
- [ ] 可选：导入后提供撤销（记录本次新增的 id 和被覆盖的旧值）。
- [ ] 可选：Custom Agents（`agent_definitions`）和 workflow presets，目前不带。

## 调查与验证

- 2026-11-26：在临时数据目录里用真实 `data.db` 的只读副本演练（只拷了相关表，没有拷凭据）：导出 318 KiB，加密加解密 0.45 秒；导入后新建 10 个空 workspace，定时任务全部暂停。
- 2026-11-26：独立 review 后修复了以下问题，都有回归测试：
  - 代理绕过 UI token；
  - workspace id 只有 16 位随机数，可能碰撞；
  - 数据库忙重试时会复用已经回滚的 workspace；
  - 用 `./SKILL.md` 可以绕过 SKILL.md 校验；
  - 一个技能写失败会中断后面所有技能，并让原来关闭的技能变成开启；
  - 定时任务没有按调度器的上限校验，`yolo` 现在降为 `trust`，超长名称每次导入都会重复；
  - 没有在本机注册的 runtime 也会被导入；
  - Companion 设置每次都显示为已改动；
  - 导出文件可能超过导入上限，现在超过就报错。

下一步：远程 Michi 更新后，从 Settings › Data & backup › Move to another Michi 发一次给 c-。
