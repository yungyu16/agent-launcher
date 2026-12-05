import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { stageArchive, verifyArchive } from './archive.ts';

// 打包发布归档：只生成 tar.gz 与 SHA-256，不修改 Formula，也不触碰网络。
const version: string = JSON.parse(readFileSync('package.json', 'utf8')).version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('发布版本必须为 x.y.z');
const name = `agent-launcher-${version}`;
const output = resolve('.release');
const stage = join(output, name);
rmSync(output, { recursive: true, force: true });
stageArchive('.', stage);
const archive = join(output, `${name}.tar.gz`);
execFileSync('tar', ['-czf', archive, '-C', output, name], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
// 重新打包可能改变 gzip 元数据，摘要必须与实际归档一致，供 Formula 与下载方核对。
const checksum = createHash('sha256').update(readFileSync(archive)).digest('hex');
writeFileSync(`${archive}.sha256`, `${checksum}  ${name}.tar.gz\n`);
// 自检归档内容，避免把不可用的包发布出去。
verifyArchive(output, version);
console.log(archive);
console.log(`SHA256 ${checksum}`);
