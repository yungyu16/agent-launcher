import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyArchive } from './archive.ts';

const gh = (args: string[], input?: string) => execFileSync('gh', args, { encoding: 'utf8', input });

function publish(version: string): void {
    const tag = process.env.GITHUB_REF_NAME ?? '';
    const repository = process.env.GITHUB_REPOSITORY ?? '';
    validateTag(tag, version);
    if (!repository) throw new Error('缺少 GITHUB_REPOSITORY');
    const output = process.env.GITHUB_OUTPUT;
    if (!output) throw new Error('缺少 GITHUB_OUTPUT');

    const name = `agent-launcher-${version}.tar.gz`;
    const probe = spawnSync('gh', ['release', 'view', tag, '--repo', repository, '--json', 'isDraft'], {
        encoding: 'utf8',
    });
    const exists = probe.status === 0;
    const draft = !exists || JSON.parse(probe.stdout).isDraft;
    const directory = exists ? mkdtempSync(join(tmpdir(), 'agent-launcher-existing-release-')) : '.release';

    try {
        if (exists) {
            // 重试使用远端原资产；不重新上传同版本文件。
            gh([
                'release',
                'download',
                tag,
                '--repo',
                repository,
                '--dir',
                directory,
                '--pattern',
                name,
                '--pattern',
                `${name}.sha256`,
            ]);
        }
        const checksum = verifyArchive(directory, version);
        if (!exists) {
            gh([
                'release',
                'create',
                tag,
                join(directory, name),
                join(directory, `${name}.sha256`),
                '--repo',
                repository,
                '--verify-tag',
                '--draft',
                '--title',
                tag,
                '--generate-notes',
            ]);
        }
        if (draft) gh(['release', 'edit', tag, '--repo', repository, '--draft=false']);
        appendFileSync(output, `version=${version}\nchecksum=${checksum}\n`);
    } finally {
        if (exists) rmSync(directory, { recursive: true, force: true });
    }
}

function publishFormula(releaseVersion: string, checksum: string): void {
    parseVersion(releaseVersion);
    const repository = process.env.GITHUB_REPOSITORY ?? '';
    const branch = process.env.DEFAULT_BRANCH ?? '';
    if (!branch || !repository) throw new Error('缺少默认分支或仓库');
    const endpoint = `repos/${repository}/contents/Formula/agent-launcher.rb`;
    // Contents API 使用文件 SHA 做乐观锁；并发发布时重新读取版本，避免降级或覆盖。
    for (let attempt = 0; attempt < 3; attempt++) {
        const current = JSON.parse(gh(['api', `${endpoint}?ref=${encodeURIComponent(branch)}`]));
        const content = Buffer.from(current.content, 'base64').toString('utf8');
        const next = updateFormula(content, releaseVersion, checksum, repository);
        if (next === content) {
            console.log('Formula 已是该版本或更高版本，无需更新');
            return;
        }
        const body = JSON.stringify({
            message: `chore: 更新 Homebrew 至 ${releaseVersion}`,
            content: Buffer.from(next).toString('base64'),
            sha: current.sha,
            branch,
        });
        const result = spawnSync('gh', ['api', '--method', 'PUT', endpoint, '--input', '-'], {
            input: body,
            encoding: 'utf8',
        });
        if (result.status === 0) {
            console.log(`Formula 已更新至 ${releaseVersion}`);
            return;
        }
        if (!result.stderr.includes('409') || attempt === 2) throw new Error(result.stderr || 'Formula 更新失败');
    }
}

// 发布规则保持纯函数，供测试直接调用；导入模块不会读取项目文件或访问 GitHub。
export function parseVersion(value: string): number[] {
    if (value !== value.trim() || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value))
        throw new Error(`版本必须为 x.y.z：${value}`);
    return value.split('.').map(Number);
}

export function validateTag(tag: string, version: string): void {
    parseVersion(version);
    if (tag !== `v${version}`) throw new Error(`tag ${tag} 与 package.json 版本 ${version} 不一致`);
}

export function updateFormula(formula: string, version: string, checksum: string, repository: string): string {
    const target = parseVersion(version);
    if (!/^[a-f0-9]{64}$/.test(checksum)) throw new Error('无效 SHA-256');
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('无效 GitHub 仓库名');
    const urls = [...formula.matchAll(/^  url "([^"]+)"$/gm)];
    const hashes = [...formula.matchAll(/^  sha256 "([a-f0-9]{64})"$/gm)];
    if (urls.length !== 1 || hashes.length !== 1) throw new Error('Formula 必须有唯一的 URL 和 SHA-256');
    const currentMatch = urls[0][1].match(/\/releases\/download\/v([^/]+)\//);
    if (!currentMatch) throw new Error('Formula 当前版本无法识别');
    const current = parseVersion(currentMatch[1]);
    for (let i = 0; i < 3; i++) {
        if (current[i] > target[i]) return formula; // 旧 tag 的重试不能让 Tap 降级。
        if (current[i] < target[i]) break;
        if (i === 2) {
            if (hashes[0][1] !== checksum) throw new Error('同一版本的校验和不同，拒绝覆盖已发布版本');
            return formula;
        }
    }
    const url = `https://github.com/${repository}/releases/download/v${version}/agent-launcher-${version}.tar.gz`;
    return formula.replace(urls[0][0], () => `  url "${url}"`).replace(hashes[0][0], () => `  sha256 "${checksum}"`);
}

function main(): void {
    const version: string = JSON.parse(readFileSync('package.json', 'utf8')).version;
    const [action, releaseVersion = '', checksum = ''] = process.argv.slice(2);
    switch (action) {
        case 'check-tag':
            validateTag(process.env.GITHUB_REF_NAME ?? '', version);
            break;
        case 'publish':
            publish(version);
            break;
        case 'update-formula':
            publishFormula(releaseVersion, checksum);
            break;
        default:
            throw new Error('需要 check-tag / publish / update-formula');
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try {
        main();
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    }
}
