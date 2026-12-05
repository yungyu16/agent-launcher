// ID 与名称的校验规则集中在这里，避免各模块各写一份正则后逐渐分叉。

// Rex ID：非空、不含空白与控制字符、不以 - 开头（避免被当成命令行选项解析）。
export function isValidId(value: unknown): value is string {
    return typeof value === 'string' && value !== '' && !/[\x00-\x20\x7f]/.test(value) && !value.startsWith('-');
}

// 名称：去空白后非空、不含控制字符；允许内部空格，用于分组名与客户端标签。
export function isValidName(value: unknown): value is string {
    return typeof value === 'string' && value.trim() !== '' && !/[\x00-\x1f\x7f]/.test(value);
}
