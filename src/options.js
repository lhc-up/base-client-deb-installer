/**
 * 参数校验、默认值与安装包信息读取（各函数共用）。
 */
// 只在 Linux 上运行，统一按 POSIX 路径处理（也让测试在其他系统上结果一致）
const path = require('path').posix;

/** 启动判断的默认等待时间（毫秒）。机器较慢时可调大，代价是每次交出安装都要多等 */
const DEFAULT_TIMEOUT = 5000;

/** 终端标题默认值；终端不支持标题时自动去掉 */
const DEFAULT_TITLE = '安装更新';

/** 提示文案默认值。调用方传入 messages 时按键覆盖 */
const DEFAULT_MESSAGES = {
    start: '正在安装更新，请在弹出的密码框中输入密码',
    startSudo: '正在安装更新，请输入当前用户的密码（输入时不显示）',
    success: '安装完成，3 秒后关闭',
    failed: '安装失败，请根据以上信息分析原因。',
    unauthorized: '未获得授权，未安装（已取消或密码错误）',
    pressEnter: '按回车关闭窗口',
};

/** 不记录时用的空 logger */
const SILENT_LOGGER = { info() {}, warn() {}, error() {} };

/**
 * 合并默认值。只取认识的字段，避免把调用方的其他字段带进来。
 *
 * @param {object} options
 * @returns {object}
 */
function normalize(options = {}) {
    const logger = options.logger || SILENT_LOGGER;
    return {
        debPath: options.debPath,
        packageName: options.packageName,
        version: options.version,
        timeout: Number.isFinite(options.timeout) && options.timeout > 0 ? options.timeout : DEFAULT_TIMEOUT,
        logger: {
            info: typeof logger.info === 'function' ? logger.info.bind(logger) : SILENT_LOGGER.info,
            warn: typeof logger.warn === 'function' ? logger.warn.bind(logger) : SILENT_LOGGER.warn,
            error: typeof logger.error === 'function' ? logger.error.bind(logger) : SILENT_LOGGER.error,
        },
        installers: Array.isArray(options.installers) ? options.installers : [],
        terminals: Array.isArray(options.terminals) ? options.terminals : [],
        title: typeof options.title === 'string' ? options.title : DEFAULT_TITLE,
        allowSudo: options.allowSudo !== false,
        logFile: options.logFile,
        messages: { ...DEFAULT_MESSAGES, ...(options.messages || {}) },
        resultFile: options.resultFile,
        relaunch: options.relaunch,
    };
}

/**
 * 校验平台与安装包，读出包名、版本，并与期望值比对。
 *
 * @param {object} opts normalize 之后的参数
 * @param {object} sys system 模块
 * @returns {Promise<{ ok: true, packageName: string, version: string } | { ok: false, reason: string, detail?: string }>}
 */
async function checkDeb(opts, sys) {
    if (sys.platform() !== 'linux') {
        return { ok: false, reason: 'not-linux', detail: sys.platform() };
    }
    const debPath = opts.debPath;
    if (typeof debPath !== 'string' || !path.isAbsolute(debPath) || !/\.deb$/i.test(debPath)) {
        return { ok: false, reason: 'invalid-deb-path', detail: String(debPath) };
    }
    if (!sys.exists(debPath)) {
        return { ok: false, reason: 'invalid-deb-path', detail: `文件不存在：${debPath}` };
    }
    const dpkgDeb = sys.which('dpkg-deb');
    if (!dpkgDeb) {
        return { ok: false, reason: 'invalid-deb', detail: '系统中没有 dpkg-deb' };
    }
    const { code, stdout, stderr } = await sys.run(dpkgDeb, ['-f', debPath, 'Package', 'Version']);
    const fields = {};
    for (const line of stdout.split('\n')) {
        const matched = /^(Package|Version):\s*(.+)$/.exec(line.trim());
        if (matched) {
            fields[matched[1]] = matched[2].trim();
        }
    }
    if (code !== 0 || !fields.Package || !fields.Version) {
        return { ok: false, reason: 'invalid-deb', detail: (stderr || stdout).trim() };
    }
    if (opts.packageName && opts.packageName !== fields.Package) {
        return { ok: false, reason: 'package-mismatch', detail: `包名为 ${fields.Package}，期望 ${opts.packageName}` };
    }
    if (opts.version && opts.version !== fields.Version) {
        return { ok: false, reason: 'package-mismatch', detail: `版本为 ${fields.Version}，期望 ${opts.version}` };
    }
    return { ok: true, packageName: fields.Package, version: fields.Version };
}

module.exports = { DEFAULT_TIMEOUT, DEFAULT_TITLE, DEFAULT_MESSAGES, normalize, checkDeb };
