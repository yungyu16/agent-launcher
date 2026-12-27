import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

// 发布归档的内容清单：运行必需与说明文档分开列出，避免打包时漏文件或多带内容。
// 运行必需：CLI 编译产物、JXA 脚本、唯一运行依赖 smol-toml 与版本信息。
const runtimeFiles = [
    'dist/src',
    'scripts/iterm.js',
    'scripts/kettu.js',
    'scripts/rex.js',
    'node_modules/smol-toml',
    'package.json',
] as const;
const docFiles = ['examples', 'LICENSE', 'README.md', 'CONTRIBUTING.md'] as const;
const archiveEntry = 'dist/src/bin.js';

// 复制前清空目标，保证目录是完整快照，不残留旧版本文件。
export function stageArchive(source: string, target: string): void {
    rmSync(target, { recursive: true, force: true });
    mkdirSync(target, { recursive: true });
    for (const file of [...runtimeFiles, ...docFiles]) {
        mkdirSync(dirname(join(target, file)), { recursive: true });
        cpSync(join(source, file), join(target, file), { recursive: true });
    }
    // 只改发布快照里的 bin；源码的 bin 保持为可直接调试的 TypeScript 入口。
    const manifest = join(target, 'package.json');
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    pkg.bin.alaunch = archiveEntry;
    writeFileSync(manifest, JSON.stringify(pkg, null, 4) + '\n');
    chmodSync(join(target, archiveEntry), 0o755);
}

// 归档自检：内容完整、路径不越界、入口可执行、配置校验生效。
// 打包与发布共用同一个入口，避免“打包成功但发出去不能用”。
export function verifyArchive(directory: string, version: string): string {
    const name = `agent-launcher-${version}`;
    const filename = `${name}.tar.gz`;
    const archive = resolve(directory, filename);
    const checksum = verifyChecksum(readFileSync(archive), readFileSync(`${archive}.sha256`, 'utf8'), filename);
    const entries = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split('\n');
    if (entries.some((entry) => !entry.startsWith(`${name}/`) || entry.split('/').includes('..')))
        throw new Error('归档包含预期目录外的路径');

    const unpack = mkdtempSync(join(tmpdir(), 'agent-launcher-archive-check-'));
    try {
        execFileSync('tar', ['-xzf', archive, '-C', unpack]);
        const root = join(unpack, name);
        // 每个复制项都必须在归档里真实存在，避免清单与内容脱节。
        for (const path of [...runtimeFiles, ...docFiles]) {
            if (!existsSync(join(root, path))) throw new Error(`归档缺少 ${path}`);
        }
        const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
        if (pkg.bin?.alaunch !== archiveEntry) throw new Error('归档的 alaunch 入口必须指向编译产物');
        const cli = join(root, archiveEntry);
        const actual = execFileSync(cli, ['--version'], { cwd: unpack, encoding: 'utf8' }).trim();
        if (actual !== version) throw new Error('归档内版本不一致');
        execFileSync(process.execPath, [cli, '--help'], { cwd: unpack });
        const invalid = join(unpack, 'invalid.toml');
        writeFileSync(invalid, '[iterm]\ncommands = []\n');
        const failed = spawnSync(process.execPath, [cli, 'iterm', '--config', invalid], {
            cwd: unpack,
            encoding: 'utf8',
        });
        if (failed.status !== 1 || !failed.stderr.includes('iterm')) throw new Error('归档配置校验失败');
    } finally {
        rmSync(unpack, { recursive: true, force: true });
    }
    return checksum;
}

// 校验文件同时确认字节、文件名与摘要格式，防止下载后错配。
export function verifyChecksum(archive: Uint8Array, checksumFile: string, filename: string): string {
    const expected = checksumFile.trim().split(/\s+/);
    if (expected.length !== 2 || expected[1] !== filename || !/^[a-f0-9]{64}$/.test(expected[0]))
        throw new Error('校验文件格式或归档名称不正确');
    const actual = createHash('sha256').update(archive).digest('hex');
    if (actual !== expected[0]) throw new Error('发布归档 SHA-256 不匹配');
    return actual;
}
