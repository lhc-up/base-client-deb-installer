/**
 * 安装脚本。内容固定：包路径、包名、版本、日志路径等都作为参数传入，提示文案经环境变量传入。
 *
 * 内容固定的原因：麒麟安全中心按脚本内容记住「允许执行」，内容不变则每台机器只问一次（2026-11 麒麟 V10 实测）。
 * 脚本由 `bash <脚本文件> <参数…>` 执行，不直接执行文件，也避免以 - 开头的参数被终端当成它自己的选项。
 *
 * 需要 root 的部分合成一次 pkexec：pkexec 默认不记住授权，分两次会弹两次密码框。
 * pkexec 返回 126（用户关闭认证框）或 127（未获得授权）时视为未授权；
 * 麒麟、openKylin 上取消与关闭都返回 127，统信、龙芯都返回 126（2026-11 实测），提示合成一句。
 * 成败一律按 dpkg-query 核对版本：损坏的包 dpkg 失败、补依赖成功时 pkexec 返回 0（四台实测）。
 */

/** 在终端窗口里执行。参数：deb 包名 版本 日志文件 提权方式(pkexec|sudo) */
const TERMINAL_SCRIPT = `#!/bin/bash
deb="$1"; pkg="$2"; ver="$3"; logfile="$4"; elevate="$5"
trap '' HUP
installed() { [ "$(dpkg-query -W -f='\${Version} \${Status}' "$pkg" 2>/dev/null)" = "$ver install ok installed" ]; }
if [ "$elevate" = "pkexec" ]; then
    echo "$BC_DEB_MSG_START"
    pkexec /bin/bash -c 'dpkg -i "$1" || apt-get install -f -y' bash "$deb" 2>&1 | tee -a "$logfile"
    code=\${PIPESTATUS[0]}
    echo "pkexec exit code: $code" >> "$logfile"
    if [ "$code" -eq 126 ] || [ "$code" -eq 127 ]; then
        echo
        echo "$BC_DEB_MSG_UNAUTHORIZED"
        read -r -p "$BC_DEB_MSG_PRESS_ENTER" _
        exit 2
    fi
else
    echo "$BC_DEB_MSG_START_SUDO"
    sudo dpkg -i "$deb" 2>&1 | tee -a "$logfile"
    if ! installed; then
        sudo apt-get install -f -y 2>&1 | tee -a "$logfile"
    fi
fi
if installed; then
    echo "$BC_DEB_MSG_SUCCESS"
    sleep 3
    exit 0
fi
echo
echo "$BC_DEB_MSG_FAILED"
read -r -p "$BC_DEB_MSG_PRESS_ENTER" _
exit 1
`;

/**
 * 后台执行（不开窗口）。参数：deb 包名 版本 日志文件 结果文件。
 * 结束后把结果写成 JSON；设置了 BC_DEB_RELAUNCH_COMMAND 时以当前用户身份启动它
 * （参数在 BC_DEB_RELAUNCH_ARGS 中，每行一个）。命令经环境变量传入，不出现在命令行里，
 * 避免被 deb 安装前脚本的 `pkill -f <包名>` 误杀。
 */
const SILENT_SCRIPT = `#!/bin/bash
deb="$1"; pkg="$2"; ver="$3"; logfile="$4"; resultfile="$5"
trap '' HUP
json_escape() { printf '%s' "$1" | sed -e 's/\\\\/\\\\\\\\/g' -e 's/"/\\\\"/g'; }
pkexec /bin/bash -c 'dpkg -i "$1" || apt-get install -f -y' bash "$deb" >> "$logfile" 2>&1
code=$?
echo "pkexec exit code: $code" >> "$logfile"
state="$(dpkg-query -W -f='\${Version} \${Status}' "$pkg" 2>/dev/null)"
if [ "$code" -eq 126 ] || [ "$code" -eq 127 ]; then
    status=unauthorized
elif [ "$state" = "$ver install ok installed" ]; then
    status=success
else
    status=failed
fi
printf '{"status":"%s","code":%s,"packageName":"%s","version":"%s","logFile":"%s","finishedAt":"%s"}\\n' \\
    "$status" "$code" "$(json_escape "$pkg")" "$(json_escape "$ver")" "$(json_escape "$logfile")" "$(date '+%Y-%m-%dT%H:%M:%S%z')" > "$resultfile"
if [ -n "$BC_DEB_RELAUNCH_COMMAND" ]; then
    args=()
    if [ -n "$BC_DEB_RELAUNCH_ARGS" ]; then
        mapfile -t args <<< "$BC_DEB_RELAUNCH_ARGS"
    fi
    setsid "$BC_DEB_RELAUNCH_COMMAND" "\${args[@]}" < /dev/null > /dev/null 2>&1 &
fi
exit 0
`;

/**
 * 提示文案对应的环境变量。
 *
 * @param {Record<string, string>} messages
 * @returns {Record<string, string>}
 */
function messageEnv(messages) {
    return {
        BC_DEB_MSG_START: messages.start,
        BC_DEB_MSG_START_SUDO: messages.startSudo,
        BC_DEB_MSG_SUCCESS: messages.success,
        BC_DEB_MSG_FAILED: messages.failed,
        BC_DEB_MSG_UNAUTHORIZED: messages.unauthorized,
        BC_DEB_MSG_PRESS_ENTER: messages.pressEnter,
    };
}

module.exports = { TERMINAL_SCRIPT, SILENT_SCRIPT, messageEnv };
