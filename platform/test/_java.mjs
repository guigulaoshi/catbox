// 查安卓源码里某个方法做没做某件事：取整个方法体来看，不按字数卡（方法里多加一行不该让测试挂）
export function methodOf(src, sign) {
  const at = src.search(sign);
  if (at < 0) return '';
  let i = src.indexOf('{', at), deep = 0;
  for (const from = i; i < src.length; i++) {
    // 引号里的括号不算
    const q = src[i];
    if (q === '"' || q === "'") { for (i++; src[i] !== q; i++) if (src[i] === '\\') i++; continue; }
    if (q === '{') deep++; else if (q === '}' && --deep === 0) return src.slice(from, i + 1);
  }
  return '';
}
