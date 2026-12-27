import test from 'node:test';
import assert from 'node:assert/strict';
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseRequest } from '../dist/src/bin.js';
import { configPath, loadConfig, validateConfig } from '../dist/src/config.js';

const cli = resolve('dist/src/bin.js');

test('XDG 路径使用新项目名，拒绝相对配置目录', () => {
    assert.equal(configPath({}, '/home/example'), '/home/example/.config/alaunch.toml');
    assert.equal(configPath({ XDG_CONFIG_HOME: '/tmp/custom' }), '/tmp/custom/alaunch.toml');
    assert.throws(() => configPath({ XDG_CONFIG_HOME: 'relative' }));
});

test('iTerm 校验命令数量与类型', () => {
    for (let n = 1; n <= 4; n++)
        assert.equal(validateConfig({ iterm: { commands: Array(n).fill('zsh') } }, 'iterm').config.commands.length, n);
    for (const commands of [[], [''], [' '], [1], Array(5).fill('zsh')])
        assert.throws(() => validateConfig({ iterm: { commands } }, 'iterm'));
});

test('iTerm 新窗口 Profile 可省略，指定时保留名称中的空格', () => {
    const commands = ['zsh'];
    assert.deepEqual(validateConfig({ iterm: { commands } }).config, { commands });
    assert.deepEqual(validateConfig({ iterm: { commands, window_profile: 'Full Screen' } }).config, {
        commands,
        windowProfile: 'Full Screen',
    });
    for (const window_profile of ['', '  ', 'bad\nname', true, 3]) {
        assert.throws(() => validateConfig({ iterm: { commands, window_profile } }), /window_profile/);
    }
});

test('Rex 校验命令和可选客户端', () => {
    for (let n = 1; n <= 4; n++)
        assert.deepEqual(validateConfig({ rex: { commands: Array(n).fill('exec zsh') } }, 'rex').config, {
            commands: Array(n).fill('exec zsh'),
        });
    assert.deepEqual(validateConfig({ rex: { commands: ['pi'], client: 'mac-client' } }, 'rex').config, {
        commands: ['pi'],
        client: 'mac-client',
    });
    for (const commands of [[], [''], ['pi\0bad'], ['pi\u001b[31m'], Array(5).fill('sh')])
        assert.throws(() => validateConfig({ rex: { commands } }, 'rex'));
    for (const client of [12, '', 'bad\nname'])
        assert.throws(() => validateConfig({ rex: { commands: ['pi'], client } }, 'rex'), /client/);
    assert.throws(() => validateConfig({ iterm: { commands: ['pi'] } }, 'rex'), /commands/);
});

test('读取 TOML 并提供文件错误上下文', () => {
    const dir = mkdtempSync(join(tmpdir(), 'launcher-config-'));
    const path = join(dir, 'config.toml');
    try {
        writeFileSync(path, `[iterm]\ncommands = ["echo 'hello'", "zsh"]\n`);
        assert.equal(loadConfig(path, 'iterm').config.commands[0], "echo 'hello'");
        writeFileSync(path, 'broken = [');
        assert.throws(() => loadConfig(path, 'iterm'), /config.toml/);
    } finally {
        rmSync(dir, { recursive: true });
    }
});

test('帮助和版本的长短选项均不需要配置或 GUI', () => {
    function output(flag) {
        const result = spawnSync(process.execPath, [cli, flag], {
            encoding: 'utf8',
            env: { ...process.env, XDG_CONFIG_HOME: 'relative' },
        });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stderr, '');
        return result.stdout;
    }

    const help = output('--help');
    assert.equal(output('-h'), help);
    assert.match(help, /alaunch \[iterm\|rex\|kettu\]/);
    assert.match(help, /未配置则为 iTerm2/);
    assert.match(help, /--config FILE/);
    assert.match(help, /-h, --help/);
    assert.match(help, /-v, --version/);

    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    for (const flag of ['-v', '--version']) assert.equal(output(flag), `${version}\n`);
});

test('npx 不需要构建目录，并优先于 PATH 中的同名命令', () => {
    const dir = mkdtempSync(join(tmpdir(), 'alaunch-npx-'));
    try {
        cpSync('package.json', join(dir, 'package.json'));
        cpSync('src', join(dir, 'src'), { recursive: true });
        symlinkSync(resolve('node_modules'), join(dir, 'node_modules'), 'dir');
        const globalBin = join(dir, 'global-bin');
        mkdirSync(globalBin);
        writeFileSync(join(globalBin, 'alaunch'), '#!/bin/sh\necho wrong-global-alaunch\n', { mode: 0o755 });
        const result = spawnSync('npx', ['--offline', 'alaunch', '--help'], {
            cwd: dir,
            env: {
                ...process.env,
                PATH: [globalBin, process.env.PATH].join(delimiter),
                npm_config_cache: join(dir, 'npm-cache'),
            },
            encoding: 'utf8',
            timeout: 30000,
        });
        assert.equal(result.error, undefined);
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /用法: alaunch \[iterm\|rex\|kettu\]/);
        assert.equal(existsSync(join(dir, 'dist')), false);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('CLI 在分发前为三种后端统一解析真实项目目录', () => {
    const dir = mkdtempSync(join(tmpdir(), 'alaunch-project-'));
    const project = join(dir, 'project');
    const link = join(dir, 'link');
    const config = join(dir, 'config.toml');
    try {
        mkdirSync(project);
        symlinkSync(project, link, 'dir');
        writeFileSync(config, '[iterm]\ncommands = ["zsh"]\n[rex]\ncommands = ["zsh"]\n');
        for (const mode of ['iterm', 'rex', 'kettu']) {
            const request = parseRequest([mode, link, '--config', config]);
            assert.equal(request.mode, mode);
            assert.equal(request.project, realpathSync(project));
            assert.throws(() => parseRequest([mode, config, '--config', config]), /必须是目录/);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

function assertCliMode(dir, config, args, mode) {
    const result = spawnSync(process.execPath, [cli, ...args, '--config', config], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, new RegExp(`${mode} 需要`), JSON.stringify(args));
}

for (const [label, args, mode] of [
    ['无参数默认 iTerm 和当前目录', [], 'iterm'],
    ['目录参数默认 iTerm', ['.'], 'iterm'],
    ['显式 iTerm 当前目录', ['iterm'], 'iterm'],
    ['显式 iTerm 指定目录', ['iterm', '.'], 'iterm'],
    ['显式 Rex 当前目录', ['rex'], 'rex'],
    ['显式 Rex 指定目录', ['rex', '.'], 'rex'],
]) {
    test(label, () => {
        const dir = mkdtempSync(join(tmpdir(), 'alaunch-cli-'));
        try {
            const config = join(dir, 'config.toml');
            // 两种配置均无效，在任何 GUI/终端副作用前验证选中了哪一条分支。
            writeFileSync(config, '[iterm]\ncommands = []\n[rex]\ncommands = []\n');
            assertCliMode(dir, config, args, mode);
        } finally {
            rmSync(dir, { recursive: true });
        }
    });
}

test('default 可配置为 rex，显式 iterm 仍优先', () => {
    const dir = mkdtempSync(join(tmpdir(), 'alaunch-default-'));
    try {
        const config = join(dir, 'config.toml');
        writeFileSync(config, 'default = "rex"\n[iterm]\ncommands = []\n[rex]\ncommands = []\n');
        for (const [args, mode] of [
            [[], 'rex'],
            [['.'], 'rex'],
            [['iterm', '.'], 'iterm'],
        ])
            assertCliMode(dir, config, args, mode);
    } finally {
        rmSync(dir, { recursive: true });
    }
});

test('default 缺失时为 iterm，非法值被拒绝', () => {
    const data = { iterm: { commands: ['zsh'] }, rex: { commands: ['zsh'] } };
    assert.equal(validateConfig(data).mode, 'iterm');
    assert.equal(validateConfig({ ...data, default: 'rex' }).mode, 'rex');
    assert.equal(validateConfig({ ...data, default: 'kettu' }).mode, 'kettu');
    for (const value of ['', 'iTerm', 1, null]) {
        assert.throws(() => validateConfig({ ...data, default: value }), /default/);
        assert.equal(validateConfig({ ...data, default: value }, 'iterm').mode, 'iterm');
    }
});

test('kettu 模式无需配置节，default 与显式参数均可选中', () => {
    const dir = mkdtempSync(join(tmpdir(), 'alaunch-kettu-'));
    try {
        const config = join(dir, 'config.toml');
        writeFileSync(config, 'default = "kettu"\n');
        assert.equal(parseRequest(['--config', config]).mode, 'kettu');
        assert.equal(parseRequest(['.', '--config', config]).mode, 'kettu');
        writeFileSync(config, 'default = "rex"\n[rex]\ncommands = ["zsh"]\n');
        assert.equal(parseRequest(['kettu', '.', '--config', config]).mode, 'kettu');
        assert.deepEqual(validateConfig({ kettu: {} }, 'kettu'), { mode: 'kettu' });
        for (const section of [{ commands: ['zsh'] }, 'x', 1])
            assert.throws(() => validateConfig({ kettu: section }, 'kettu'), /kettu/);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('拒绝多余目录参数和未知选项', () => {
    for (const args of [['rex', '.', '.'], ['.', '.'], ['--unknown']]) {
        const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
        assert.equal(result.status, 1);
    }
});
