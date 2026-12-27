# agent-launcher

按项目目录打开或复用工作空间。一个命令提供三种模式：iTerm2 原生分屏、独立的 Rex 工作空间，以及 Kettu 项目会话跳转。

仅支持 macOS。使用 TypeScript 和 JXA（JavaScript for Automation）实现，CLI 名为 `alaunch`；不发布 npm 包。配置独立存放在 XDG 目录，不依赖个人 dotfiles 仓库。

## 安装

### 本地调试（不走 Homebrew）

在仓库根目录安装依赖后，用 Node.js 24 直接运行当前 checkout，不需要先编译：

```sh
git clone https://github.com/yungyu16/agent-launcher.git
cd agent-launcher
mise trust
mise install
mise exec -- npm ci --ignore-scripts
mise exec -- npx --offline alaunch --help
mise exec -- npx --offline alaunch rex /path/to/project
```

npx 从当前仓库的 `package.json` 找到 `alaunch`，在自己的缓存中为 `src/bin.ts` 建入口，不向项目的 `node_modules/.bin` 写软链。改完源码直接重跑。也可用 `mise exec -- npx --offline --yes . …` 显式指定当前包，或用 `mise exec -- node src/bin.ts …` 跳过 npx。

### Homebrew

源码和 Homebrew Formula 位于同一个仓库。Homebrew 用于安装正式版本；调试当前 checkout 使用上面的 npx 入口。首次添加 Tap 时显式指定仓库 URL：

```sh
brew tap yungyu16/agent-launcher https://github.com/yungyu16/agent-launcher.git
brew install yungyu16/agent-launcher/agent-launcher
```

运行前需确保当前 PATH 中有 **Node.js 24**，可由 nvm、mise 或其他方式管理；Formula 不强制安装 Node。发布归档已包含编译后的程序和 TOML 解析器，不需要 npm 和 TypeScript。

从 IDE、快捷键或 GUI 启动时，也需为该入口提供正确的 PATH；nvm 的 Shell 函数不会自动出现在 GUI 环境中。

iterm 模式另需安装 [iTerm2](https://iterm2.com/)。首次调用可能需要在 macOS 设置中允许终端控制 iTerm2。

Rex 模式需要安装 Rex.app 并开启 **Remote Control**，不依赖 iTerm2；macOS 和 Node.js 24 的要求仍然适用。置前时使用 Rex.app 自己的脚本接口。首次可能需要在 macOS 的“隐私与安全性 > 自动化”里允许调用终端或 IDE 控制 Rex；不使用 System Events，不需要辅助功能权限。启动器优先从 PATH 查找 `rex`，未找到时依次尝试 `/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex` 和 `~/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex`。分屏创建接口已在 Rex Server/CLI 1.0.1 验证。

kettu 模式需要安装 Kettu 0.1.86 或更新版本（会话/项目 Deep Link），不依赖 iTerm2 或 Rex；跳转行为见下文「Kettu 模式」。

安装包不自动安装任何 Agent，也不修改 Shell 启动文件、个人配置或 Rex 键位。

## 配置

公共包负责窗口、布局、会话管理及配置校验；个人配置决定运行哪些命令，必要时也可指定 Rex Mac 客户端；iTerm2 的 Profile 在应用内设置。包内不预置特定 Agent 或个人 Shell 环境，也不会在安装、升级时覆盖用户配置。

个人配置可由自己的 dotfiles 仓库维护，再软链到下述 XDG 路径。仓库位置不属于工具契约，也不需要为 dotfiles 增加专用代码。环境变量仅用于 XDG 目录及运行时 PATH，不再并行提供一套面板命令环境变量。

默认读取 `$XDG_CONFIG_HOME/alaunch.toml`。`XDG_CONFIG_HOME` 未设置或为空时使用 `~/.config/alaunch.toml`；相对路径会报错。

首次从当前源码复制示例（在仓库根目录执行，已有文件不会被覆盖）：

```sh
config_dir="${XDG_CONFIG_HOME:-$HOME/.config}"
mkdir -p "$config_dir"
if [ ! -e "$config_dir/alaunch.toml" ]; then
  cp examples/config.toml "$config_dir/alaunch.toml"
fi
```

然后编辑配置，例如：

```toml
# 未显式指定 iterm/rex/kettu 时使用；省略则为 iterm。
default = "iterm"

[iterm]
commands = ["exec -l zsh", "exec -l zsh"]
# window_profile = "Project Window"

[rex]
commands = ["exec -l zsh", "exec -l zsh"]
# 多个 Mac app client 同时连接时，明确指定 ID 或标签：
# client = "客户端ID或标签"
```

公共示例只启动普通 Shell。`exec -l zsh` 会启动登录 shell 并读取 `~/.zprofile`；如果不需要重复读取登录配置，可以去掉 `-l`。可按个人需求替换为命令、alias 或 Shell 函数；它们必须在对应 Shell 中可用。

| 配置项                   | 约束                                                                         |
| ------------------------ | ---------------------------------------------------------------------------- |
| `default`                | 命令行未指定模式时使用，只能是 `iterm`、`rex` 或 `kettu`。省略时为 `iterm`   |
| `[iterm].commands`       | 1～4 个非空命令，按数组顺序放置                                              |
| `[iterm].window_profile` | 可选的 iTerm2 Profile 名称，仅在启动器新建窗口时使用。省略时使用默认 Profile |
| `[rex].commands`         | 1～4 个非空命令，与 iterm 布局顺序一致                                       |
| `[rex].client`           | 可选的 Mac app client ID 或标签。多个 Mac app client 同时连接时必须明确选择  |

只使用一种模式时可省略其他节；kettu 模式没有配置项，`[kettu]` 节可省略。原生模式向 Profile 启动的交互 shell 发送命令；Rex 启动交互式登录 zsh，等 App 接管并量好 pane 后再将配置命令送入。在新建的 Rex pane 中，`Ctrl+C` 中断前台命令后可继续使用原 shell；退出 shell 或用 `exec` 替换它后再退出程序，仍会关闭 pane。配置命令会作为 shell 代码执行，请只使用可信配置。

配置不存在、TOML 无效或当前模式参数不合法时会在启动终端应用前报错。`--config` 指定替代配置文件。

如果只希望启动器新建的窗口全屏，在 iTerm2 中创建独立的 Profile，例如 `Project Window`，将其 [Window → Style](https://iterm2.com/documentation-preferences-profiles-window.html) 设为 `Full Screen`，再在 `[iterm]` 下设置 `window_profile = "Project Window"`。手动开窗仍使用原来的默认 Profile。复用窗口时保留当前的全屏状态。

## 使用

CLI 契约为 `alaunch [iterm|rex|kettu] [project]`，项目默认当前目录。未显式指定 `iterm` / `rex` / `kettu` 时使用配置的 `default`，未配置则使用 iTerm2。

```sh
alaunch
# default = "rex" 时这两条也走 Rex；要强制回 iTerm2 用下一条方式
alaunch /path/to/project
alaunch iterm /path/to/project
alaunch iterm --config /path/to/config.toml
alaunch rex /path/to/project
alaunch rex
alaunch kettu /path/to/project
alaunch --help
alaunch --version
```

若相对项目目录恰好名为 `iterm`、`rex` 或 `kettu`，使用 `./` 前缀区分。

项目目录不存在或不是目录时会报错。软链接会规范化为真实目录。

| iterm / Rex 命令数 | 布局和顺序             |
| ------------------ | ---------------------- |
| 1                  | 单面板                 |
| 2                  | 左、右                 |
| 3                  | 左、右上、右下         |
| 4                  | 左上、右上、左下、右下 |

已有项目 tab 直接激活，不重建布局、不重启命令。修改配置只影响新建布局。输出 `created` / `reused` 表示 tab 的处理结果，不代表面板内的应用已经完成启动；应用报错需在对应终端查看。

### Kettu 模式

kettu 模式不启动终端，而是跳转 Kettu 桌面端的项目会话：

- 请传入 Kettu 项目的**主目录**。启动器暂时只读 Kettu 内部登记文件（`~/Library/Application Support/Kettu/state/projects.json`），用真实路径精确匹配主目录。仅作为关联目录添加的仓库会被判为未注册；此时请改用所属项目的主目录。
- 项目已注册且未归档：发送只读 `kettu://project?path=<项目路径>` Deep Link。`opened` 表示 macOS 接受了链接，不保证窗口已切换。会话由 Kettu 选择：以 0.1.90 为例，打开符合条件的会话中最近**更新**的一条，而非最近**查看**的一条；没有可用会话时显示空白新建页。
- 项目未注册或已归档：不激活 Kettu，输出 `unregistered` 并以退出码 1 结束。提示框会显示目录和添加或恢复步骤，启动器不自动注册项目、不代写 Kettu 状态。
- 为方便在隐藏控制台的 IDE 外部工具中排查，以上两种情况、无法读取项目列表或打开链接失败时均显示 macOS 提示框（15 秒后自动关闭），并将原因写入 stderr。
- 会话、进程和恢复由 Kettu 管理；启动器不保存项目到会话的映射，每次调用都重新定位。

项目预检是临时方案，Kettu 升级后内部文件的位置或格式可能变化。原生支持进展和替换条件见[维护说明](CONTRIBUTING.md#kettu-项目预检的替换条件)。

## 会话与运行边界

iterm 与 rex 都在各自的查找范围内按 pane 的当前工作目录匹配项目，不保存项目到 tab 的映射。先查每个 tab 最后获得焦点的 pane（无焦点时查第一栏）。这一轮没有命中，再查其他 pane。命中时切到对应 tab 和 pane。同一优先级命中多个 tab 时会报错，不猜也不新建。

- **iTerm2** 只托管一个普通窗口。首次调用会新建专用窗口，即使手动窗口、Hotkey Window 或旧版未标记窗口中已打开同一目录，也不会接管。后续只在托管窗口中查找项目，未命中时在该窗口新增标签。新增标签和分屏使用默认 Profile。
- **Rex** 跨本机工作区的所有分组查找，只匹配本机终端 pane。完全未命中才在 `alaunch` 分组新建 tab；分组不存在时一并创建。已有分组（包括 `Projects`）不会被改名或迁移。Rex.app 负责启动 Server，`alaunch` 用 Rex 自己的身份记录确认当前工作区；CLI 不另开 Server。
- **Kettu** 按项目登记匹配，不查找终端 pane；命中已注册且未归档的项目即发送 Deep Link，未注册或已归档时提示并退出，不创建或修改 Kettu 项目与会话。
- 改 tab 名不影响复用；所有 pane 的工作目录都离开项目后，启动器就不再把该 tab 当作项目标签。关闭 tab 后，只有找不到其他匹配时才会新建。一次调用只发一次创建请求，不自动重试。
- Rex 初建时先开交互式登录 zsh，再运行配置命令：新建 pane 不带初始输入，等 Rex.app 接管终端、尺寸生效且 zsh 接管前台后才写入命令，避免全屏程序在默认 80x24 下进入备用屏后被 resize 打乱。停止前台命令会回到 shell；退出 shell 才结束 pane。`alaunch` 不改变窗口的全屏状态。首次打开会等待 Rex.app 就绪并接管 pane（冷启动预算更宽）；新建的 tab 若置前或初始化失败会被关闭，下次运行重新创建并初始化，不会复用到半初始化状态。

### iTerm2 窗口归属

`alaunch` 跳过 Hotkey Window，在自己创建的每个 pane 上用 [iTerm2 用户变量](https://iterm2.com/documentation-scripting.html) `user.alaunchWindowId` 记录所属窗口的 ID。只要还有一个标记与当前窗口 ID 相符的 pane，关闭首个标签或切换焦点都不影响复用。把标签拖到其他窗口不会把托管关系带过去。

关闭或移走最后一个带有效标记的 pane 后，下次调用会新建专用窗口。若同时发现多个有效托管窗口，启动器会报错并停止。同一用户的 iTerm2 启动请求通过文件锁串行执行，锁文件不保存窗口或项目信息。

### 会话恢复

布局、进程和 Agent 对话的恢复由终端和 Agent 负责，`alaunch` 不管理。Rex 的 Pi 恢复取决于 OSC 7577 上报与信任规则，不能以 Pi 的结果推断其他 Agent 的对话恢复。

如需接近 iTerm2 的 Tab 切换习惯，可自行将 Rex 的 `client.tab.next`、`client.tab.previous` 动作绑定到习惯的快捷键；字体也由 Rex 自身配置。启动器不代为修改这些设置。

## 升级与卸载

```sh
brew update
brew upgrade yungyu16/agent-launcher/agent-launcher
brew uninstall agent-launcher
```

升级和卸载不修改个人配置或终端状态。

维护者推送与版本号一致的 `vX.Y.Z` tag 后，GitHub Actions 自动验证、发布 Release 并更新 Homebrew Formula。开发、测试、交互验收和发布流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。本项目采用 [MIT License](LICENSE)，归档内 TOML 解析器保留自身许可证。
