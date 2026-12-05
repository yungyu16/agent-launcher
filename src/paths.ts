import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const appName = 'alaunch';
export const configFileName = 'alaunch.toml';

// 调试直接执行 src 下的 TypeScript；发布执行 dist/src 下的 JavaScript。
export const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), import.meta.url.endsWith('.ts') ? '..' : '../..');
