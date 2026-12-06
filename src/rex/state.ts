import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { isValidName } from '../config.ts';
import { id } from './cli.ts';

// 项目到 Rex tab 的归属记录；session 是配置名，sessionId/windowId 是 Rex 的持久化 ID。
export interface RexProjectState {
    session: string;
    sessionId: string;
    windowId: string;
    hostId?: string; // Rex 存档身份，进程重启不改变；旧记录须精确命中后才可补写。
}

// 编排层可见的状态能力：读上次归属、标记创建意图、落盘归属。
export interface RexState {
    file: string;
    previous: RexProjectState | undefined;
    beginCreation(hostId: string, sessionId?: string): void;
    save(record: RexProjectState & { hostId: string }): void;
}

interface ProjectState {
    version: 1;
    project: string;
    rex: RexProjectState;
}

function stateDirectory(): string {
    const root = process.env.XDG_STATE_HOME || join(homedir(), '.local/state');
    if (!isAbsolute(root)) throw new Error('XDG_STATE_HOME 必须是绝对路径');
    return join(root, 'alaunch');
}

function projectStatePath(directory: string, project: string): string {
    // 百分号编码保留路径信息为可读文件名，同时把斜线编码，保证所有项目 JSON 平铺在同一目录。
    const name = `${encodeURIComponent(project)}.json`;
    if (Buffer.byteLength(name, 'utf8') > 240) throw new Error('项目真实路径过长，无法直接编码为 alaunch 状态文件名');
    return join(directory, name);
}

function parseProjectState(text: string, project: string, file: string): ProjectState {
    try {
        const value = JSON.parse(text);
        if (
            !value ||
            typeof value !== 'object' ||
            Array.isArray(value) ||
            value.version !== 1 ||
            value.project !== project
        )
            throw new Error('版本或项目路径不匹配');
        if (!value.rex || typeof value.rex !== 'object' || Array.isArray(value.rex)) throw new Error('rex 必须是对象');
        // session 是配置标签，沿用 [rex].session 的约束，不按 Rex ID 校验。
        const session = value.rex.session;
        if (!isValidName(session)) throw new Error('项目记录缺少有效 rex.session');
        const rex = {
            session,
            sessionId: id(value.rex.sessionId, '映射 sessionId'),
            windowId: id(value.rex.windowId, '映射 windowId'),
            hostId: value.rex.hostId === undefined ? undefined : id(value.rex.hostId, '映射 hostId'),
        };
        return { version: 1, project, rex };
    } catch (error) {
        throw new Error(`项目元数据 ${file} 无效：${error instanceof Error ? error.message : String(error)}`);
    }
}

function readFile(file: string): string | undefined {
    try {
        return readFileSync(file, 'utf8');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
    }
}

function saveState(file: string, state: ProjectState): void {
    // 临时文件与目标同目录，但不能在已接近文件名长度上限的目标名后追加后缀。
    const temporary = join(dirname(file), `.alaunch-${randomUUID()}.tmp`);
    try {
        writeFileSync(temporary, JSON.stringify(state, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
        renameSync(temporary, file);
    } finally {
        rmSync(temporary, { force: true });
    }
}

// 状态模块独占启动锁；读取失败、pending 拒绝及编排异常均在这里释放自己的锁。
export async function withRexState<T>(project: string, operation: (state: RexState) => Promise<T>): Promise<T> {
    const directory = stateDirectory();
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = projectStatePath(directory, project);
    const pending = `${file}.pending`;
    const lock = join(directory, 'launch.lock');
    try {
        mkdirSync(lock, { mode: 0o700 });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST')
            throw new Error(`另一个 alaunch 请求正在处理；若上次异常退出，确认无启动器运行后删除 ${lock}`);
        throw error;
    }
    try {
        // pending 表示上一次创建结果未确认；先于状态解析拒绝，避免重复启动命令。
        if (existsSync(pending))
            throw new Error(
                `上次 Rex 创建结果尚未确认，请先检查 Rex 中的项目标签，再处理 ${pending}；为避免重复启动命令，本次不创建`,
            );
        const text = readFile(file);
        const loaded = text === undefined ? undefined : parseProjectState(text, project, file);
        return await operation({
            file,
            previous: loaded?.rex,
            beginCreation(hostId, sessionId) {
                writeFileSync(
                    pending,
                    JSON.stringify({ project, hostId, sessionId, startedAt: new Date().toISOString() }) + '\n',
                    { flag: 'wx', mode: 0o600 },
                );
            },
            save(record) {
                saveState(file, { version: 1, project, rex: record });
                rmSync(pending, { force: true });
            },
        });
    } finally {
        rmSync(lock, { recursive: true, force: true });
    }
}
