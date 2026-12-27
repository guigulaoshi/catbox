// 测试报告器：各测试文件里顶层用例耗时加起来（文件内一条接一条跑，约等于这个文件占的时间），写成 { 文件名: 毫秒 }，bin/test.mjs 拿它排下次的先后
export default async function* (source) {
  const sum = {};
  for await (const ev of source) {
    if ((ev.type === 'test:pass' || ev.type === 'test:fail') && ev.data.nesting === 0 && ev.data.file && ev.data.details?.type !== 'suite') {
      const f = ev.data.file.split(/[\\/]/).pop(); sum[f] = (sum[f] || 0) + (ev.data.details?.duration_ms || 0);
    }
  }
  yield JSON.stringify(sum);
}
