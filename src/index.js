/**
 * @base-client/deb-installer：在 Linux（Debian 系）桌面上安装 deb。
 *
 * 三个独立方法各管一层、互不兜底；两个流程方法按顺序串起来：
 * - openInstaller        系统的软件包安装器
 * - installInTerminal    可见的终端窗口 + 一次 pkexec（没有则终端里 sudo）
 * - installSilently      只弹系统密码框，后台安装
 * - installDeb           安装器 → 终端 → 静默
 * - installDebFromTerminal 终端 → 静默
 *
 * 流程只在「没能交出安装」（no-installer / no-terminal / no-pkexec / launch-failed）时进入下一层；
 * 一旦交出（安装器、终端已打开或后台脚本已启动）就结束，之后的取消或失败由那一层自己提示。
 * 所有方法都不抛异常、都不退出调用方：拿到 started: true 后由调用方自行退出。
 */
const sys = require('./system');
const { normalize, checkDeb } = require('./options');
const { launchInstaller } = require('./installer');
const { runInTerminal } = require('./terminal');
const { runSilently } = require('./silent');

/** 这些原因表示「这一层没能交出」，流程可以进入下一层 */
const FALLBACK_REASONS = ['no-installer', 'no-terminal', 'no-pkexec', 'launch-failed'];

const LAYERS = {
    installer: (opts) => launchInstaller(opts, sysImpl()),
    terminal: (opts, deb) => runInTerminal(opts, deb, sysImpl()),
    silent: (opts, deb) => runSilently(opts, deb, sysImpl()),
};

let overriddenSys = null;
function sysImpl() {
    return overriddenSys || sys;
}

function toResult(layer, deb, outcome) {
    if (outcome.started) {
        const result = {
            started: true,
            method: layer,
            program: outcome.program,
            packageName: deb.packageName,
            version: deb.version,
        };
        if (outcome.logFile) {
            result.logFile = outcome.logFile;
        }
        if (outcome.resultFile) {
            result.resultFile = outcome.resultFile;
        }
        return result;
    }
    const result = { started: false, reason: outcome.reason };
    if (outcome.detail) {
        result.detail = outcome.detail;
    }
    return result;
}

/** 依次尝试各层；withAttempts 为 true 时在结果中附上前面各层没成的原因 */
async function runLayers(layers, options, withAttempts) {
    const opts = normalize(options);
    const checked = await checkDeb(opts, sysImpl());
    if (!checked.ok) {
        opts.logger.warn('[deb-installer] 不安装', checked.reason, checked.detail || '');
        const result = { started: false, reason: checked.reason };
        if (checked.detail) {
            result.detail = checked.detail;
        }
        if (withAttempts) {
            result.attempts = [];
        }
        return result;
    }
    const deb = { packageName: checked.packageName, version: checked.version };
    const attempts = [];
    let last = null;
    for (const layer of layers) {
        let outcome;
        try {
            outcome = await LAYERS[layer](opts, deb);
        } catch (err) {
            opts.logger.error('[deb-installer] 出错', layer, err);
            outcome = { started: false, reason: 'launch-failed', detail: err.message };
        }
        last = toResult(layer, deb, outcome);
        if (last.started || !FALLBACK_REASONS.includes(last.reason)) {
            break;
        }
        const attempt = { method: layer, reason: last.reason };
        if (last.detail) {
            attempt.detail = last.detail;
        }
        attempts.push(attempt);
    }
    if (withAttempts) {
        // 交出成功：前面各层没成的原因；全部失败：每一层的原因（最后一层与 reason 相同）
        last.attempts = attempts;
    }
    return last;
}

/** 打开系统的软件包安装器 */
function openInstaller(options) {
    return runLayers(['installer'], options, false);
}

/** 在可见的终端窗口里安装 */
function installInTerminal(options) {
    return runLayers(['terminal'], options, false);
}

/** 静默安装：只弹系统密码框，后台安装 */
function installSilently(options) {
    return runLayers(['silent'], options, false);
}

/** 流程：安装器 → 终端 → 静默 */
function installDeb(options) {
    return runLayers(['installer', 'terminal', 'silent'], options, true);
}

/** 流程：终端 → 静默 */
function installDebFromTerminal(options) {
    return runLayers(['terminal', 'silent'], options, true);
}

module.exports = {
    openInstaller,
    installInTerminal,
    installSilently,
    installDeb,
    installDebFromTerminal,
    /** 仅供测试：替换与系统交互的底层实现 */
    __setSystem(impl) {
        overriddenSys = impl;
    },
};
