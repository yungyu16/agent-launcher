# Repository Guidelines

- 本仓库维护 macOS 项目工作空间启动工具 agent-launcher，CLI 为 `alaunch`，支持 iTerm2 原生、Rex 与 Kettu 跳转；公开内容不得依赖个人配置仓库或内部服务。
- Node.js 主版本由 `.nvmrc` 声明，`.mise.toml` 启用读取，开发命令通过 `mise exec --` 执行。
- 使用 `npm ci --ignore-scripts` 安装锁定依赖；npm 仅用于工程管理，不发布 npm 包。
- CLI、配置契约和运行边界维护在 README；开发与发布步骤维护在 CONTRIBUTING。
- 修改后运行 `npm test`（含构建与类型检查）、`npm run format:check`，macOS 上编译两种终端的 JXA 脚本。GUI 验收单独报告，不以单测替代。
- 发布由单仓库内的 `Formula/agent-launcher.rb` 和 GitHub Release 配合完成；安装包只包含明确列出的文件。
- 本地调试不经 Homebrew、不需要编译：在仓库根目录用 `mise exec -- npx --offline alaunch` 直接运行当前 TypeScript 源码（见 CONTRIBUTING）。
- 发布使用 `vX.Y.Z` tag 触发 Release 工作流；本地打包不改 Formula，不手动覆盖正式 Release 资产。失败重试和防降级规则见 CONTRIBUTING。
