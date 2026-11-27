/**
 * 第三层：静默安装。不开窗口，只弹系统的图形密码框（pkexec），在与调用方脱离的后台脚本里安装。
 *
 * 由后台脚本完成安装，是因为 deb 的安装前脚本可能结束调用方（如 `pkill -f <包名>`），调用方原地等待会被中断。
 * 结束后结果写入 resultFile（JSON：status 为 success / unauthorized / failed），
 * 设置了 relaunch 时以当前用户身份执行它（通常是重新启动客户端，由客户端读取结果文件提示用户）。
 */
// 只在 Linux 上运行，统一按 POSIX 路径处理（也让测试在其他系统上结果一致）
const path = require('path').posix;
const { SILENT_SCRIPT } = require('./scripts');

/**
 * @param {object} opts normalize 之后的参数
 * @param {{ packageName: string, version: string }} deb 从安装包读出的信息
 */
async function runSilently(opts, deb, sys) {
    const { logger } = opts;
    const env = sys.env();
    if (!sys.which('pkexec', env)) {
        logger.warn('[deb-installer] 静默安装需要 pkexec，本机没有');
        return { started: false, reason: 'no-pkexec' };
    }
    const workDir = sys.makeWorkDir('bc-deb-installer-');
    const scriptFile = path.join(workDir, 'install-silent.sh');
    sys.writeFile(scriptFile, SILENT_SCRIPT);
    const logFile = opts.logFile || path.join(workDir, 'install.log');
    const resultFile = opts.resultFile || path.join(workDir, 'result.json');
    const scriptEnv = { ...env };
    delete scriptEnv.BC_DEB_RELAUNCH_COMMAND;
    delete scriptEnv.BC_DEB_RELAUNCH_ARGS;
    if (opts.relaunch && typeof opts.relaunch.command === 'string' && opts.relaunch.command) {
        scriptEnv.BC_DEB_RELAUNCH_COMMAND = opts.relaunch.command;
        const args = Array.isArray(opts.relaunch.args) ? opts.relaunch.args.map(String) : [];
        if (args.length) {
            scriptEnv.BC_DEB_RELAUNCH_ARGS = args.join('\n');
        }
    }
    const args = [scriptFile, opts.debPath, deb.packageName, deb.version, logFile, resultFile];
    logger.info('[deb-installer] 开始静默安装', args);
    const result = await sys.launchDetached('bash', args, { timeout: opts.timeout, env: scriptEnv });
    if (!result.ok) {
        logger.warn('[deb-installer] 静默安装的后台脚本启动失败', result);
        return { started: false, reason: 'launch-failed', program: 'pkexec', detail: result.error || `返回码 ${result.code}` };
    }
    return { started: true, program: 'pkexec', logFile, resultFile };
}

module.exports = { runSilently };
