# AGENTS.md — Academic Daily Digest

这是个人学术期刊题录与阅读管理网站。先理解当前实现，再做有范围、有证据的修改。中文为主，保留必要的 English technical terms；结论先行，区分已确认行为与推断。

## 项目入口

- 原生 HTML/CSS/JavaScript，无前端构建步骤。入口为 `index.html`、`styles.css`、`app.js`。
- `journals.json` 是采集清单；`fetch.py` 维护 `data/<slug>/<year>.json`、`data/state.json`、`data/index.json`。
- `data/emb/<slug>/<year>.json` 保存 DOI 对应标题向量，现为 `text-embedding-3-large`、1024 维、单位归一化后的 int8/Base64。改变模型或编码须考虑存量兼容。
- `user/`、`notes/` 和个人上传资源按私人数据处理，不能因源码修复而重写、删除或公开复制。
- 当前托管、分支、数据量、认证和运行状态现场确认。旧交接材料是背景，不是当前证据或操作授权。详细方法见 `MAINTENANCE.md`。

## 工作范围与同步

- “学习”“检查”“梳理”是只读工作。明确修复任务则完成实现和适当验证；维护准备不自动扩大为迁移或公开发布。
- 用户最新修改和本次指令优先，保留无关修改，不恢复用户已取消的内容。复杂变更先说明具体目标和主要取舍。
- 修改前检查状态、分支、upstream 并 fetch。后台和网页可能新增提交；有用户未提交修改时先保留，不能直接清空工作区。
- 无分歧时 fast-forward；有本地维护提交时核对后 rebase 到实际 upstream。PowerShell 中使用 `'@{upstream}'`。冲突逐文件处理，保留新数据；必要时 `git rebase --abort`。
- 按路径暂存，检查实际差异。推送拒绝时 fetch、核对、rebase，不以 force push 解决普通同步竞争。
- CLI、Git 推送与 GitHub connector 分别验证，不因一个可用就推断其他可用。不得输出或提交真实凭据；必要认证只使用当前授权来源。
- 远端写入、部署和付费调用按当前任务授权执行，不新增与任务无关的审批环节。

## 预览与数据保护

- 用 `tools/preview.py`，默认 `127.0.0.1:8765`，可用 `--port` 调整，始终只监听回环地址。确认个人路径隔离及网络阻断实际生效。
- 预览使用合成个人数据，默认模拟站主，`/?guest=1` 模拟访客。GitHub Contents 模拟保存到当前标签页 `sessionStorage`，不修改正式配置。
- 外部翻译/语义 API 返回本地 403，不生成模拟译文或语义结果。预览不能证明真实外部服务或远端保存有效。
- 使用独立浏览器会话，不在预览源配置真实凭据。正式题录页可能自动翻译；收藏页可能补全摘要并自动回写，不能作为无副作用测试。
- 浏览题录无需口令。访客界面不读取个人记录，公开仓库中的静态文件仍可直接访问。不输出或提交个人内容和私人备份，测试使用合成夹具。
- 个人状态可能整份写回：新 SHA 不等于内容合并。存储修改应保留最新状态和未知字段，检查跨设备覆盖与划线 JSON/Markdown 同步。
- `fetch.py`、`embed_backfill.py` 会联网并生成文件，向量可能收费，不属于只读检查。

## 验证与回退

- `tools/snapshot.py` 默认输出到仓库同级 `work/backups/`，可 `--output` 指定仓库外目录。bundle 保存现有 refs 可达历史，ZIP 保存 tracked 和非 ignored 的 untracked 工作树文件；不单独保存暂存区版本，不含 ignored 文件。备份可能含个人内容，排除公开发布。
- 运行 `python tools/check_project.py`，检查退出状态与报告；缺少 Node 或未覆盖项如实说明。隔离预览验证直接受影响的用户流程与相关页面。
- 修改检索或摘要翻译时运行 `node --test tools/test_reading_search.cjs`，保留单次搜索分片并发上限、前 50 条前的未读筛选、翻译成功显示后才标已读的行为。
- 修改采集与语义索引时运行 `python -B tools/test_index_recovery.py`。外部服务认证失败后停止本轮向量请求，保留题录，核对 `pending_vectors` 与实际缺口。
- 检查 HTML ID/JS、DOI/个人状态、索引/题录分片、向量/维度和划线 JSON/Markdown 的关联。验证适当即可，通过后不无故重复扩张。
- 局部问题不使用全仓库 `reset --hard`、`git clean` 或递归删除。已推送错误优先用新的 revert 或局部修复，保留后续数据与个人提交。
- 汇报实际修改、检查结果和必要限制；本地通过不能称线上生效，工具设计不能称已实测成功。

当前未修复候选项见 `MAINTENANCE.md`：静态个人文件隐私边界、跨设备整份覆盖、划线非原子同步和部分旧说明。搜索并发、语义未读筛选与翻译已读时机已于 2026-11-17 修复，后续避免恢复旧行为。仅在具体任务范围内处理。
