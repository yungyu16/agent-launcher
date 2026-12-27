# 开发与发布

## 开发环境

`.nvmrc` 是 Node 主版本的唯一来源，内容为 `24`，允许使用该主版本内的补丁更新。`.mise.toml` 仅启用对 `.nvmrc` 的读取；也可使用 nvm。发布包使用调用环境 PATH 中的 Node 24，Homebrew Formula 不管理 Node 安装。

```sh
mise trust
mise install
mise exec -- npm ci --ignore-scripts
mise exec -- npm run format:check
mise exec -- npm test
```

npm 只管理开发工具、依赖锁和构建任务；`private: true` 防止误发布 npm 包。依赖使用公共 registry，不使用机器上的私有镜像。TypeScript 开启 strict，输出到忽略的 `dist/`。

## 格式与注释

TypeScript、JavaScript、JSON 与 CI YAML 使用 `mise exec -- npm run format` 格式化，CI 使用 `format:check` 检查。使用 4 空格缩进；业务代码中的长条件和结构化参数按语义换行。两种终端的自动化脚本采用 JXA（JavaScript for Automation），用 `.js` 后缀，运行在 macOS 的 `osascript` 而不是 Node.js 中。

注释重点解释会话生命周期、参数转义、环境传递和行为限制，不复述函数名或逐行解释赋值。改变相关行为时同步维护注释与 README。

## 代码结构

- `src/bin.ts`：唯一 CLI 入口，负责 `alaunch [iterm|rex|kettu] [project]` 参数解析、运行环境与本地输入检查、退出状态；默认 iterm 和当前目录。
- `src/iterm/launch.ts`：iTerm2 原生模式的参数适配与脚本定位。用 macOS 的 `O_EXLOCK` 串行执行窗口查找和创建，锁随文件描述符关闭释放。
- `src/toast.ts`：各入口调用 `showToast(title, message)` 显示非阻塞浮窗。由调用方决定提示时机、文案、错误输出和退出码。
- `src/kettu/launch.ts`：只读 Kettu 本机项目登记，匹配项目后发送 `kettu://project` Deep Link。失败时报告原因并调用公共浮窗。
- `src/config.ts`：XDG 配置路径、TOML 解析与 `[iterm]` / `[rex]` 当前模式校验；kettu 模式无配置项。
- `src/rex/launch.ts`：在本机 Rex 工作区的所有分组中按 pane 的当前目录匹配项目；匹配就复用，没有匹配才在 `alaunch` 分组一次创建整个布局。
- `src/rex/cli.ts`：Rex CLI 调用、环境隔离、超时及 JSON 校验；所有调用禁用 Server 自动启动。
- `src/rex/app.ts`：核对本机工作区，等待 Mac 客户端，通过 Rex 自己的动作选中标签和 pane。
- `src/rex/window.ts`：调用 macOS 与 JXA 开窗、置前，不负责项目或存档的查找。
- `package.json` 的 `imports`：源码与发布产物通过同样的包内路径查找版本信息和 JXA 脚本。
- `scripts/iterm.js`：通过 iTerm2 自己的脚本接口识别项目 tab、初始化布局并激活目标窗口。
- `scripts/toast.js`：从 argv 接收标题与正文，用 AppKit 显示浮窗，不激活应用，约 5 秒后自动关闭。
- `scripts/rex.js`：通过 Rex 的脚本 session 对象和 `show` 显示目标分组；用 macOS 窗口列表区分已有与首次开窗、观察前台窗口，不操作标签或布局。
- `examples/config.toml`：完整的最小用户配置，不含个人命令。
- `test/`：配置、CLI 与发布规则测试；`test/rex.test.js` 使用 fake binary 验证 Rex 流程，不运行真实 AI；`test/kettu.test.js` 用 fake `open` 和 `osascript` 验证登记匹配、Deep Link 与分支提示，不触发真实 GUI。
- `scripts/archive.ts`：归档内容清单（运行文件与说明文档）、目录快照复制、归档自检与 SHA-256 校验；打包与发布共用。
- `scripts/package.ts`：生成发布归档与 SHA-256 并自检，不修改 Formula、不触网。
- TypeScript 文件互相导入时使用 `.ts` 扩展名：Node 24 直接执行源码，tsc 编译时改写为 `.js`。发布归档中的 `bin` 仍指向编译产物。
- `scripts/publish.ts`：校验 tag、验证独立归档、发布 Release 和回写 Formula；相关纯校验函数在同一文件内，测试直接导入，不触发文件读取或网络操作。

CI 与发布跑在 Linux（ubuntu）上，不依赖 macOS runner：JXA 脚本用 `node --check` 做语法门禁，逻辑由 vm 沙箱测试覆盖。`osacompile` 是 macOS 独有的编译检查，保留为本地发布前手动校验（macOS 自带 `osascript` / `osacompile`，不通过版本管理器安装）：

```sh
osacompile -l JavaScript -o /tmp/agent-launcher-iterm.scpt scripts/iterm.js
osacompile -l JavaScript -o /tmp/agent-launcher-toast.scpt scripts/toast.js
osacompile -l JavaScript -o /tmp/agent-launcher-rex.scpt scripts/rex.js
```

## 本地调试

交互验收不需要编译、commit/push 或 Homebrew。按 README 安装依赖后，在仓库根目录以 `mise exec -- npx --offline alaunch rex /path/to/project` 运行当前源码。交互测试使用临时项目目录、配置和单独的 Rex 测试分组；无匹配时新 tab 会建在 `alaunch` 分组。只操作本次测试创建的标签，不选择个人工作区里的现有标签。kettu 模式验收用已注册与未注册目录各跑一次，核对 `opened` / `unregistered` 输出与 Kettu 跳转，不修改 Kettu 项目登记。

### Kettu 项目预检的替换条件

[项目 Deep Link](https://github.com/KettuAI/Kettu/issues/7361) 负责导航，不负责注册，也不向调用方回报项目是否命中。`src/kettu/launch.ts` 暂时只读 `projects.json` 预检。主目录优先。多个项目共享同一关联目录时，Kettu 0.1.109 [按列表顺序取首个匹配项](https://github.com/KettuAI/Kettu/blob/v0.1.109/src/shared/deep-links.ts#L376-L389)，启动器则提示改用主目录，以免跳错项目。不要写回内部文件或另读会话列表模拟 [Kettu 的会话选择](https://github.com/KettuAI/Kettu/blob/v0.1.109/src/shared/deep-links.ts#L501-L522)。

以 Kettu 0.1.90 为核对基线：插件有 [`projects.add`](https://github.com/KettuAI/Kettu/issues/6792)，但普通脚本不能直接调用；Bot 的 `register_project` 也不对 External MCP 开放。`kettu agents run` 会启动任务，不能用来代替注册。跟踪 [#3527 的本机脚本注册需求](https://github.com/KettuAI/Kettu/issues/3527#issuecomment-7935476119)，其中 `projects ensure` 是提案，不是现有命令。

- **能按路径查询时**：核实最低支持版本及主目录、共享关联目录和归档状态的解析规则。用官方返回的主目录构造链接，移除内部文件路径、解析和本地匹配逻辑。
- **能独立注册时**：只在明确未注册时请求添加，按 Kettu 的授权流程等待项目可导航后再跳转。取消、超时或已归档时停止，不启动 Agent、不发送消息。只有原生入口能在 IDE 调用时显示失败原因，才撤掉相应弹窗。

替换时同步更新 README 和 `test/kettu.test.js`。除下方交互验收外，复测共享目录、首次注册、重复点击、取消和超时，确认不会重复注册或跳到无关会话。

## 验证范围

自动测试覆盖配置优先级和错误、命令数量、XDG 路径、发布规则，以及不依赖 GUI 的帮助和版本。Rex 使用 fake binary 验证 CLI 交互、目录匹配和初始化等流程，不能据此证明真实 Rex GUI 或 Agent 恢复正常。CI 在 Linux 上用 `node --check` 校验 JXA 语法、vm 测试跑其逻辑；这些检查不证明 GUI 焦点或真实 Agent 的长期运行正常。

发布前使用隔离的测试目录和 Rex 测试分组进行交互验收。iTerm2 分别检查默认配置和指定 `[iterm].window_profile` 的情况，确认只有新建窗口使用指定 Profile，已有窗口的显示状态保持不变。

1. 原生 1～4 栏：顺序、cwd、命令执行、新建与复用。
2. 含空格和单引号的目录、软链接目录、不同父目录下的同名项目。
3. iTerm2 同目录的手动窗口和 Hotkey Window 不参与复用。并发启动两个项目应只创建一个托管窗口，各自使用独立标签。关闭首个标签后仍能复用其余标签。检查拖出标签不会接管其他窗口，并分别验证单面板和四分屏的焦点。
4. 配置更新不打断已有进程；初始化失败不重复发送命令。
5. Rex 1～4 栏的顺序、cwd、首次执行和复用。iTerm2 和 Rex 都要验证：焦点栏优先、无焦点看第一栏、其他栏兜底、同级多个 tab 命中时报错。Rex 的前台命令退出后应回到原 zsh。
6. Rex 在非 `alaunch` 的测试分组里也能复用项目；不同分组的多个 tab 在同一优先级命中时报错，不创建新 tab。完全未命中时新 tab 应建在 `alaunch`，并在该分组尚不存在的测试环境验证自动创建。
7. 从 IDEA 内置终端等实际入口测试 Rex 置前，确认键盘输入确实落在目标 pane。覆盖应用未启动、进程仍在但没有窗口、已有窗口在后台/最小化/其他 Space，以及多个原生窗口时切到正确标签；确认新开和复用都不会切换全屏；Remote Control 未开启或客户端选择不明确时给出错误。
8. 关闭唯一匹配的项目标签后再次运行只初始化一次；创建失败不重试；新建 tab 置前或初始化失败会被关闭，下次重新创建并初始化而非复用。验证冷启动（启动器拉起 Rex.app）时命令能投递。分别验证 PATH 中的 Rex CLI 和应用内 CLI 路径。
9. kettu 模式下分别验证主目录和唯一关联目录跳到同一项目。共享关联目录输出 `ambiguous`，未注册或归档输出 `unregistered`。失败时检查退出码为 1，提示不抢焦点，CLI 不等待提示消失。`default = "kettu"` 无需配置节。Kettu 未安装或状态文件缺失时报错。

涉及 Rex 恢复的改动还要实测：重启后第一次由 `alaunch` 打开已保存项目，核对工作区身份、原 tab ID、布局和初始化命令计数；错误 Server 占用本机 socket 时，确认拒绝且不新建标签。

验收报告区分 fake binary 自动测试、真实 Rex GUI/Agent 测试和机器 reboot 测试，并注明版本及未执行项。真实 Pi 恢复需核对 OSC 7577 和信任规则；关闭并重开应用的成功不代表机器 reboot 后恢复成功，也不据 Pi 的结果承诺 Codex 恢复。

不使用真实个人 Agent 作为自动测试进程，不关闭用户已有窗口。测试结束只清理本次明确创建的 tab 或分组；不自动修改个人配置、Rex 键位或信任设置。

## 发布 Homebrew 版本

本仓库兼作 Tap，仓库名和包名均为 `agent-launcher`，CLI 为 `alaunch`。**推送 `vX.Y.Z` tag 会自动验证、发布 GitHub Release，再更新默认分支的 Formula。** 普通分支提交与 PR 只运行 CI；不会发布。暂不发布预发行版本，`v0.2.0-beta` 或版本不匹配的 tag 会失败。

Homebrew 只安装正式归档，不从源码构建；本地调试使用 npx。`brew test` 验证已安装版本和基本帮助。

### 维护者操作

先提交功能与文档，再提升版本。将 `version` 替换为要发布的版本：

```sh
version=0.2.0
mise exec -- npm version "$version" --no-git-tag-version
mise exec -- npm run format:check
mise exec -- npm test

git add package.json package-lock.json
git commit -m "chore: 发布 $version"
git tag "v$version"
git push origin main
git push origin "v$version"
```

tag 必须指向准备发布的提交，且与该提交 `package.json` 的版本严格一致。`npm version` 同步更新锁文件；不要手改锁文件。不要手工修改 Formula 的 URL/SHA，也不用在本机上传 Release 资产。

GitHub Actions 的 **Release** 工作流全部成功后，默认分支会增加一条 `chore: 更新 Homebrew 至 ...` 提交。维护者使用 `git pull --ff-only` 同步这条提交，用户按 README 的 Homebrew 升级方式更新。

### 自动化顺序与权限

Release 为单个 job（ubuntu），一次搭环境后顺序执行，避免多 job 重复 checkout/mise/调度，归档只打包一次：

1. **校验与测试**：核对 tag/版本，执行格式、类型、测试，并用 `node --check` 校验 JXA 语法。
2. **打包**：`npm test` 已构建 dist，直接生成 `.tar.gz` 和 `.sha256`，解包到临时目录验证 CLI 版本、帮助、配置错误路径和必需资源。
3. **publish**：创建草稿 Release、上传资产并正式发布。
4. **formula**：发布成功后，通过 GitHub Contents API 更新默认分支的 Formula URL/SHA。按文件 SHA 做冲突检查，发生并发冲突时重新读取；已是更高版本时不降级，同版本不同 SHA 时拒绝覆盖。

工作流默认只有 `contents: read`；release job 获得 `contents: write`。使用仓库内置 `GITHUB_TOKEN`，不需要个人访问令牌。若以后为默认分支设置禁止机器人直写的保护规则，Formula 回写会失败，需要调整为 PR 审核流程；不会绕过保护规则。

Formula 更新在资产正式可下载后发生，避免 Tap 先指向尚未上传的文件。由 `GITHUB_TOKEN` 写回的 Formula 提交不依赖再次触发 CI来完成发布；核心产物已在前置步骤验证。

### 产物与本地排查

```sh
mise exec -- npm ci --ignore-scripts
mise exec -- npm run release
```

构建会清空 `dist/` 再编译，防止删除或改名的源码留下旧产物。打包只收录运行代码、JXA 脚本、示例、文档及 TOML 解析器及其许可证，不收录开发依赖。产物为 `.release/agent-launcher-<version>.tar.gz` 和同名 `.sha256`，归档顶层目录为 `agent-launcher-<version>/`；本地打包不会改动 Formula 或上传文件，也不能替换同版本的正式资产。

安装逻辑直接维护在 `Formula/agent-launcher.rb`，Formula class 为 `AgentLauncher`，安装的命令为 `alaunch`；如果修改了安装结构，仍需验证真实 Homebrew 安装及 `brew test`。归档检查不等于 Homebrew 安装验收，也不等于 GUI 验收。CI 与 Release 不启动真实 Agent。

### 失败、重试与回滚

- tag/版本或测试失败：不发布、不更新 Formula。修复代码后使用新的版本/tag，不移动已发布 tag。
- 网络临时失败：可在 Actions 页面重跑失败的 job。
- Release 已存在：重新下载原资产并校验，使用原 SHA 恢复后续步骤，不覆盖同版本资产。已完整上传的草稿可继续发布；草稿缺少资产或校验失败时停止，由维护者检查，不能把损坏资产当成成功发布。
- Formula 回写失败：已发布 Release 保留，用户仍使用旧 Formula；重跑 release job 即可，不需要重新打包。
- 旧 tag 重跑：可以保留对应 Release，但不会把 Formula 从新版本降回旧版本。
- 功能回滚：优先回退源码后发布更高的补丁版本。需要紧急恢复旧 Formula 时由维护者显式操作，不通过重跑旧工作流绕过防降级规则。

不要重新打包并覆盖已发布版本：gzip 元数据可能改变 SHA-256。正式资产、tag 和版本作为一个整体保留。

维护内容按职责更新：CLI/配置契约更新 README，开发与发布流程更新本文；不要将单次调试日志或历史测试数量追加为长期说明。
