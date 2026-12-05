#!/usr/bin/env node
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { configPath, loadConfig, type LaunchConfig } from './config.ts';
import { launchIterm } from './iterm.ts';
import { packageRoot } from './paths.ts';
import { launchRex } from './rex.ts';

const help = `用法: alaunch [iterm|rex] [项目目录] [选项]

未指定终端时使用配置中的 default，未配置则为 iTerm2；
目录默认当前目录，软链接统一为真实目录。
配置默认为 $XDG_CONFIG_HOME/alaunch.toml，
未设置 XDG_CONFIG_HOME 时使用 ~/.config/alaunch.toml。

示例:
  alaunch                     默认终端，当前目录
  alaunch /path/to/project    默认终端，指定目录
  alaunch rex                 Rex，当前目录
  alaunch rex /path/to/project
  alaunch iterm /path/to/project

选项:
  --config FILE   使用指定 TOML 配置
  --help, -h      显示帮助
  --version       显示版本

需要 Node.js 24 和 macOS；iterm 需要 iTerm2，rex 需要 Rex。`;

function projectDirectory(path: string): string {
    const project = realpathSync(path);
    if (!statSync(project).isDirectory()) throw new Error('项目路径必须是目录');
    return project;
}

function parseRequest(args: string[]): (LaunchConfig & { project: string }) | undefined {
    if (process.versions.node.split('.')[0] !== '24') throw new Error(`需要 Node.js 24，当前为 ${process.version}；请通过 nvm 或 mise 切换`);
    const { values, positionals } = parseArgs({
        args,
        options: {
            help: { type: 'boolean', short: 'h' },
            version: { type: 'boolean' },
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
        console.log(JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')).version);
        return;
    }
    const [first, ...rest] = positionals;
    const mode = first === 'iterm' || first === 'rex' ? first : undefined;
    const directories = mode ? rest : positionals;
    if (directories.length > 1) throw new Error('只能指定一个项目目录；参见 alaunch --help');
    const project = projectDirectory(directories[0] ?? process.cwd());
    const path = values.config ? resolve(values.config) : configPath();
    // 产生窗口或后台进程之前，读取配置并校验所选模式。
    return { project, ...loadConfig(path, mode) };
}

try {
    const request = parseRequest(process.argv.slice(2));
    if (request) {
        if (process.platform !== 'darwin') throw new Error('仅支持 macOS');
        process.exitCode = request.mode === 'iterm' ? launchIterm(request.project, request.config) : await launchRex(request.project, request.config);
    }
} catch (error) {
    console.error(`错误: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
}
