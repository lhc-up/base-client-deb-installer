/**
 * 第二层：在可见的终端窗口里安装（一次 pkexec 提权；没有 pkexec 时按 allowSudo 退回终端里的 sudo）。
 *
 * 终端按固定顺序查找；参数写法按「实际指向的程序」决定（x-terminal-emulator 在不同系统上指向不同的终端）。
 * 带标题的写法启动失败时，去掉标题再试一次。
 */
// 只在 Linux 上运行，统一按 POSIX 路径处理（也让测试在其他系统上结果一致）
const path = require('path').posix;
const { TERMINAL_SCRIPT, paramsFile, messageParams } = require('./scripts');
const { linkDeb } = require('./workdir');

/** 查找顺序：Debian 系的标准入口 → 各桌面的终端 → xterm 兜底 */
const DEFAULT_TERMINAL_ORDER = [
    'x-terminal-emulator',
    'deepin-terminal',
    'mate-terminal',
    'gnome-terminal',
    'konsole',
    'xfce4-terminal',
    'xterm',
];

/**
 * 参数写法，按真实程序名（解析符号链接后）查。title 中的 {title} 换成标题；exec 之后接「命令 参数…」。
 *
 * 依据（2026-11 实测）：
 * - mate-terminal.wrapper（麒麟、openKylin、龙芯的 x-terminal-emulator）：-T 标题 -e
 * - deepin 的 default-terminal（统信的 x-terminal-emulator）与 deepin-terminal：只支持 -e，不支持 -T
 * - mate-terminal：-t 标题 -x；xterm：-T 标题 -e
 */
const DEFAULT_TERMINAL_STYLES = {
    'x-terminal-emulator': { title: ['-T', '{title}'], exec: ['-e'] },
    'mate-terminal.wrapper': { title: ['-T', '{title}'], exec: ['-e'] },
    'gnome-terminal.wrapper': { title: ['-T', '{title}'], exec: ['-e'] },
    'default-terminal': { title: [], exec: ['-e'] },
    'deepin-terminal': { title: [], exec: ['-e'] },
    'mate-terminal': { title: ['-t', '{title}'], exec: ['-x'] },
    'gnome-terminal': { title: ['--title={title}'], exec: ['--'] },
    konsole: { title: ['-p', 'tabtitle={title}'], exec: ['-e'] },
    'xfce4-terminal': { title: ['-T', '{title}'], exec: ['-x'] },
    xterm: { title: ['-T', '{title}'], exec: ['-e'] },
    uxterm: { title: ['-T', '{title}'], exec: ['-e'] },
    lxterm: { title: ['-T', '{title}'], exec: ['-e'] },
    koi8rxterm: { title: ['-T', '{title}'], exec: ['-e'] },
};

/** 未知终端的写法：Debian 规范的 x-terminal-emulator 写法 */
const FALLBACK_STYLE = { title: ['-T', '{title}'], exec: ['-e'] };

/**
 * 合并调用方传入的终端：同名覆盖写法，新名字追加到查找顺序末尾。
 *
 * @param {Array<{ name: string, args?: { title?: string[], exec?: string[] } }>} overrides
 */
function mergeTerminals(overrides) {
    const order = DEFAULT_TERMINAL_ORDER.slice();
    const styles = {};
    // 调用方明确给出写法的名字：按该名字取写法，优先于「实际指向的程序」
    const overridden = new Set();
    for (const [name, style] of Object.entries(DEFAULT_TERMINAL_STYLES)) {
        styles[name] = { title: style.title.slice(), exec: style.exec.slice() };
    }
    for (const item of overrides) {
        if (!item || typeof item.name !== 'string') {
            continue;
        }
        if (!order.includes(item.name)) {
            order.push(item.name);
        }
        if (item.args) {
            overridden.add(item.name);
            const base = styles[item.name] || FALLBACK_STYLE;
            styles[item.name] = {
                title: Array.isArray(item.args.title) ? item.args.title.slice() : base.title.slice(),
                exec: Array.isArray(item.args.exec) ? item.args.exec.slice() : base.exec.slice(),
            };
        }
    }
    return { order, styles, overridden };
}

/** 选写法：调用方覆盖过的名字优先；其次按真实程序名、查找时的名字；都没有用通用写法 */
function styleFor(name, realProgram, styles, overridden = new Set()) {
    if (overridden.has(name)) {
        return styles[name];
    }
    return styles[path.basename(realProgram)] || styles[name] || FALLBACK_STYLE;
}

function titleArgs(style, title) {
    return style.title.map(arg => arg.replace('{title}', title));
}

/**
 * 在终端里执行：带标题失败且写法里有标题时，去掉标题重试一次。
 *
 * @returns {Promise<{ ok: boolean, args?: string[], detail?: string }>}
 */
async function launchInTerminal(program, style, command, opts, sys, env) {
    const { logger } = opts;
    const withTitle = [...titleArgs(style, opts.title), ...style.exec, ...command];
    logger.info('[deb-installer] 打开终端', program, withTitle);
    let result = await sys.launchDetached(program, withTitle, { timeout: opts.timeout, env });
    if (result.ok) {
        return { ok: true, args: withTitle };
    }
    if (style.title.length && opts.title) {
        const noTitle = [...style.exec, ...command];
        logger.warn('[deb-installer] 带标题的写法失败，去掉标题重试', program, result);
        result = await sys.launchDetached(program, noTitle, { timeout: opts.timeout, env });
        if (result.ok) {
            return { ok: true, args: noTitle };
        }
    }
    logger.warn('[deb-installer] 终端启动失败', program, result);
    return { ok: false, detail: result.error || `返回码 ${result.code}` };
}

/**
 * 在终端里安装（不检查平台与安装包，由调用方先行校验）。
 *
 * @param {object} opts normalize 之后的参数
 * @param {{ packageName: string, version: string }} deb 从安装包读出的信息
 */
async function runInTerminal(opts, deb, sys) {
    const { logger } = opts;
    const env = sys.env();
    let elevate = 'pkexec';
    if (!sys.which('pkexec', env)) {
        if (!opts.allowSudo || !sys.which('sudo', env)) {
            logger.warn('[deb-installer] 没有 pkexec，且不能使用 sudo');
            return { started: false, reason: 'no-pkexec' };
        }
        elevate = 'sudo';
        logger.info('[deb-installer] 没有 pkexec，改用终端里的 sudo');
    }
    const workDir = sys.makeWorkDir('bc-deb-installer-');
    const scriptFile = path.join(workDir, 'install-terminal.sh');
    sys.writeFile(scriptFile, TERMINAL_SCRIPT);
    const logFile = opts.logFile || path.join(workDir, 'install.log');
    const paramsPath = path.join(workDir, 'params.sh');
    sys.writeFile(paramsPath, paramsFile({
        deb: linkDeb(workDir, opts, sys),
        pkg: deb.packageName,
        ver: deb.version,
        logfile: logFile,
        elevate,
        ...messageParams(opts.messages),
    }));
    // 命令行里只有工作目录下的固定文件名，见 scripts.js 开头的说明
    const command = ['bash', scriptFile, paramsPath];
    logger.info('[deb-installer] 终端安装', { debPath: opts.debPath, packageName: deb.packageName, version: deb.version, logFile, elevate });
    const { order, styles, overridden } = mergeTerminals(opts.terminals);
    let lastFailure = null;
    for (const name of order) {
        const program = sys.which(name, env);
        if (!program) {
            continue;
        }
        const style = styleFor(name, sys.realpath(program), styles, overridden);
        const launched = await launchInTerminal(program, style, command, opts, sys, env);
        if (launched.ok) {
            logger.info('[deb-installer] 已在终端中开始安装', program);
            return { started: true, program, logFile };
        }
        lastFailure = { program, detail: launched.detail };
    }
    if (lastFailure) {
        return { started: false, reason: 'launch-failed', program: lastFailure.program, detail: lastFailure.detail };
    }
    logger.info('[deb-installer] 没有找到可用的终端');
    return { started: false, reason: 'no-terminal' };
}

module.exports = {
    DEFAULT_TERMINAL_ORDER,
    DEFAULT_TERMINAL_STYLES,
    mergeTerminals,
    styleFor,
    runInTerminal,
};
