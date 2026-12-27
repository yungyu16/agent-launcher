import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(import.meta.resolve('#scripts/toast.js'));

// 独立显示浮窗，不占用调用方的控制台管道，也不等待用户确认。
export function showToast(title: string, message: string, env: NodeJS.ProcessEnv = process.env): void {
    const toast = spawn('osascript', ['-l', 'JavaScript', script, title, message], {
        env,
        detached: true,
        stdio: 'ignore',
    });
    toast.once('error', (error) => console.error(`无法启动提示：${error.message}`));
    toast.unref();
}
