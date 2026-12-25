import { basename } from 'node:path';
import type { RexConfig } from '../config.ts';
import { createRexCli, id, list, startupTimeout, type Json, type RexCli } from './cli.ts';
import { connectRexApp, waitForReady, type RexApp, type RexTabTarget } from './app.ts';
import type { RexWindowControl } from './window.ts';

interface Options {
    windows?: RexWindowControl;
}

interface RexSession {
    sessionId: string;
    label: string;
}

interface CreatedTab extends RexTabTarget {
    blockIds: string[];
}

const creationGroup = 'alaunch';

// 跟 iTerm 一样，每次直接查当前工作区；布局和进程由终端自己管理。
export async function launchRex(projectDir: string, config: RexConfig, options: Options = {}): Promise<number> {
    const cli = createRexCli(projectDir);
    const app = await connectRexApp(cli, config.client, options.windows);
    const sessions = listSessions(cli);
    const existing = findTab(cli, sessions, projectDir, app.hostId);
    const created = existing ? undefined : createTab(cli, sessions, projectDir, config.commands);
    const target = existing ?? created!;
    try {
        app.showTab(target);
        // 先让 App 接管并量好 pane，再启动命令；否则全屏程序在 80x24 下进备用屏后被 resize，App 会停在主屏。
        if (created) await startCommands(cli, app, created, projectDir, config.commands);
    } catch (error) {
        // 新建的 tab 置前或初始化失败就关掉它，避免下次按 cwd 复用到半初始化状态；下次运行重新创建。
        if (created) closeFailedTab(cli, created);
        throw error;
    }
    console.log(existing ? 'reused' : 'created');
    return 0;
}

// 尽力而为地关闭本次新建但初始化失败的 tab；关闭失败不掩盖原始错误。
function closeFailedTab(cli: RexCli, tab: CreatedTab): void {
    try {
        cli.call('session.close_window', { session_id: tab.sessionId, window_id: tab.windowId });
    } catch {
        // 忽略关闭失败，原始错误照常上报。
    }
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
function createTab(cli: RexCli, sessions: RexSession[], projectDir: string, commands: string[]): CreatedTab {
    const sessionId = findCreationGroup(sessions);
    const window = { window_label: basename(projectDir), layout: projectLayout(projectDir, commands.length) };
    if (sessionId === undefined) {
        const result = cli.call('session.create', { label: creationGroup, initial_windows: [window] });
        const windows = list(result.initial_windows, 'session.create initial_windows');
        if (windows.length !== 1) throw new Error('Rex session.create 未返回唯一初始标签');
        return {
            sessionId: id(result.session_id, 'session.create session'),
            windowId: id(windows[0].window_id, 'session.create window'),
            blockIds: blockIds(windows[0].block_ids, commands.length, 'session.create block_ids'),
        };
    }
    const result = cli.call('session.new_window', { session_id: sessionId, ...window, focus: false });
    return {
        sessionId,
        windowId: id(result.window_id, 'session.new_window'),
        blockIds: blockIds(result.block_ids, commands.length, 'session.new_window block_ids'),
    };
}

// Rex 按布局顺序返回 pane ID：每个 split 的 before 在 after 之前，与命令顺序一致。
function blockIds(value: unknown, expected: number, context: string): string[] {
    if (!Array.isArray(value)) throw new Error(`Rex ${context} 缺少有效列表`);
    const ids = value.map((item) => id(item, context));
    if (ids.length !== expected) throw new Error(`Rex ${context} 返回 ${ids.length} 个 pane，预期 ${expected} 个`);
    return ids;
}

type SplitDirection = 'horizontal' | 'vertical';
type Layout =
    | { block: { flavor: string; options: { cwd: string; shell: string; command: string[] } } }
    | { split: { direction: SplitDirection; before: Layout; after: Layout; ratio: number } };

// 保留原有视觉布局：三个命令为左一右二，四个命令为上下两行，行内从左到右。
// pane 只启动常驻 zsh；配置命令等 App 接管并量好尺寸后由 startCommands 送入。
function projectLayout(projectDir: string, panes: number): Layout {
    const pane: Layout = {
        // 配置命令在交互 shell 中执行；Ctrl+C 中断前台任务后，shell 和 pane 都能继续使用。
        block: {
            flavor: 'com.superlogical.terminal.shell',
            options: { cwd: projectDir, shell: 'none', command: ['/bin/zsh', '-il'] },
        },
    };
    const split = (direction: SplitDirection, before: Layout, after: Layout): Layout => ({
        split: { direction, before, after, ratio: 0.5 },
    });
    switch (panes) {
        case 1:
            return pane;
        case 2:
            return split('horizontal', pane, pane);
        case 3:
            return split('horizontal', pane, split('vertical', pane, pane));
        case 4:
            return split('vertical', split('horizontal', pane, pane), split('horizontal', pane, pane));
        default:
            throw new Error('[rex].commands 需要 1 至 4 个命令');
    }
}

// pane 已被 App 接管、App 请求的尺寸已生效，且 zsh 已接管前台（不再停在 login）。
// Rex 的 shell block 不带 size 时以 80x24 启动，全屏程序在此时进备用屏会被后来的 resize 打乱。
function paneReady(
    cli: RexCli,
    sessionId: string,
    blockId: string,
    projectDir: string,
    clientId: string,
    timeout: number,
): boolean {
    const startedAt = Date.now();
    const size = cli.callBlock('size', sessionId, blockId, timeout);
    if (size.owner !== clientId) return false;
    const desired = list(size.desired ?? [], 'block size desired');
    if (desired.length === 0) return false;
    const settled = desired.every((entry) => entry.columns === size.columns && entry.rows === size.rows);
    if (!settled) return false;
    const remaining = Math.max(1, timeout - (Date.now() - startedAt));
    const foreground = cli.callBlock('process', sessionId, blockId, remaining).foreground;
    if (foreground == null || typeof foreground !== 'object' || Array.isArray(foreground)) return false;
    const program = foreground as Json;
    return program.cwd === projectDir && program.name !== 'login';
}

// 逐个 pane 等就绪后再送命令；命令只发一次，超时不重发。
async function startCommands(
    cli: RexCli,
    app: RexApp,
    tab: CreatedTab,
    projectDir: string,
    commands: string[],
): Promise<void> {
    for (const [index, blockId] of tab.blockIds.entries()) {
        const deadline = Date.now() + startupTimeout;
        await waitForReady(
            deadline,
            `等待 Rex pane 接管就绪超时；命令 ${commands[index]} 未启动，重试将重新创建该标签`,
            () => {
                const remaining = Math.max(1, deadline - Date.now());
                return paneReady(cli, tab.sessionId, blockId, projectDir, app.clientId, remaining) ? true : undefined;
            },
        );
    }
    for (const [index, blockId] of tab.blockIds.entries()) {
        cli.writeBlock(tab.sessionId, blockId, `${commands[index]}\n`);
    }
}
