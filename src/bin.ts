#!/usr/bin/env node
import { realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { configPath, loadConfig, type LaunchConfig } from './config.ts';
import { launchIterm } from './iterm/launch.ts';
import { launchKettu } from './kettu/launch.ts';
import { launchRex } from './rex/launch.ts';
import manifest from '#package' with { type: 'json' };

const help = `按项目目录打开或复用工作空间。

用法: alaunch [iterm|rex|kettu] [项目目录] [选项]
模式: iterm（iTerm2 原生分屏）、rex（Rex 工作空间）或 kettu（跳转 Kettu 项目会话）。
省略模式时使用配置中的 default，未配置则为 iTerm2；项目目录默认为当前目录。

选项:
  --config FILE  使用指定 TOML 配置
  -h, --help     显示帮助
  -v, --version  显示版本号

配置: $XDG_CONFIG_HOME/alaunch.toml（XDG_CONFIG_HOME 未设置或为空时使用 ~/.config/alaunch.toml）。

示例:
  alaunch
  alaunch rex ~/Code/project
  alaunch kettu ~/Code/project
  alaunch iterm --config ./alaunch.toml

需要 Node.js 24；启动终端仅支持 macOS；kettu 模式另需 Kettu 0.1.86 或更新版本。`;

function projectDirectory(path: string): string {
    const project = realpathSync(path);
    if (!statSync(project).isDirectory()) throw new Error('项目路径必须是目录');
    return project;
}

type LaunchRequest = LaunchConfig & { project: string };

async function launchRequest(request: LaunchRequest): Promise<number> {
    switch (request.mode) {
        case 'kettu':
            return launchKettu(request.project);
        case 'iterm':
            return launchIterm(request.project, request.config);
        case 'rex':
            return launchRex(request.project, request.config);
    }
}

export function parseRequest(args: string[]): LaunchRequest | undefined {
    if (process.versions.node.split('.')[0] !== '24')
        throw new Error(`需要 Node.js 24，当前为 ${process.version}；请通过 nvm 或 mise 切换`);
    const { values, positionals } = parseArgs({
        args,
        options: {
            help: { type: 'boolean', short: 'h' },
            version: { type: 'boolean', short: 'v' },
            config: { type: 'string' },
        },
        allowPositionals: true,
    });
    // 帮助和版本无需项目配置或终端应用，便于安装后检查入口。
    if (values.help) {
        console.log(help);
        return;
    }
    if (values.version) {
        console.log(manifest.version);
        return;
    }
    const [first, ...rest] = positionals;
    const mode = first === 'iterm' || first === 'rex' || first === 'kettu' ? first : undefined;
    const directories = mode ? rest : positionals;
    if (directories.length > 1) throw new Error('只能指定一个项目目录；参见 alaunch --help');
    const project = projectDirectory(directories[0] ?? process.cwd());
    const path = values.config ? resolve(values.config) : configPath();
    // 产生窗口或后台进程之前，读取配置并校验所选模式。
    return { project, ...loadConfig(path, mode) };
}

if (import.meta.main) {
    try {
        const request = parseRequest(process.argv.slice(2));
        if (request) {
            if (process.platform !== 'darwin') throw new Error('仅支持 macOS');
            process.exitCode = await launchRequest(request);
        }
    } catch (error) {
        console.error(`错误: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
    }
}
