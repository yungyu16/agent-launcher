import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import {
    id,
    type Json,
    list,
    requestTimeout,
    type RexCli,
    RexRequestTimeoutError,
    RexServerUnavailableError,
} from './cli.ts';
import { macRexWindow, type RexWindowControl } from './window.ts';

export interface RexTabTarget {
    sessionId: string;
    windowId: string;
    focusBlockId?: string;
}

export interface RexApp {
    hostId: string;
    clientId: string;
    showTab(target: RexTabTarget): void;
}

// 只有启动探测允许等待和重试；选标签和创建布局不经过这里。
export async function waitForReady<T>(
    deadline: number,
    timeoutMessage: string,
    probe: (remaining: number) => T | undefined,
): Promise<T> {
    while (true) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error(timeoutMessage);
        try {
            const result = probe(remaining);
            if (result !== undefined) return result;
        } catch (error) {
            if (error instanceof RexRequestTimeoutError) {
                throw new Error(timeoutMessage, { cause: error });
            }
            throw error;
        }

        const pause = Math.min(100, deadline - Date.now());
        if (pause > 0) await setTimeout(pause);
    }
}

function readServerIdentity(cli: RexCli, timeout: number): string | undefined {
    let status: Json;
    try {
        status = cli.call('server.status', {}, timeout);
    } catch (error) {
        // App 启动后 socket 可能尚未就绪；不要把权限错误或坏响应当作服务还未启动。
        if (error instanceof RexServerUnavailableError) return undefined;
        throw error;
    }

    // CLI 自动拉起的服务可能占据同一个 socket，但使用另一套存档。
    if (status.exit_empty === true) {
        throw new Error(
            '当前 Rex 服务是 CLI 临时服务（exit_empty=true）。为避免覆盖 Rex.app 工作区，启动器不会继续；请先恢复 Rex.app 管理的服务后重试',
        );
    }
    if (status.exit_empty !== false) {
        throw new Error('Rex server.status 缺少有效的 exit_empty，无法确认服务类型');
    }
    const hostId = id(status.host_id, 'server.status host_id');
    // 同一个 socket 可以被另一套 Rex 工作区使用。拿后台报告的身份和 Mac App 自己的身份比，不写启动器状态。
    const identityFile = join(homedir(), 'Library/Application Support/rex/host-id');
    let appHostId: string;
    try {
        appHostId = readFileSync(identityFile, 'utf8').trim();
    } catch (error) {
        throw new Error('无法确认 Rex.app 的本机工作区，请先在 Rex 中检查', { cause: error });
    }
    if (hostId !== appHostId) {
        throw new Error('当前 Rex 没有打开 Mac App 的本机工作区，未查找或新建项目标签');
    }
    return hostId;
}

function findLocalClient(cli: RexCli, timeout: number, selectedClient?: string): string | undefined {
    const result = cli.query(['client', 'ls'], timeout);
    const matches = list(result.clients, 'client ls').filter((item) => {
        if (!item.info || typeof item.info !== 'object' || Array.isArray(item.info)) return false;
        const info = item.info as Json;
        const principal = item.principal as Json | undefined;
        if (info.kind !== 'app' || info.platform !== 'macos' || principal?.transport !== 'unix') return false;
        // Rex 为重连保留断开的记录；它们不能执行 App 动作，也不算重名客户端。
        if (item.connection_state === 'lost') return false;
        return !selectedClient || item.client_id === selectedClient || info.label === selectedClient;
    });
    if (matches.length > 1) {
        throw new Error('找到多个已连接的 Rex Mac 客户端，请用 [rex].client 指定唯一客户端 ID 或标签');
    }
    return matches.length ? id(matches[0].client_id, 'client') : undefined;
}

export async function connectRexApp(cli: RexCli, selectedClient?: string, windows = macRexWindow): Promise<RexApp> {
    windows.openIfNeeded();
    // 服务端和客户端属于同一次启动，共用一份等待预算。
    const deadline = Date.now() + requestTimeout;
    const hostId = await waitForReady(
        deadline,
        '等待 Rex.app 的 Server 就绪超时，请检查 Rex.app 是否正常启动',
        (remaining) => readServerIdentity(cli, remaining),
    );
    const client = await waitForReady(
        deadline,
        selectedClient
            ? `等待指定的 Rex Mac 客户端 ${selectedClient} 连接超时，请确认客户端仍在线`
            : '未找到已连接的 Rex Mac 客户端，请确认 Rex.app 已打开并开启 Remote Control',
        (remaining) => findLocalClient(cli, remaining, selectedClient),
    );

    return {
        hostId,
        clientId: client,
        showTab({ sessionId, windowId, focusBlockId }): void {
            let windowState: 'fullscreen' | 'windowed';
            try {
                windowState = windows.showSession(sessionId);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                const detail = /\(-174[34]\)/.test(message)
                    ? '请在“系统设置 > 隐私与安全性 > 自动化”里允许调用终端控制 Rex，不需要辅助功能权限'
                    : message;
                throw new Error(`Rex 项目标签已就绪，但无法显示目标分组：${detail}`, { cause: error });
            }
            // 与 iTerm 一样先显示目标的 GUI 容器，再选中具体标签。
            cli.execute([
                'do',
                '-C',
                client,
                'session.select',
                '--args',
                JSON.stringify({ session_id: sessionId, window_id: windowId }),
            ]);
            if (focusBlockId) {
                cli.call('session.focus_block', { session_id: sessionId, block_id: focusBlockId });
            }
            // 每次置前后确保窗口全屏：已全屏则不动，避免 toggle 反而退出全屏。
            if (windowState === 'windowed') {
                try {
                    cli.execute(['do', '-C', client, 'client.window.fullscreen.toggle']);
                    windows.waitForFullscreen(sessionId);
                } catch (error) {
                    throw new Error(
                        `Rex 项目标签已选中，但窗口未进入全屏：${error instanceof Error ? error.message : String(error)}`,
                        { cause: error },
                    );
                }
            }
        },
    };
}
