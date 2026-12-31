// 名字变成能当编号用的写法：字母、数字、_ 和 - 以外的都换成 -
export const slug = name => String(name).trim().replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60);
