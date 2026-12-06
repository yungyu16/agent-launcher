import { basename } from 'node:path';
import type { RexConfig } from '../config.ts';
import { createRexCli, id, list, type Json, type RexCli } from './cli.ts';
import { connectRexApp, type RexTabTarget } from './app.ts';
import type { RexWindowControl } from './window.ts';

interface Options {
    windows?: RexWindowControl;
}

interface RexSession {
    sessionId: string;
    label: string;
}

const creationGroup = 'alaunch';

// 跟 iTerm 一样，每次直接查当前工作区；布局和进程由终端自己管理。
export async function launchRex(projectDir: string, config: RexConfig, options: Options = {}): Promise<number> {
    const cli = createRexCli(projectDir);
    const app = await connectRexApp(cli, config.client, options.windows);
    const sessions = listSessions(cli);
    const existing = findTab(cli, sessions, projectDir, app.hostId);
    const target = existing ?? createTab(cli, sessions, projectDir, config.commands);
    app.showTab(target);
    console.log(existing ? 'reused' : 'created');
    return 0;
}

function listSessions(cli: RexCli): RexSession[] {
    return list(cli.query(['ls']).sessions, 'ls').map((item) => {
        if (typeof item.label !== 'string') throw new Error('Rex ls 缺少有效分组标签');
        return { sessionId: id(item.session_id, 'ls session'), label: item.label };
    });
}

// 分组名只决定新标签放在哪，不限制复用的查找范围。
function findCreationGroup(sessions: RexSession[]): string | undefined {
    const matches = sessions.filter((session) => session.label === creationGroup);
    if (matches.length > 1) throw new Error(`存在多个名为 ${creationGroup} 的 Rex 分组，无法定位新标签的存放位置`);
    return matches[0]?.sessionId;
}

function readTabs(cli: RexCli, sessionId: string, hostId: string) {
    const view = cli.call('session.view', { session_id: sessionId });
    if (id(view.session_id, 'session.view session') !== sessionId) {
        throw new Error('Rex session.view 返回了不同的分组');
    }

    return list(view.windows ?? [], 'session.view windows').map((window) => {
        const windowId = id(window.window_id, 'window');
        // Rex 按层和布局顺序列出 pane；没有焦点的 tab 取布局里的第一个。
        const blocks = list(window.layers ?? [], 'window layers')
            .flatMap((layer) => list(layer.blocks ?? [], 'layer blocks'))
            .map((block) => ({
                blockId: id(block.block_id, 'pane'),
                creatorName: block.creator_name,
                hostId: block.host_id,
            }));
        const focusedId = blocks.find((block) => block.blockId === window.focused_block_id)?.blockId;
        const preferredId = focusedId ?? blocks[0]?.blockId;
        const local = blocks.filter(
            (block) => block.creatorName === 'com.superlogical.terminal' && block.hostId === hostId,
        );
        const priority = local.filter((block) => block.blockId === preferredId).map((block) => block.blockId);
        const remaining = local.filter((block) => block.blockId !== preferredId).map((block) => block.blockId);
        return { sessionId, windowId, focusedId, priority, remaining };
    });
}

function paneIsInProject(cli: RexCli, sessionId: string, blockId: string, projectDir: string): boolean {
    const info = cli.callBlock('process', sessionId, blockId);
    const foreground = info.foreground;
    if (foreground == null) return false;
    if (typeof foreground !== 'object' || Array.isArray(foreground)) {
        throw new Error('Rex 返回了无效的 pane 前台进程信息');
    }
    return (foreground as Json).cwd === projectDir;
}

function findTab(cli: RexCli, sessions: RexSession[], projectDir: string, hostId: string): RexTabTarget | undefined {
    const tabs = sessions.flatMap(({ sessionId }) => readTabs(cli, sessionId, hostId));
    // 跨所有本机分组先比较优先 pane，全部未命中才去比其他栏。
    for (const tier of ['priority', 'remaining'] as const) {
        let match: RexTabTarget | undefined;
        for (const tab of tabs) {
            const blockId = tab[tier].find((paneId) => paneIsInProject(cli, tab.sessionId, paneId, projectDir));
            if (!blockId) continue;
            if (match) throw new Error('找到多个匹配该项目目录的 Rex 标签，请先整理重复标签');
            match = {
                sessionId: tab.sessionId,
                windowId: tab.windowId,
                focusBlockId: blockId === tab.focusedId ? undefined : blockId,
            };
        }
        if (match) return match;
    }
}

// 一次提交整个布局。失败时不重发创建，下次运行重新查 Rex。
function createTab(cli: RexCli, sessions: RexSession[], projectDir: string, commands: string[]): RexTabTarget {
    const sessionId = findCreationGroup(sessions);
    const window = { window_label: basename(projectDir), layout: projectLayout(projectDir, commands) };
    if (sessionId === undefined) {
        const result = cli.call('session.create', { label: creationGroup, initial_windows: [window] });
        const windows = list(result.initial_windows, 'session.create initial_windows');
        if (windows.length !== 1) throw new Error('Rex session.create 未返回唯一初始标签');
        return {
            sessionId: id(result.session_id, 'session.create session'),
            windowId: id(windows[0].window_id, 'session.create window'),
        };
    }
    const result = cli.call('session.new_window', { session_id: sessionId, ...window, focus: false });
    return { sessionId, windowId: id(result.window_id, 'session.new_window') };
}

type SplitDirection = 'horizontal' | 'vertical';
type Layout =
    | { block: { flavor: string; options: { cwd: string; shell: string; command: string[]; initial_input: string } } }
    | { split: { direction: SplitDirection; before: Layout; after: Layout; ratio: number } };

// 保留原有视觉布局：三个命令为左一右二，四个命令为上下两行，行内从左到右。
function projectLayout(projectDir: string, commands: string[]): Layout {
    const [first, second, third, fourth] = commands.map((command): Layout => ({
        // 配置命令在交互 shell 中执行；Ctrl+C 中断前台任务后，shell 和 pane 都能继续使用。
        block: {
            flavor: 'com.superlogical.terminal.shell',
            options: { cwd: projectDir, shell: 'none', command: ['/bin/zsh', '-il'], initial_input: `${command}\n` },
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
