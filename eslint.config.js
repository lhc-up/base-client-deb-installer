/**
 * ESLint 配置：只保证运行时代码不越过 Node 版本下界。
 *
 * 运行时下界 16.17：本包运行在 Electron 22（内置 Node 16.17.1）及以上的主进程里，
 * 也可在 Node 16.17+ 中单独使用。测试与配置文件跑在开发机上，按开发工具链的下界检查。
 */
const n = require('eslint-plugin-n');

const RUNTIME_FLOOR = '>=16.17';
const DEV_FLOOR = '>=20.19';

function versionRules(version) {
    return {
        'n/no-unsupported-features/es-syntax': ['error', { version }],
        'n/no-unsupported-features/es-builtins': ['error', { version }],
        'n/no-unsupported-features/node-builtins': ['error', { version }],
        'n/no-deprecated-api': 'error',
    };
}

const nodeGlobals = n.configs['flat/recommended-script'].languageOptions.globals;

module.exports = [
    { ignores: ['node_modules/**', 'coverage/**'] },
    {
        files: ['src/**/*.js'],
        languageOptions: { sourceType: 'commonjs', ecmaVersion: 2021, globals: nodeGlobals },
        plugins: { n },
        rules: versionRules(RUNTIME_FLOOR),
    },
    {
        files: ['tests/**/*.js', 'scripts/**/*.js', '*.js', '*.mjs'],
        languageOptions: { ecmaVersion: 'latest', globals: nodeGlobals },
        plugins: { n },
        rules: versionRules(DEV_FLOOR),
    },
];
