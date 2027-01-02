// 会装机、重启、删东西、合代码的命令：写错的参数停下打用法（退出码 2），不当没写接着照默认的做。
// onlyArgs(用法, { flags: 开关, values: 后面要跟一个值的, words: 最多几个不带「-」的 })；--名=值 也认。help.mjs 管 --help
export function badArg(argv, { flags = [], values = [], words = 0 } = {}) {
  let left = words;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], eq = a.startsWith('--') ? a.indexOf('=') : -1;
    if (flags.includes(a)) continue;
    if (values.includes(a)) { if (!argv[++i] || argv[i].startsWith('--')) return a; continue; }
    if (eq > 0 && values.includes(a.slice(0, eq))) continue;
    if (a.startsWith('-') || left-- <= 0) return a || "''";
  }
  return '';
}
export function onlyArgs(usage, allow, argv = process.argv.slice(2)) {
  const bad = badArg(argv, allow);
  if (!bad) return;
  console.error(`不认识的参数「${bad}」，什么都没做\n用法：${usage}`);
  process.exit(2);
}
