/**
 * 工作目录中指向安装包的链接。
 *
 * dpkg 的命令行里会出现安装包路径；调用方给的路径可能含包名，安装前脚本按命令行结束进程（如 `pkill -f <包名>`）时
 * 会把 dpkg 自己结束。改用工作目录下固定名字的链接，命令行里就只有 `/tmp/bc-deb-installer-XXXX/package.deb`。
 */
// 只在 Linux 上运行，统一按 POSIX 路径处理（也让测试在其他系统上结果一致）
const path = require('path').posix;

/**
 * 在工作目录中建 package.deb 链接指向安装包；建不了时返回原路径。
 *
 * @param {string} workDir
 * @param {{ debPath: string, logger: object }} opts normalize 之后的参数
 * @param {object} sys
 * @returns {string} 交给 dpkg 的路径
 */
function linkDeb(workDir, opts, sys) {
    const link = path.join(workDir, 'package.deb');
    try {
        sys.symlink(opts.debPath, link);
        return link;
    } catch (err) {
        opts.logger.warn('[deb-installer] 建立安装包链接失败，直接使用原路径', opts.debPath, err.message);
        return opts.debPath;
    }
}

module.exports = { linkDeb };
