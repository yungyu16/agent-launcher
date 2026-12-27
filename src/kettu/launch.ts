import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// TODO(KettuAI/Kettu#3527): projects.json 是内部格式，仅用于跳转前检查，不写回。
// 本机脚本能通过官方接口解析项目后，移除这组文件读取与匹配逻辑，见 CONTRIBUTING.md。
export interface KettuProject {
    path: string;
    name?: string;
    folders?: string[];
    archivedAt?: number | null;
}

interface Options {
    home?: string;
    env?: NodeJS.ProcessEnv;
}

export function kettuProjectsPath(home: string = homedir()): string {
    return join(home, 'Library', 'Application Support', 'Kettu', 'state', 'projects.json');
}

// 只读 Kettu 的本机项目登记；文件不存在或格式损坏时返回 null，由调用方决定如何报错。
export function readKettuProjects(path: string): KettuProject[] | null {
    let text: string;
    try {
        text = readFileSync(path, 'utf8');
    } catch {
        return null;
    }
    try {
        const data = JSON.parse(text) as { projects?: unknown };
        if (!Array.isArray(data.projects)) return null;
        return data.projects.filter((p): p is KettuProject => typeof (p as KettuProject)?.path === 'string');
    } catch {
        return null;
    }
}

// 主目录优先，包括已归档的项目。共享关联目录不能依赖登记顺序选择归属。
export function findKettuProjects(projects: KettuProject[], projectDir: string): KettuProject[] {
    const primary = projects.find((project) => project.path === projectDir);
    if (primary) return [primary];
    return projects.filter((project) => Array.isArray(project.folders) && project.folders.includes(projectDir));
}

export function kettuProjectLink(projectDir: string): string {
    return `kettu://project?path=${encodeURIComponent(projectDir)}`;
}

const toastScript = fileURLToPath(import.meta.resolve('#scripts/kettu.js'));

function showFailure(title: string, message: string, env: NodeJS.ProcessEnv): number {
    console.error(`${title}：${message}`);
    // IDEA 会等待进程和控制台管道关闭，浮窗独立显示并自行退出。
    const toast = spawn('osascript', ['-l', 'JavaScript', toastScript, title, message], {
        env,
        detached: true,
        stdio: 'ignore',
    });
    toast.once('error', (error) => console.error(`无法启动提示：${error.message}`));
    toast.unref();
    return 1;
}

// 会话选择交给 Kettu；open 成功只表示系统接受了链接，不代表窗口已切换。
function openKettuProject(projectDir: string, env: NodeJS.ProcessEnv): string | undefined {
    const result = spawnSync('open', [kettuProjectLink(projectDir)], { env, stdio: 'inherit' });
    if (result.status === 0) return undefined;
    return result.error?.message ?? '请确认已安装 Kettu 0.1.86 或更新版本。';
}

export function launchKettu(projectDir: string, options: Options = {}): number {
    const home = options.home ?? homedir();
    const env = options.env ?? process.env;
    const path = kettuProjectsPath(home);
    const projects = readKettuProjects(path);
    if (projects === null) {
        return showFailure(
            '无法读取 Kettu 项目列表',
            `请确认 Kettu 已安装并启动过，再检查项目登记文件。\n\n${path}`,
            env,
        );
    }
    const matches = findKettuProjects(projects, projectDir);
    if (matches.length > 1) {
        console.log('ambiguous');
        return showFailure('Kettu 目录关联了多个项目', `请从目标项目的主目录打开。\n\n${projectDir}`, env);
    }
    const [existing] = matches;
    // Deep Link 不能注册项目；仅激活应用会让用户误以为当前对话属于目标项目。
    // 待官方支持独立注册后再接入未注册分支，归档项目不能当作新项目自动恢复。
    if (!existing || existing.archivedAt != null) {
        console.log('unregistered');
        return existing
            ? showFailure('Kettu 项目已归档', `请在 Kettu 中恢复该项目后重试。\n\n${existing.path}`, env)
            : showFailure('Kettu 项目未注册', `请在 Kettu 侧边栏添加以下目录后重试。\n\n${projectDir}`, env);
    }

    const openError = openKettuProject(existing.path, env);
    if (openError !== undefined) {
        return showFailure('无法打开 Kettu 项目', `${openError}\n\n${existing.path}`, env);
    }
    console.log('opened');
    return 0;
}
