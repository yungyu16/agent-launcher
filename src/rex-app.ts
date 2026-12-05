import { spawnSync } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { join } from 'node:path';
import { packageRoot } from './paths.ts';
import { id, type Json, list, requestTimeout, type RexCli } from './rex-api.ts';

export interface RexApp {
    selectWindow(sessionId: string, windowId: string): void;
}

export interface RexWindowControl {
    openIfNeeded(): boolean; // 本次是否因没有原生窗口而请求开窗
    showSession(sessionId: string): boolean; // 显示目标分组后窗口是否已经全屏
    waitForFullscreen(sessionId: string): void;
}

const bundleId = 'com.superlogical.rex';

function runMacCommand(program: string, args: string[], timeout = requestTimeout): string {
    const result = spawnSync(program, args, { encoding: 'utf8', timeout, killSignal: 'SIGKILL' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(result.stderr.trim() || `${program} 退出：${result.status}`);
    return result.stdout.trim();
}

function runWindowScript(action: 'has-window' | 'show-session' | 'wait-front' | 'wait-fullscreen', ...args: string[]): string {
    // 第一次显示分组时，macOS 可能需要等用户确认允许调用方控制 Rex。
    const timeout = action === 'show-session' ? 30_000 : requestTimeout;
    return runMacCommand('/usr/bin/osascript', ['-l', 'JavaScript', join(packageRoot, 'scripts/rex.js'), action, ...args], timeout);
}

const macRexWindow: RexWindowControl = {
    openIfNeeded() {
        if (runWindowScript('has-window') === 'yes') return false;
        runMacCommand('/usr/bin/open', ['-b', bundleId]);
        return true;
    },
    showSession(sessionId) {
        runWindowScript('show-session', sessionId);
        return runWindowScript('wait-front', sessionId) === 'fullscreen';
    },
    waitForFullscreen(sessionId) {
        runWindowScript('wait-fullscreen', sessionId);
    },
};

export async function connectRexApp(cli: RexCli, selectedClient?: string, windows = macRexWindow): Promise<RexApp> {
    const openingFirstWindow = windows.openIfNeeded();
    let client: string | undefined;
    const deadline = Date.now() + requestTimeout;
    while (!client) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error(selectedClient ? `等待指定的 Rex Mac 客户端 ${selectedClient} 连接超时` : '未找到已连接的 Rex Mac 客户端，请打开 Rex.app');
        const clients = list(cli.query(['client', 'ls'], remaining).clients, 'client ls').filter((item) => {
            if (!item.info || typeof item.info !== 'object' || Array.isArray(item.info)) return false;
            const info = item.info as Json;
            return info.kind === 'app' && info.platform === 'macos';
        });
        const candidates = selectedClient ? clients.filter((item) => item.client_id === selectedClient || (item.info as Json).label === selectedClient) : clients;
        // Rex 会保留已断开的旧客户端供重连；它们还在列表里，但不能执行 App 动作。
        const matches = candidates.filter((item) => item.connection_state !== 'lost');
        if (matches.length > 1) throw new Error('找到多个已连接的 Rex Mac 客户端，请用 [rex].client 指定唯一客户端 ID 或标签');
        if (matches.length === 1) client = id(matches[0].client_id, 'client');
        else if (selectedClient && candidates.length === 0 && !openingFirstWindow) throw new Error(`指定的 Rex Mac 客户端 ${selectedClient} 未连接或不是 Mac app`);
        else await setTimeout(100);
    }

    return {
        selectWindow(sessionId: string, windowId: string): void {
            let alreadyFullscreen: boolean;
            try {
                alreadyFullscreen = windows.showSession(sessionId);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                const detail = /\(-174[34]\)/.test(message) ? '请在“系统设置 > 隐私与安全性 > 自动化”里允许调用终端控制 Rex，不需要辅助功能权限' : message;
                throw new Error(`Rex 项目标签已就绪，但无法显示目标分组：${detail}`, { cause: error });
            }
            // 与 iTerm 一样先显示目标的 GUI 容器，再选中具体标签。
            cli.execute(['do', '-C', client, 'session.select', '--args', JSON.stringify({ session_id: sessionId, window_id: windowId })]);
            if (openingFirstWindow && !alreadyFullscreen) {
                try {
                    cli.execute(['do', '-C', client, 'client.window.fullscreen.toggle']);
                    windows.waitForFullscreen(sessionId);
                } catch (error) {
                    throw new Error(`Rex 项目标签已选中，但首窗未进入全屏：${error instanceof Error ? error.message : String(error)}`, { cause: error });
                }
            }
        },
    };
}
