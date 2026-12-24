import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// TODO(KettuAI/Kettu#3527): projects.json 是内部格式，仅用于跳转前检查，不写回。
// 本机脚本能通过官方接口解析项目后，移除这组文件读取与匹配逻辑，见 CONTRIBUTING.md。
export interface KettuProject {
    path: string;
    name?: string;
    archivedAt?: number;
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

// 只匹配项目主目录。关联目录可能被多个项目引用，不在启动器里猜测归属。
export function findKettuProject(projects: KettuProject[], projectDir: string): KettuProject | undefined {
    return projects.find((p) => p.path === projectDir);
}

export function kettuProjectLink(projectDir: string): string {
    return `kettu://project?path=${encodeURIComponent(projectDir)}`;
}

// IDEA 外部工具可能隐藏控制台。通过 argv 传递路径，避免把目录名拼进脚本。
const alertScript = `on run argv
    activate
    display alert (item 1 of argv) message (item 2 of argv) as warning buttons {"知道了"} giving up after 15
end run`;

function showFailure(title: string, message: string, env: NodeJS.ProcessEnv): number {
    console.error(`${title}：${message}`);
    const result = spawnSync('osascript', ['-e', alertScript, title, message], {
        env,
        stdio: ['ignore', 'ignore', 'inherit'],
        timeout: 20_000,
    });
    if (result.error) console.error(`无法显示提示：${result.error.message}`);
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
    const existing = findKettuProject(projects, projectDir);
    // Deep Link 不能注册项目；仅激活应用会让用户误以为当前对话属于目标项目。
    // 待官方支持独立注册后再接入未注册分支，归档项目不能当作新项目自动恢复。
    if (!existing || existing.archivedAt !== undefined) {
        console.log('unregistered');
        return existing
            ? showFailure('Kettu 项目已归档', `请在 Kettu 中恢复该项目后重试。\n\n${projectDir}`, env)
            : showFailure('Kettu 项目未注册', `请在 Kettu 侧边栏添加以下目录后重试。\n\n${projectDir}`, env);
    }

    const openError = openKettuProject(projectDir, env);
    if (openError !== undefined) {
        return showFailure('无法打开 Kettu 项目', `${openError}\n\n${projectDir}`, env);
    }
    console.log('opened');
    return 0;
}
