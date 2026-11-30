# DSH 扣子直连

把扣子中国站账号接入 DeepSeek Harness。使用扣子官方 Coze CLI 设备码授权，登录后实时读取该账号当前可用的模型，并通过一次性扣子编程项目 Ask 会话提供流式回复。

不会读取或追加扣子首页主对话。每次请求创建临时会话，并在成功、失败或取消后删除。

## 安装

本地安装

```sh
dsh plugin --profile web add <本地仓库路径>/dsh-plugin
```

从 GitHub 安装时使用支持子目录的路径

```sh
dsh plugin --profile web add github:<你的 GitHub 用户名>/dsh-coze-home
```

首次从 Git 安装若要求执行 `prepare`，按 DSH 提示允许该包的构建脚本。插件的扣子核心会在构建时打包，不需要把仓库根目录作为 DSH 的依赖目录。

## 登录与刷新

1. 在 DSH 的授权界面找到 **扣子中国站账号**。
2. 选择 **扣子账号（浏览器登录）**，在扣子官方页面确认授权。
3. 授权完成后模型目录自动刷新。也可以在对话中执行 `/coze refresh`。

`/coze status` 显示当前是否已有登录凭据。凭据优先保存在 DSH 的凭据服务中；宿主没有提供凭据服务时，自动回退到 `$DSH_HOME/plugins/coze-home/auth.json`，权限为仅当前用户。

## 模型与限制

- 每次刷新从扣子接口读取可用模型，不使用固定模型清单。
- 默认使用账号最近更新的扣子编程项目作为授权范围。
- 使用 `COZE_PROJECT_ID` 指定已有项目；没有项目时插件会提示创建方式，不擅自创建。
- 设置 `COZE_AUTO_CREATE_PROJECT=1` 可允许插件代建 `general` 类型项目。
- 扩展模型通过临时 Ask 会话提供文本对话，不支持客户端函数调用、图片或文件输入。
- 账号额度耗尽时显示明确的额度错误，不伪装成成功的空回复。

## 开发

需要 Node.js 22.15 或更新版本。

```sh
npm install
npm run build
npm run typecheck
npm test
```

原 Magpie 插件保留在仓库根目录，两种宿主共用 `src/` 下的扣子登录与推理实现。

MIT License

