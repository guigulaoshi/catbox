// 各家命令行放设置、登录态、会话记录的目录。用户用环境变量挪过的（CLAUDE_CONFIG_DIR、CODEX_HOME）照它认；Antigravity 没有这样的变量。
// home 传了别处（测试、快照演练用的假主目录）时不认环境变量，只在那个主目录里找。
import { homedir } from 'node:os';
import path from 'node:path';

const moved = (home, value) => (value && home === homedir() ? path.resolve(value) : '');
export const claudeDir = (home = homedir(), env = process.env) => moved(home, env.CLAUDE_CONFIG_DIR) || path.join(home, '.claude');
// .claude.json 平时在主目录下，挪过配置目录的在那个目录里
export const claudeJson = (home = homedir(), env = process.env) => path.join(moved(home, env.CLAUDE_CONFIG_DIR) || home, '.claude.json');
export const codexDir = (home = homedir(), env = process.env) => moved(home, env.CODEX_HOME) || path.join(home, '.codex');
