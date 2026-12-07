# AiPlatform

多 AI 工具重度用户的桌面一体化工作台：AI 资讯首页 + 本地 AI 软件/Agent 启动中枢 + 每日额度与会员管家 + 模型评测看板。

技术栈：Tauri 2 + React + TypeScript + Rust + SQLite。Windows 优先，托盘常驻、开机自启（默认关）、单实例。

## 功能总览

- 资讯首页：每日一版（隔日重启后台制备、手动刷新应用），收藏快照豁免 7 天缓存清理
- 额度管家：余额/到期手动或适配器回读、到期日历与偏移提醒、应用内通知中心 + 系统通知
- 自动领取（L2）：Qoder CN、MiniMax Code；逐平台授权披露、dry-run 演练、按天幂等（`auto|账号|日期`）、pending 仅回查不重提、失败退避 1/5/15/30/60/120 分钟（日上限 6 次，23:30 停）、风控/登录失效立即降级为仅监控
- 启动器：扫描开始菜单/公共桌面/`%LOCALAPPDATA%\Programs` 的 AI 应用，运行状态、一键启动；支持手动添加 exe/lnk/url
- 全局热键 + 剪贴板浮窗：默认 `Ctrl+Alt+Space`（被占用时设置页可改，失败自动保留原热键）；浮窗读取当前剪贴板，可一键在已收录应用间打开，Esc/失焦/关闭即隐藏
- 模型评测看板：LMArena 官方榜单（文本/视觉/Agent，CC-BY-4.0）+ OpenRouter 价格/上下文/模态；9 维加权（编程/创作/问答预设 + 自定义权重）、多维雷达对比、逐维来源与 as-of、性价比排序；速度/稳定性无官方机器可读来源，留空不编造；额度管家/启动器展示当前场景性价比 Top3，资讯标题命中模型名时可一键跳转
- 数据纠错：看板内导出本地纠错快照 JSON（模型/维度/当前值/建议值/备注），不自动上传
- 软件更新：填写 `latest.json` 地址后支持检查/安装（更新包签名校验通过才会安装）

## 安全与隐私红线

- 登录态只读：适配器仅读取本机客户端登录态，不修改、不上传、不打印 token
- 请求仅发往平台官方域名（代码内置白名单），凭证不进入仓库/日志/截图
- 自动领取是写操作：需逐平台显式授权，可能违反平台服务条款，存在封号/限制风险，由用户自行承担
- 不绕过人机验证/风控：命中即停止并降级为仅监控提醒
- 数据默认全部留在本机；`.gitignore` 覆盖凭证缓存/登录态导出/`*.db`

## 开发

```bash
npm install
npm run tauri dev
```

校验：

- 前端：`npm run lint`、`npm run test`、`npm run build`、`npm run check:adapters`（适配器安全门禁）
- Rust：`cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test`

适配器 live 只读测试（需要本机已登录对应客户端，CI 永不执行）：

```bash
cd src-tauri && cargo test -- --ignored
```

## 资讯与评测数据管道

- 本地生成数据：`npm run pipeline:news`、`npm run pipeline:models`（输出到 `data/`，不入库）
- 评测数据源：LMArena 数据集经 `hf-mirror.com` 镜像读取（可用 `HF_ENDPOINT` 覆盖），OpenRouter 定价直连；模型名只做严格归一化匹配，覆盖不足时刻意留空
- 本地静态服务：`npm run data:serve`（`http://127.0.0.1:8787`，开发版客户端默认数据源）
- 线上：推送到 GitHub 后由 `.github/workflows/data-pipeline.yml` 定时生成并部署到 GitHub Pages；
  在客户端「设置 → 数据源」中把数据源根地址填为 Pages 地址。服务端摘要可选配置仓库 Secrets：
  `SUMMARY_API_BASE` / `SUMMARY_API_KEY` / `SUMMARY_MODEL`（OpenAI 兼容），未配置时自动降档为 RSS 截断。

首次启用 Pages：

1. 在 GitHub 新建仓库并推送本仓库（`git remote add origin …` 后 `git push -u origin master`）
2. 仓库 Settings → Pages → Source 选 **GitHub Actions**
3. Actions → Data Pipeline → Run workflow（mode 选 `all`）生成首个版本；之后每 2 小时头条、每日摘要/评测自动更新
4. 把 `https://<用户名>.github.io/<仓库名>` 填入应用「设置 → 数据源」

Pages 未启用前首次运行会在 deploy 阶段失败，启用后重跑即可。

## 构建安装包（NSIS）

```bash
# 1) 首次：生成本机更新签名密钥（私钥不要提交仓库）
npx tauri signer generate -w "$USERPROFILE/.aiplatform-keys/aiplatform-updater.key" -p ""
# 公钥写入 src-tauri/tauri.conf.json 的 plugins.updater.pubkey

# 2) 构建（带更新工件签名）
TAURI_SIGNING_PRIVATE_KEY="$USERPROFILE/.aiplatform-keys/aiplatform-updater.key" \
TAURI_SIGNING_PRIVATE_KEY_PASSWORD="" \
npx tauri build --bundles nsis
```

产物：`src-tauri/target/release/bundle/nsis/AiPlatform_<version>_x64-setup.exe` 与同名 `.sig`。

国内网络下载打包器（NSIS/插件）受阻时，可用镜像模板让 CLI 自行下载（哈希校验仍生效）：

```bash
TAURI_BUNDLER_TOOLS_GITHUB_MIRROR_TEMPLATE="https://ghfast.top/https://github.com/<owner>/<repo>/releases/download/<version>/<asset>"
```

## 自动更新接入

1. 把安装包与 `.sig` 上传到可下载地址（HTTPS 推荐）
2. 发布 `latest.json`：

```json
{
  "version": "0.1.1",
  "notes": "更新说明",
  "pub_date": "2026-12-07T10:00:00Z",
  "platforms": {
    "windows-x86_64": {
      "signature": "<.sig 文件内容>",
      "url": "https://…/AiPlatform_0.1.1_x64-setup.exe"
    }
  }
}
```

3. 客户端「设置 → 软件更新」填入 `latest.json` 地址 → 检查更新 → 下载并安装（安装完成后自动重启）。

说明：端点允许 http 仅为本地联调（`dangerousInsecureTransportProtocol`），生产请用 HTTPS；即使传输被劫持，更新也必须通过内置公钥签名校验才会安装。

## 数据与文件位置

- 数据库：`%APPDATA%\com.aiplatform.app\aiplatform.db`（含 WAL/SHM）
- 导出：`%APPDATA%\com.aiplatform.app\exports\`（不含凭证与登录态）
- 摘要 API key：Windows 凭据管理器（系统钥匙串）
- 更新私钥：仅构建机本地（如 `%USERPROFILE%\.aiplatform-keys\`），不随仓库分发

## 常见问题

- 杀软误报 `nsis_tauri_utils.dll` 或安装包：这是 Tauri 官方 NSIS 打包插件（向安装器注入代码、执行进程操作，启发式误报常见）。核验方法：插件 ZIP 的 SHA256 应为 `83aede92017ac290a7f2bd606b01950cab2c0e88093d5f2dc9d2ae83bd94db96`（与 tauri-bundler 源码常量一致），解出的 DLL 应为 `fc918620b9b0cf5166bf2d341e961c60a10b27161f668225e6bff41e5371a8b9`。认可哈希后可把该 DLL 加入信任；或改在 CI 上打包。
- 热键无效：多半被输入法/截图工具占用，在设置页换一组组合；注册失败会自动保留原热键
- Qoder 每日 100 Credits：平台规则自 2026-11-19 起仅限 Pro 试用/付费订阅用户，免费档无领取资格（非本工具限制）
- MiniMax Code：本机未安装客户端时无法 live 验收，安装并登录后适配器即可工作
- 想彻底重置：设置页「清除本地数据」（删除账号/余额/到期/通知/收藏/资讯缓存/摘要 key，保留平台清单）

## 项目文档

- 规范与阶段状态：`AGENTS.md`
- 需求与架构：`docs/需求与架构设计-v1.md`
- 决策记录：`docs/decisions.md`
