# DevDeck for VS Code

在 VS Code 内使用 DevDeck：

- 打开 Web 端口控制台
- 查看全部监听端口
- 按端口终止进程
- 复制端口号

## 前置条件

安装 DevDeck CLI：

```bash
npm install -g devdeck-cli
devdeck version
```

或者从本仓库构建：

```bash
cd ..
npm install
npm run build
```

扩展会依次检查可信工作区的各个根目录；只有 `package.json` 名称为 `devdeck-cli` 且存在 `dist/cli.js` 时才使用本地构建产物。未找到时使用 PATH 中的全局安装。受限模式和虚拟工作区不运行进程命令。

Windows 支持 `.exe` 或 CLI 的 `.js` 完整路径（路径可含空格），标准 npm 全局 `.cmd` 入口会解析为相邻 `node_modules/devdeck-cli/dist/cli.js`。自定义批处理及包含参数的 shell 命令不作为可执行路径使用。在 SSH、容器等远程工作区中，命令运行在工作区宿主，浏览器地址通过 VS Code 端口转发打开。

## 本地安装

```bash
cd vscode
npx @vscode/vsce package
code --install-extension devdeck-vscode-0.1.0.vsix
```

然后按 `Ctrl+Shift+P`：

- `DevDeck: 打开端口控制台`
- `DevDeck: 查看监听端口`
- `DevDeck: 按端口终止进程`
- `DevDeck: 停止端口控制台`

状态栏右侧的 `DevDeck` 也可直接打开控制台。

## 配置

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `devdeck.executable` | `devdeck` | 可执行文件或 CLI JavaScript 路径；优先使用可信 DevDeck 工作区的构建产物 |
| `devdeck.port` | `7676` | Web 控制台端口 |

## 发布到 Marketplace

1. 在 https://marketplace.visualstudio.com/manage 创建 publisher（需与 `package.json` 的 `publisher` 一致）
2. `npx @vscode/vsce login <publisher>`
3. `npx @vscode/vsce publish`

Marketplace 发布需要开发者账号与 PAT；本仓库只提供可打包的 MVP。