import { spawnSync } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

export type Json = Record<string, unknown>;

export interface RexCli {
    execute(args: string[], timeout?: number): string;
    query(args: string[], timeout?: number): Json;
    call(method: string, args: Json, timeout?: number): Json;
    callBlock(method: string, sessionId: string, blockId: string, timeout?: number): Json;
    writeBlock(sessionId: string, blockId: string, data: string): Json;
}

export const requestTimeout = 5000;
// 冷启动（由启动器拉起 Rex.app）与新建 pane 接管就绪的等待预算；App 启动、接管、zsh 起都可能慢。
export const startupTimeout = 30_000;

export class RexServerUnavailableError extends Error {}
export class RexRequestTimeoutError extends Error {}

function findRex(): string {
    const candidates = [
        // PATH 优先：开发或自行安装的 CLI 排在最前。
        ...(process.env.PATH ?? '').split(delimiter).map((directory) => resolve(directory, 'rex')),
        // 回退到 Mac App 内随附的同版本 CLI。
        '/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex',
        join(homedir(), 'Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex'),
    ];
    for (const candidate of candidates) {
        try {
            if (!statSync(candidate).isFile()) continue;
            accessSync(candidate, constants.X_OK);
            return candidate;
        } catch {
            // 未安装 CLI 到 PATH 时，使用 Mac App 内随附的同版本 CLI。
        }
    }
    throw new Error('找不到 Rex CLI，请安装 Rex.app 或把 rex 加入 PATH');
}

function object(value: unknown, context: string): Json {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Rex ${context} 返回无效对象`);
    return value as Json;
}

export function id(value: unknown, context: string): string {
    // Rex ID 会作为 CLI 参数使用，不能含空白、控制字符或前导连字符。
    if (typeof value !== 'string' || !value || /[\x00-\x20\x7f]/.test(value) || value.startsWith('-')) {
        throw new Error(`Rex ${context} 缺少有效 ID`);
    }
    return value;
}

export function list(value: unknown, context: string): Json[] {
    if (!Array.isArray(value)) throw new Error(`Rex ${context} 缺少有效列表`);
    return value.map((item) => object(item, context));
}

function parseResponse(raw: string, context: string, uncertainty = ''): Json {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new Error(`Rex ${context} 返回无效 JSON${uncertainty}`);
    }
    const result = object(parsed, context);
    if (result.error) throw new Error(`Rex 返回错误：${JSON.stringify(result.error)}`);
    return result;
}

export function createRexCli(project: string): RexCli {
    const binary = findRex();
    const environment = { ...process.env };
    // 调用可能来自任意 Rex pane；一律显式定位本机项目，避免继承焦点/远端上下文。
    for (const key of ['REX_SESSION', 'REX_WINDOW', 'REX_BLOCK', 'REX_CLIENT', 'REX_SERVER', 'REX_RUNTIME_DIR'])
        delete environment[key];

    function execute(args: string[], timeout = requestTimeout): string {
        const result = spawnSync(binary, ['--timeout', `${timeout}ms`, '--autostart=false', ...args], {
            cwd: project,
            env: environment,
            encoding: 'utf8',
            timeout,
            killSignal: 'SIGKILL',
            maxBuffer: 8 * 1024 * 1024,
        });
        if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT')
            throw new RexRequestTimeoutError(
                `Rex 请求超时：${args.slice(0, 2).join(' ')}；操作可能已生效，请先检查 Rex，启动器不会重发`,
            );
        if (result.error) throw result.error;
        if (result.status !== 0) {
            const stderr = result.stderr.trim();
            const message = `Rex ${args.slice(0, 2).join(' ')} 失败：${stderr || result.stdout.trim() || `退出码 ${result.status}`}`;
            if (
                result.status === 4 &&
                /^Error: no Rex server is running at [^\r\n]+, and autostart is disabled$/.test(stderr)
            )
                throw new RexServerUnavailableError(message);
            throw new Error(message);
        }
        return result.stdout;
    }

    function query(args: string[], timeout?: number): Json {
        return parseResponse(execute([...args, '--json'], timeout), args.slice(0, 2).join(' '));
    }

    function call(method: string, args: Json, timeout?: number): Json {
        return parseResponse(
            execute(['api', 'call', method, JSON.stringify(args)], timeout),
            method,
            '；操作可能已生效，请先检查 Rex 实际状态',
        );
    }

    function callBlock(method: string, sessionId: string, blockId: string, timeout?: number): Json {
        return parseResponse(
            execute(['block', 'call', '-s', sessionId, '-b', blockId, method], timeout),
            `block ${method}`,
        );
    }

    // write 原样发送给定文本，不追加换行；需要执行命令时由调用方自己带上 \n。
    function writeBlock(sessionId: string, blockId: string, data: string): Json {
        return parseResponse(
            execute(['block', 'call', '-s', sessionId, '-b', blockId, 'write', JSON.stringify({ data })]),
            'block write',
        );
    }

    return { execute, query, call, callBlock, writeBlock };
}
