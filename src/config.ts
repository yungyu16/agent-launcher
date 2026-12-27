import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { parse } from 'smol-toml';

export type Mode = 'iterm' | 'rex' | 'kettu';

export interface ItermConfig {
    commands: string[];
    windowProfile?: string;
}

export interface RexConfig {
    commands: string[];
    client?: string;
}

export type LaunchConfig =
    { mode: 'iterm'; config: ItermConfig } | { mode: 'rex'; config: RexConfig } | { mode: 'kettu' };

// 配置名称和命令都允许内部空格，但不能包含控制字符。
function isValidText(value: unknown): value is string {
    return typeof value === 'string' && value.trim() !== '' && !/[\x00-\x1f\x7f]/.test(value);
}

function sectionValues(data: Record<string, unknown>, mode: Mode): Record<string, unknown> {
    const section = data[mode];
    return section && typeof section === 'object' ? (section as Record<string, unknown>) : {};
}

function readCommands(values: Record<string, unknown>, mode: 'iterm' | 'rex'): string[] {
    const commands = values.commands;
    if (!Array.isArray(commands) || commands.some((command) => !isValidText(command))) {
        throw new Error(`[${mode}].commands 必须是非空命令组成的数组`);
    }
    if (commands.length < 1 || commands.length > 4) {
        throw new Error(`${mode} 需要 1～4 个命令`);
    }
    return commands;
}

export function configPath(env: NodeJS.ProcessEnv = process.env, home = homedir()) {
    const root = env.XDG_CONFIG_HOME || join(home, '.config');
    if (!isAbsolute(root)) throw new Error('XDG_CONFIG_HOME 必须是绝对路径');
    return join(root, 'alaunch.toml');
}

export function validateConfig(data: Record<string, unknown>, explicitMode?: Mode): LaunchConfig {
    const mode = explicitMode ?? (data.default === undefined ? 'iterm' : data.default);
    if (mode !== 'iterm' && mode !== 'rex' && mode !== 'kettu') throw new Error('default 只能是 iterm、rex 或 kettu');
    // kettu 模式只发只读 Deep Link，没有命令等配置项；允许空节，拒绝任何键。
    if (mode === 'kettu') {
        const section = data.kettu;
        if (
            section !== undefined &&
            (typeof section !== 'object' || section === null || Object.keys(section).length > 0)
        )
            throw new Error('[kettu] 没有配置项，请移除该节');
        return { mode };
    }
    // 只校验当前模式，允许配置文件仅声明所用的终端。
    const values = sectionValues(data, mode);
    const commands = readCommands(values, mode);
    if (mode === 'rex') {
        const client = values.client;
        if (client !== undefined && !isValidText(client))
            throw new Error('[rex].client 必须是非空且无控制字符的客户端 ID 或标签');
        return { mode, config: { commands, ...(client === undefined ? {} : { client }) } };
    }
    const windowProfile = values.window_profile;
    if (windowProfile !== undefined && !isValidText(windowProfile))
        throw new Error('[iterm].window_profile 必须是非空且无控制字符的 Profile 名称');
    return { mode, config: { commands, ...(windowProfile === undefined ? {} : { windowProfile }) } };
}

export function loadConfig(path: string, mode?: Mode): LaunchConfig {
    try {
        const data = parse(readFileSync(path, 'utf8'));
        return validateConfig(data, mode);
    } catch (error) {
        throw new Error(`配置 ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
}
