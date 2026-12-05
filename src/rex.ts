import { realpathSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import type { RexConfig } from './config.ts';
import { createRexCli, id, list, type RexCli } from './rex-api.ts';
import { connectRexApp, type RexWindowControl } from './rex-app.ts';
import { withRexState, type RexProjectState, type RexState } from './rex-state.ts';

interface Options {
    binary?: string;
    windows?: RexWindowControl;
}

// Rex 管理布局和进程恢复；这里仅记住项目归属，不从 pane 当前 cwd 猜测 tab 身份。
// 流程：连接 app → 定位项目 tab（复用或新建）→ 选中并置前。
export async function launchRex(project: string, config: RexConfig, options: Options = {}): Promise<number> {
    project = realpathSync(project);
    if (!statSync(project).isDirectory()) throw new Error('项目路径必须是目录');
    return withRexState(project, config.session, async (state) => {
        const cli = createRexCli(project, options.binary);
        cli.execute(['version']);
        const app = await connectRexApp(cli, config.client, options.windows);
        const target = locateTab(cli, state, config, project);
        app.selectWindow(target.sessionId, target.windowId);
        console.log(target.reused ? 'reused' : 'created');
        return 0;
    });
}

interface TabTarget {
    sessionId: string;
    windowId: string;
    reused: boolean;
}

function locateTab(cli: RexCli, state: RexState, config: RexConfig, project: string): TabTarget {
    const { previous } = state;
    const sessionId = resolveSession(cli, previous, config.session);
    if (previous && previous.sessionId === sessionId && hasWindow(cli, previous)) {
        return { sessionId, windowId: previous.windowId, reused: true };
    }
    return { ...createTab(cli, state, sessionId, config, project), reused: false };
}

// 先按持久化 sessionId 定位分组，再回退到配置名称；重名分组必须由用户整理，不猜测。
function resolveSession(cli: RexCli, previous: RexProjectState | undefined, label: string): string | undefined {
    const sessions = list(cli.query(['ls']).sessions, 'ls').map((item) => ({ sessionId: id(item.session_id, 'ls session'), label: item.label }));
    if (previous && sessions.some((item) => item.sessionId === previous.sessionId)) return previous.sessionId;
    const byLabel = sessions.filter((item) => {
        if (typeof item.label !== 'string') throw new Error('Rex ls 缺少有效分组标签');
        return item.label === label;
    });
    if (byLabel.length > 1) throw new Error(`存在多个名为 ${label} 的 Rex 分组，请更换 [rex].session 或整理重名分组`);
    return byLabel[0]?.sessionId;
}

// window ls 列的是 session 内的逻辑 tab；只有匹配旧 session 时才需要核对持久化 tab。
function hasWindow(cli: RexCli, previous: RexProjectState): boolean {
    const result = cli.query(['window', 'ls', '-s', previous.sessionId]);
    if (id(result.session_id, 'window ls session') !== previous.sessionId) throw new Error('Rex window ls 返回了不同的 session');
    const windowIds = list(result.windows, 'window ls').map((item) => id(item.window_id, 'window ls window'));
    return windowIds.includes(previous.windowId);
}

// 单个请求创建完整布局。仅凭该请求返回的确定 ID 保存归属；超时或坏响应保留 pending，不重发。
function createTab(cli: RexCli, state: RexState, sessionId: string | undefined, config: RexConfig, project: string): { sessionId: string; windowId: string } {
    const window = { window_label: basename(project), layout: projectLayout(project, config.commands) };
    state.beginCreation(sessionId);
    let windowId: string;
    if (sessionId === undefined) {
        const result = cli.call('session.create', { label: config.session, initial_windows: [window] });
        sessionId = id(result.session_id, 'session.create session');
        const windows = list(result.initial_windows, 'session.create initial_windows');
        if (windows.length !== 1) throw new Error('Rex session.create 未返回唯一初始 window');
        windowId = id(windows[0].window_id, 'session.create window');
    } else {
        const result = cli.call('session.new_window', { session_id: sessionId, ...window, focus: false });
        windowId = id(result.window_id, 'session.new_window');
    }
    state.save(sessionId, windowId);
    return { sessionId, windowId };
}

type SplitDirection = 'horizontal' | 'vertical';
type Layout = { block: { flavor: string; options: { cwd: string; shell: string; command: string[]; initial_input: string } } } | { split: { direction: SplitDirection; before: Layout; after: Layout; ratio: number } };

// 保留原有视觉布局：三个命令为左一右二，四个命令为上下两行，行内从左到右。
function projectLayout(project: string, commands: string[]): Layout {
    const [first, second, third, fourth] = commands.map((command): Layout => ({
        // 配置命令在交互 shell 中执行；Ctrl+C 中断前台任务后，shell 和 pane 都能继续使用。
        block: { flavor: 'com.superlogical.terminal.shell', options: { cwd: project, shell: 'none', command: ['/bin/zsh', '-il'], initial_input: `${command}\n` } },
    }));
    const split = (direction: SplitDirection, before: Layout, after: Layout): Layout => ({ split: { direction, before, after, ratio: 0.5 } });
    switch (commands.length) {
        case 1:
            return first;
        case 2:
            return split('horizontal', first, second);
        case 3:
            return split('horizontal', first, split('vertical', second, third));
        case 4:
            return split('vertical', split('horizontal', first, second), split('horizontal', third, fourth));
        default:
            throw new Error('[rex].commands 需要 1 至 4 个命令');
    }
}
