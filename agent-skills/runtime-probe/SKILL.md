---
name: runtime-probe
description: 在 Michi 里接入或升级外部 runtime 的 CLI 或 SDK（Claude Agent SDK、Codex app-server、kiro-cli v2/v3、Crew Gateway、agy）之前，先对真实二进制逐项实测能力，每项给 SUPPORTED / NOT-SUPPORTED / POLICY-BLOCKED / INCONCLUSIVE 结论，只接入 SUPPORTED。写或改「只读、受限、禁网、继承权限」这类声明，或改 runtime descriptor 的能力字段时也用。不凭文档下结论。
---

# Runtime 能力探测

文档和 CHANGELOG 只当线索，能力以真实二进制的行为为准。

## 什么时候用

- 接入新 runtime，或升级已接入的 CLI、SDK 版本
- 写或改权限声明：只读、受限、禁网、继承父权限
- 改 `runtime/src/adapters/` 里 descriptor 的能力字段

## 步骤

1. 不经过 Michi 宿主代码：用独立的 JSON-RPC 或 ACP 小客户端，或直接调 SDK 的 `query()`，去打真实二进制。脚本和原始 wire log 放 `.probe/<runtime>/`，不提交（它不在 .gitignore 里，stage 时按路径挑）。
2. 每项能力一行结论：SUPPORTED、NOT-SUPPORTED、POLICY-BLOCKED、INCONCLUSIVE。只接入 SUPPORTED；INCONCLUSIVE 不写进 descriptor。
3. 权限声明固定测三个动作：写工作区外的文件、联网、读一个 canary 凭据文件。每个动作配一个阴性对照（本该成功的一侧），再加错标、畸形回复、半实现对端的用例。
4. 脱敏后的 wire 片段做 fixture；live 测试默认不跑，用 `MICHI_<RUNTIME>_LIVE=1` 打开。
5. 结论变了：给出 descriptor 和 `backend/test/fixtures/permissionMatrix.json` 的 diff，提交正文写 `Golden-Change: approved <原因>`。
6. 复核：另起一个只读 agent，只给 wire log 和结论表，让它尝试推翻。改审批、沙箱或外发的，再做一次安全评审。

## 产出

`docs/validation/YYYY-MM-DD-<runtime>-<版本>-probe.md`：结论表（能力、结论、证据行）、wire log 位置、复核结果。docs 用 .gitignore 白名单：在 docs/validation 那一段加一行 `!docs/validation/<文件名>`，否则这个文件提交不上去。

## 停止条件与成本

每项能力都有结论并经过复核就停。要花真实付费额度时先问用户；默认不用 Pi。

## 先例

- kiro v3 对任何 id 的 `session/set_mode` 都回 `{}`，切换没生效也不报错（`811954722`）。
- codex 0.169 在 untrusted 下，被沙箱拒绝的命令会到沙箱外重跑，不再请求批准；read-only 的 Run 照样写出文件（`2d7fd53c9`）。
