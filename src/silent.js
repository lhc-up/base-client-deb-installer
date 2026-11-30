/**
 * 第三层：静默安装。不开窗口，只弹系统的图形密码框（pkexec），在与调用方脱离的后台脚本里安装。
 *
 * 由后台脚本完成安装，是因为 deb 的安装前脚本可能结束调用方（如 `pkill -f <包名>`），调用方原地等待会被中断；
 * 后台脚本自己的命令行也不带包名与调用方给的路径（见 scripts.js）。
 * 结束后结果写入 resultFile（JSON：status 为 success / unauthorized / failed），
 * 设置了 relaunch 时以当前用户身份执行它（通常是重新启动客户端，由客户端读取结果文件提示用户）。
 */
// 只在 Linux 上运行，统一按 POSIX 路径处理（也让测试在其他系统上结果一致）
const path = require('path').posix;
const { SILENT_SCRIPT, paramsFile } = require('./scripts');
const { linkDeb } = require('./workdir');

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
    let relaunchCommand;
    let relaunchArgs = [];
    if (opts.relaunch && typeof opts.relaunch.command === 'string' && opts.relaunch.command) {
        relaunchCommand = opts.relaunch.command;
        if (Array.isArray(opts.relaunch.args)) {
            relaunchArgs = opts.relaunch.args.map(String);
        }
    }
    const paramsPath = path.join(workDir, 'params.sh');
    sys.writeFile(paramsPath, paramsFile({
        deb: linkDeb(workDir, opts, sys),
        pkg: deb.packageName,
        ver: deb.version,
        logfile: logFile,
        resultfile: resultFile,
        relaunch_command: relaunchCommand,
        relaunch_args: relaunchArgs,
    }));
    // 命令行里只有工作目录下的固定文件名，见 scripts.js 开头的说明
    const args = [scriptFile, paramsPath];
    logger.info('[deb-installer] 开始静默安装', { debPath: opts.debPath, packageName: deb.packageName, version: deb.version, logFile, resultFile });
    const result = await sys.launchDetached('bash', args, { timeout: opts.timeout, env });
    if (!result.ok) {
        logger.warn('[deb-installer] 静默安装的后台脚本启动失败', result);
        return { started: false, reason: 'launch-failed', program: 'pkexec', detail: result.error || `返回码 ${result.code}` };
    }
    return { started: true, program: 'pkexec', logFile, resultFile };
}

module.exports = { runSilently };
