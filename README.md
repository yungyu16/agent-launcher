# agent-launcher

按项目目录打开或复用终端工作空间。一个命令提供两种模式：iTerm2 原生分屏和独立的 Rex 工作空间。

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

iterm 模式另需安装 [iTerm2](https://iterm2.com/)，新建窗口或标签时使用 iTerm2 应用设置里的默认 Profile。首次调用可能需要在 macOS 设置中允许终端控制 iTerm2。

Rex 模式需要安装 Rex.app 并开启 **Remote Control**，不依赖 iTerm2；macOS 和 Node.js 24 的要求仍然适用。置前时使用 Rex.app 自己的脚本接口。首次可能需要在 macOS 的“隐私与安全性 > 自动化”里允许调用终端或 IDE 控制 Rex；不使用 System Events，不需要辅助功能权限。启动器优先从 PATH 查找 `rex`，未找到时依次尝试 `/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex` 和 `~/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex`。分屏创建接口已在 Rex Server/CLI 1.0.1 验证。

安装包不自动安装任何 Agent，也不修改 Shell 启动文件、个人配置或 Rex 键位。

## 配置

公共包负责窗口、布局、会话管理及配置校验；个人配置负责运行哪些命令、选择 Rex session/client；iTerm2 的 Profile 在应用内设置。包内不预置特定 Agent 或个人 Shell 环境，也不会在安装、升级时覆盖用户配置。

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
# 未显式指定 iterm/rex 时使用；省略则为 iterm。
default = "iterm"

[iterm]
commands = ["exec -l zsh", "exec -l zsh"]

[rex]
commands = ["exec -l zsh", "exec -l zsh"]
session = "Projects"
# 多个 Mac app client 同时连接时，明确指定 ID 或标签：
# client = "客户端ID或标签"
```

公共示例只启动普通 Shell。`exec -l zsh` 会启动登录 shell 并读取 `~/.zprofile`；如果不需要重复读取登录配置，可以去掉 `-l`。可按个人需求替换为命令、alias 或 Shell 函数；它们必须在对应 Shell 中可用。

| 配置项             | 约束                                                                               |
| ------------------ | ---------------------------------------------------------------------------------- |
| `default`          | 命令行未指定模式时使用，只能是 `iterm` 或 `rex`；省略时为 `iterm`                  |
| `[iterm].commands` | 1～4 个非空命令，按数组顺序放置                                                    |
| `[rex].commands`   | 1～4 个非空命令，与 iterm 布局顺序一致                                             |
| `[rex].session`    | 非空 session 名称；省略时为 `Projects`                                             |
| `[rex].client`     | 可选的 Mac app client ID 或标签；多个 Mac app client 同时连接时必须明确选择        |

只使用一种模式时可省略其他节。原生模式向 Profile 启动的交互 shell 发送命令；Rex 启动交互式登录 zsh，再将配置命令作为初始输入。在新建的 Rex pane 中，`Ctrl+C` 中断前台命令后可继续使用原 shell；退出 shell 或用 `exec` 替换它后再退出程序，仍会关闭 pane。配置命令会作为 shell 代码执行，请只使用可信配置。

配置不存在、TOML 无效或当前模式参数不合法时会在启动终端应用前报错。`--config` 指定替代配置文件。

## 使用

CLI 契约为 `alaunch [iterm|rex] [project]`，项目默认当前目录。未显式指定 `iterm` / `rex` 时使用配置的 `default`，未配置则使用 iTerm2。

```sh
alaunch
# default = "rex" 时这两条也走 Rex；要强制回 iTerm2 用下一条方式
alaunch /path/to/project
alaunch iterm /path/to/project
alaunch iterm --config /path/to/config.toml
alaunch rex /path/to/project
alaunch rex
alaunch --help
alaunch --version
```

若相对项目目录恰好名为 `iterm` 或 `rex`，使用 `./` 前缀区分。

项目目录不存在或不是目录时会报错。软链接会规范化为真实目录。

| iterm / Rex 命令数 | 布局和顺序             |
| ------------------ | ---------------------- |
| 1                  | 单面板                 |
| 2                  | 左、右                 |
| 3                  | 左、右上、右下         |
| 4                  | 左上、右上、左下、右下 |

已有项目 tab 直接激活，不重建布局、不重启命令。修改配置只影响新建布局。输出 `created` / `reused` 表示 tab 的处理结果，不代表面板内的应用已经完成启动；应用报错需在对应终端查看。

## 会话与运行边界

- **原生模式**：在 iTerm2 的窗口中按各标签当前 pane 的 `session.path` 查找项目。未找到时在已有窗口中创建标签；没有窗口时使用新窗口自带的第一个标签。面板内部切换目录可能影响复用；关闭 tab 后不负责恢复进程。
- 两种模式分别管理各自应用中的 tab，不互相接管。
- **Rex 模式**：在配置指定的固定 session 中，每个真实项目目录对应一个 window（在 Mac app 中显示为 tab）。启动器持久记录 session/window ID，tab 改名和面板内 `cd` 不影响复用。用户可自由拆分、关闭或调整 pane；再次启动不会还原布局。找不到已绑定的 tab 时保留映射，不会自动用默认布局覆盖。
- Rex.app 负责启动本机 Server；`alaunch` 启动应用时不会传递调用终端的 Rex/XDG 目录覆盖，查询用的 Rex CLI 也不允许自动启动 Server。确认存档并且项目无映射后，才一次提交完整分屏及 `commands`。已创建的标签不重新发送命令；创建结果不明时保留 pending。
- Rex 没有 macOS 窗口时才请求开窗（即使 Rex.app 进程还在）。先让 Rex.app 显示目标分组并置前，再用所选 Mac app client 的 `session.select` 选中具体项目标签。本次新开的首个窗口才进入全屏；已经有窗口时，新建或复用项目标签都不改变其全屏状态。置前或首窗全屏失败时会明确报错，已保存的映射仍可复用。多个 Mac app client 同时在线时，用 `[rex].client` 明确选择；等待重连的旧连接不会被选中。启动器不自动修改 Remote Control、键位或其他 Rex 配置。

### Rex 状态与恢复边界

Rex 项目元数据统一保存在 `$XDG_STATE_HOME/alaunch/`，未设置 `XDG_STATE_HOME` 时使用 `~/.local/state/alaunch/`。每个真实项目路径对应一个平铺的 JSON 文件；文件名对真实路径进行百分号编码，内容同时保留原始路径以校验归属。文件顶层的 `rex` 对象保存配置中的分组名、Rex 存档身份以及 session/tab ID。软链接会解析为同一真实路径，因此复用同一份 JSON。

如果存档不匹配、配置分组变化，或原 tab 尚未找到，启动器保持映射不变。先确认 Rex 是否加载了原存档；只有确认旧 tab 不再需要、确实要重新初始化时，才把报错中对应的映射文件移到备份位置，再重试。不要清空整个状态目录。

同一状态目录使用全局 `launch.lock` 目录串行保护首次创建，避免并发启动重复创建 tab。异常退出后若锁遗留，先确认没有启动器进程仍在运行，再手工删除该锁目录；不要在启动器运行时删除锁。

Rex 创建请求在发送前会留下 `.json.pending` 标记，成功保存标签映射后移除。若创建超时或返回值无法确认，后续调用会停止，避免重复创建标签或启动命令。请先在 Rex 检查实际结果：如果标签已创建且要保留，补回正确映射后删除对应的 pending 标记；如果要重试，先确认没有遗留标签（或关闭本次产生的标签），再删除标记。保存映射后若只在置前阶段失败，下次会复用已创建的标签。

映射只负责定位 Rex 工作空间，不保存 Agent 对话或进程。Pi 的恢复由 Rex 的 OSC 7577 上报机制和信任规则负责，Pi 1.8 已支持；是否恢复仍取决于 Rex/Pi 的配置和运行状态。Rex 官方恢复文档目前仍将 Codex 列为未上报恢复信息，不能据此承诺 Codex 对话恢复。真实应用退出后的恢复与机器重启后的恢复须分别验证。

如需接近 iTerm2 的 Tab 切换习惯，可自行将 Rex 的 `client.tab.next`、`client.tab.previous` 动作绑定到习惯的快捷键；字体也由 Rex 自身配置。启动器不代为修改这些设置。

## 升级与卸载

```sh
brew update
brew upgrade yungyu16/agent-launcher/agent-launcher
brew uninstall agent-launcher
```

升级和卸载不修改 XDG 配置或 Rex 状态映射。

维护者推送与版本号一致的 `vX.Y.Z` tag 后，GitHub Actions 自动验证、发布 Release 并更新 Homebrew Formula。开发、测试、交互验收和发布流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。本项目采用 [MIT License](LICENSE)，归档内 TOML 解析器保留自身许可证。
