# DSH 扣子直连

把扣子中国站账号接入 DeepSeek Harness。使用扣子官方 Coze CLI 设备码授权，登录后实时读取该账号当前可用的模型，并通过一次性扣子编程项目 Ask 会话提供流式回复。

不会读取或追加扣子首页主对话。每次请求创建临时会话，并在成功、失败或取消后删除。

## 安装

需要 Node.js 22.15 或更新版本。仓库已经包含构建产物 `lib/`，从 GitHub 安装不会执行任何安装脚本。

从 npm 安装

```sh
dsh plugin --profile web add dsh-coze-home --ignore-scripts
```

`--ignore-scripts` 会跳过 `@coze/cli` 仅用于打印安装提示的 postinstall；pnpm 11 会把被拦截的脚本视为安装失败，而插件本身不需要安装脚本。

从 GitHub 安装

```sh
dsh plugin --profile web add github:jinghong993/dsh-coze-home --ignore-scripts
```

本地安装

```sh
dsh plugin --profile web add <本地仓库路径>
```

不要直接下载 GitHub 的 ZIP 压缩包：那样得不到 `node_modules`，插件无法启动官方 CLI，也就无法登录和刷新模型。

## 登录

有两种方式，任选其一。

**插件页连接按钮。** 宿主提供账号连接界面时，插件页会出现扣子账号的登录与退出按钮。

**斜杠命令。** 在没有账号界面的宿主里使用：

```text
/coze login
```

命令会给出扣子官方授权网址，在浏览器确认后凭据自动落盘，模型目录随即刷新。

```text
/coze status
```

显示当前是否已登录、授权是否仍在等待。

```text
/coze logout
```

删除本机保存的登录凭据。

```text
/coze refresh
```

重新读取账号当前可用的模型。

凭据优先保存在 DSH 的凭据服务中；宿主没有提供凭据服务时，自动回退到 `$DSH_HOME/plugins/coze-home/auth.json`，权限为仅当前用户。

## 客户端函数调用

插件支持 DSH 的工具调用：模型请求某个工具时，插件把它转成 DSH 的 `tool-call` 块，由宿主执行工具后再把结果接回对话继续推理。

- 上游返回的 `tool_calls` 按下标合并，工具参数分片到达时也能拼回完整 JSON。
- 模型的思考内容、回复正文和工具调用分别作为独立块发出，不会互相污染。
- 一轮里只要出现了工具调用，终结原因就是 `tool-calls`，不会因为没有正文而报空回复。
- 工具调用的用量统计会随终结块之前发出。

## 模型与限制

模型选择器会显示每个模型所属的通道。

- **原生工具调用通道**：`integration` 接口中与编程项目同 ID 或同名的 Doubao 模型（如 `doubao-seed-2-0-pro/lite/mini-260215`、`seed-2.1-turbo-paid` → `doubao-seed-2-1-turbo-260628`）。原生 `tool_calls`，3～6 秒级响应，适合 Codex / DSH / Claude Code 等多工具 Agent。
- **云端桥接通道（支持工具调用，部分模型多工具可能受云端限制）**：GLM / Kimi / DeepSeek 等扩展模型。受限于扣子编程项目的 Ask 接口，适合日常对话与轻量工具调用；插件已加 SSE 心跳与提示词压缩降低超时概率。

- 每次刷新从扣子接口读取可用模型，不使用固定模型清单。
- 默认使用账号最近更新的扣子编程项目作为授权范围。
- 使用 `COZE_PROJECT_ID` 指定已有项目；没有项目时插件会提示创建方式，不擅自创建。
- 设置 `COZE_AUTO_CREATE_PROJECT=1` 可允许插件代建 `general` 类型项目。
- 设置 `COZE_NATIVE_ONLY=1` 可只保留原生工具调用通道的模型。
- 设置 `COZE_ORG_ID` / `COZE_SPACE_ID` 可指定企业组织或空间；不设置时，个人空间没有项目也会自动扫描企业空间。
- `COZE_CHAT_MODE` 控制项目桥接通道的会话模式，默认 `auto`：带客户端工具的请求自动使用 `dangerous_confirm` (2)，纯文本聊天使用 `ask` (1)。`dangerous_confirm` 允许写文件/命令类客户端工具，同时避免扣子静默自执行云端沙箱，Codex / DSH 桥接通道推荐；`ask` 为纯只读问答，自然语言写文件可能被模型以只读为由拒绝；`agent` (0) / `plan` (4) 可按需手动指定。
- 扣子网页端切换项目模式不会影响插件临时会话，请通过 `COZE_CHAT_MODE` 控制；多工具重度 Agent 仍优先推荐原生 Doubao 工具调用通道。
- `COZE_CLOUD_TOOL_GRACE_MS` 控制云端误触发内置工具后的取消止损等待，默认 `12000` 毫秒，设为 `0` 关闭。
- 设置 `COZE_DEBUG=1` 输出单行脱敏 JSON 阶段诊断，不含 Token、提示词或项目 ID。
- 云端桥接通道通过临时 Ask 会话提供文本对话；函数调用由插件的协议桥接补齐。
- 云端代理误触平台内置工具时，插件会在 12 秒内主动取消该轮并返回 502，不再长时间空等。
- 账号额度耗尽时显示明确的额度错误，不伪装成成功的空回复。

## 开发

```sh
npm install
npm run build
npm run typecheck
npm test
```

原 Magpie 版本独立维护在 https://github.com/jinghong993/magpie-coze-home。

MIT License
