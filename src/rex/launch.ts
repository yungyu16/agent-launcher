import { basename } from 'node:path';
import type { RexConfig } from '../config.ts';
import { createRexCli, id, list, type RexCli } from './cli.ts';
import { connectRexApp } from './app.ts';
import { withRexState, type RexProjectState, type RexState } from './state.ts';
import type { RexWindowControl } from './window.ts';

interface Options {
    binary?: string;
    windows?: RexWindowControl;
}

// Rex 自己恢复布局和进程。启动器先确认数据域，再复用或创建项目，最后才交给 GUI 展示。
export async function launchRex(project: string, config: RexConfig, options: Options = {}): Promise<number> {
    return withRexState(project, async (state) => {
        const cli = createRexCli(project, options.binary);
        const app = await connectRexApp(cli, config.client, options.windows);
        const target = locateTab(cli, state, config, project, app.hostId);
        app.showTab(target.sessionId, target.windowId);
        console.log(target.reused ? 'reused' : 'created');
        return 0;
    });
}

interface TabTarget {
    sessionId: string;
    windowId: string;
    reused: boolean;
}

function locateTab(cli: RexCli, state: RexState, config: RexConfig, project: string, hostId: string): TabTarget {
    if (state.previous) {
        return reuseTab(cli, state, state.previous, config.session, hostId);
    }

    const sessionId = findSession(cli, config.session);
    const created = createTab(cli, state, sessionId, config, project, hostId);
    return { ...created, reused: false };
}

function reuseTab(
    cli: RexCli,
    state: RexState,
    previous: RexProjectState,
    sessionLabel: string,
    hostId: string,
): TabTarget {
    if (previous.hostId && previous.hostId !== hostId) {
        throw new Error(`当前 Rex 使用的不是 ${state.file} 绑定的存档，不会创建项目标签或覆盖映射`);
    }
    if (previous.session !== sessionLabel) {
        throw new Error(
            `项目已绑定 Rex 分组 ${previous.session}，与当前配置 ${sessionLabel} 不一致；映射保持不变：${state.file}`,
        );
    }

    // 未找到不等于用户关闭了标签，也可能是 Rex 尚未恢复。只按原 ID 复用，不按同名认领。
    const sessions = listSessions(cli);
    if (!sessions.some(({ sessionId }) => sessionId === previous.sessionId) || !hasTab(cli, previous)) {
        throw new Error(
            `Rex 尚未找到原项目标签；不会重建或覆盖映射。先确认存档是否已恢复；若确定要新建，请备份移走 ${state.file} 后重试`,
        );
    }

    // 旧映射只有精确命中原标签，才能绑定到本次服务端确认的存档。
    if (!previous.hostId) state.save({ ...previous, hostId });
    return { sessionId: previous.sessionId, windowId: previous.windowId, reused: true };
}

function listSessions(cli: RexCli): { sessionId: string; label: unknown }[] {
    return list(cli.query(['ls']).sessions, 'ls').map((item) => ({
        sessionId: id(item.session_id, 'ls session'),
        label: item.label,
    }));
}

// 只有未绑定的新项目才用配置分组名查找。
function findSession(cli: RexCli, label: string): string | undefined {
    const sessions = listSessions(cli);
    const byLabel = sessions.filter((item) => {
        if (typeof item.label !== 'string') throw new Error('Rex ls 缺少有效分组标签');
        return item.label === label;
    });
    if (byLabel.length > 1) throw new Error(`存在多个名为 ${label} 的 Rex 分组，请更换 [rex].session 或整理重名分组`);
    return byLabel[0]?.sessionId;
}

// window ls 列的是 session 内的逻辑 tab；只有匹配旧 session 时才需要核对持久化 tab。
function hasTab(cli: RexCli, previous: RexProjectState): boolean {
    const result = cli.query(['window', 'ls', '-s', previous.sessionId]);
    if (id(result.session_id, 'window ls session') !== previous.sessionId)
        throw new Error('Rex window ls 返回了不同的 session');
    const windowIds = list(result.windows, 'window ls').map((item) => id(item.window_id, 'window ls window'));
    return windowIds.includes(previous.windowId);
}

// 单个请求创建完整布局。仅凭该请求返回的确定 ID 保存归属；超时或坏响应保留 pending，不重发。
function createTab(
    cli: RexCli,
    state: RexState,
    sessionId: string | undefined,
    config: RexConfig,
    project: string,
    hostId: string,
): { sessionId: string; windowId: string } {
    const window = { window_label: basename(project), layout: projectLayout(project, config.commands) };
    state.beginCreation(hostId, sessionId);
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
    state.save({ session: config.session, sessionId, windowId, hostId });
    return { sessionId, windowId };
}

type SplitDirection = 'horizontal' | 'vertical';
type Layout =
    | { block: { flavor: string; options: { cwd: string; shell: string; command: string[]; initial_input: string } } }
    | { split: { direction: SplitDirection; before: Layout; after: Layout; ratio: number } };

// 保留原有视觉布局：三个命令为左一右二，四个命令为上下两行，行内从左到右。
function projectLayout(project: string, commands: string[]): Layout {
    const [first, second, third, fourth] = commands.map((command): Layout => ({
        // 配置命令在交互 shell 中执行；Ctrl+C 中断前台任务后，shell 和 pane 都能继续使用。
        block: {
            flavor: 'com.superlogical.terminal.shell',
            options: { cwd: project, shell: 'none', command: ['/bin/zsh', '-il'], initial_input: `${command}\n` },
        },
    }));
    const split = (direction: SplitDirection, before: Layout, after: Layout): Layout => ({
        split: { direction, before, after, ratio: 0.5 },
    });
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
