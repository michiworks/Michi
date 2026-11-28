# Michi 长会话性能测试

从仓库根目录运行 `npm run perf:conversation -- --help`。每批测试复用已构建的 Michi，复制一份 SQLite 备份到系统临时目录，启动仅监听本机回环地址的后端。批次结束后移除运行副本。多个版本按批次交错测试，以减小机器负载变化带来的偏差。

## 输入

需要仓库依赖、Playwright Chromium，以及被测 checkout 的 `backend/dist/server.js` 和 `frontend/build/index.html`。已有构建可以直接复用。需要更新构建时，在被测 checkout 运行 `npm run build`。

`MICHI_BENCH_DB` 指向一份完整的 SQLite 备份。可以用 SQLite 的 `.backup` 命令把正在使用的数据库导出成独立文件。`MICHI_BENCH_CASES` 指向该备份对应的 JSON。选一条长会话、一条对照会话和一条用来切出的短会话。`folder` 和 `title` 填侧栏显示的文字，`workspace` 和 `tree` 填 API 标识，`messageIds` 填会话打开后首屏可见消息的 `data-msg-id`。示例值需替换为测试样本中的值。

```json
{
  "big": {"workspace":"workspace-a","tree":"tree-a","folder":"示例工作区","title":"长会话","messageIds":["message-a"]},
  "control": {"workspace":"workspace-b","tree":"tree-b","folder":"对照工作区","title":"对照会话","messageIds":["message-b"]},
  "small": {"folder":"示例工作区","title":"短会话"}
}
```

## 测量

```bash
export MICHI_BENCH_DB=/path/to/test-snapshot.db
export MICHI_BENCH_CASES=/path/to/test-cases.json
npm run perf:conversation -- ui --batches 5 --opens 5 --out .artifacts/long-chat
python3 benchmarks/conversation-loading/summarize.py .artifacts/long-chat current
```

`ui` 从侧栏的 `pointerdown` 开始计时，到目标消息进入视口为止。它分别记录首次打开、切换到已缓存会话、重启后端并刷新页面后的耗时，以及消息读取次数、字节数和浏览器主线程长任务。`--delay-ms 900` 可延迟重启后的长会话请求，观察是否发生重复读取。汇总按场景计算中位数，至少 20 个有效样本时显示 p95，超时次数单独列出。

| 模式 | 测量内容 |
|---|---|
| `api` | 新后端上第一次首屏请求和随后五次请求的耗时、首屏响应字节数 |
| `caps` | 在长会话和对照会话上比较五组分页限制的耗时、响应大小和部分加载节点数 |
| `profile` | 单独采集首次打开和缓存切换的 Chromium CPU profile |
| `explore` | 保存截图并输出侧栏和请求概况，用来核对测试案例；仅需 `MICHI_BENCH_DB` |

`current` 默认使用运行此命令的仓库，可用 `MICHI_BENCH_CHECKOUT` 指定另一份已构建的 checkout。跨版本比较时，将 `MICHI_BENCH_BUILDS` 设为各 checkout 的父目录，将子目录名传入命令，例如 `npm run perf:conversation -- ui --batches 5 baseline candidate`。每个版本使用自己的前后端构建，共用本仓库安装的 Electron 和 Chromium。

结果默认写入 Git 忽略的 `.artifacts/conversation-loading/` 下的独立目录。`--out` 可指定一个新目录。截图、profile 和浏览器诊断可能包含样本内容。`python3 benchmarks/conversation-loading/show.py <单批结果.json>` 可查看一批 UI 测量的明细。
