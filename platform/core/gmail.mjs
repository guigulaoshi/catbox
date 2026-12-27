// Gmail 连接：查未读、搜邮件、读正文与附件、按编号标已读；凭证由平台保管
const ROOT = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const PART = /^[a-zA-Z0-9_-]+$/;

function requiredId(value) {
  if (typeof value !== 'string' || !PART.test(value)) throw new Error('缺少有效的 Gmail 编号');
  return value;
}

function requestFor(input) {
  switch (input.action) {
    case 'unread':
    case 'search': {
      const query = new URLSearchParams({ maxResults: '100' });
      if (input.action === 'unread') {
        query.append('labelIds', 'INBOX');
        query.append('labelIds', 'UNREAD');
      } else {
        if (typeof input.query !== 'string' || !input.query.trim()) throw new Error('缺少 Gmail 搜索条件');
        query.set('q', input.query);
      }
      if (input.pageToken) query.set('pageToken', input.pageToken);
      return { route: `messages?${query}` };
    }
    case 'read':
      return { route: `messages/${requiredId(input.messageId)}?format=full` };
    case 'attachment':
      return { route: `messages/${requiredId(input.messageId)}/attachments/${requiredId(input.attachmentId)}` };
    case 'mark-read': {
      if (!Array.isArray(input.messageIds) || !input.messageIds.length || input.messageIds.length > 1000) {
        throw new Error('每批须提供 1 至 1000 封已核对邮件的编号');
      }
      return {
        route: 'messages/batchModify',
        payload: { ids: [...new Set(input.messageIds.map(requiredId))], removeLabelIds: ['UNREAD'] },
      };
    }
    default:
      throw new Error('不支持这个 Gmail 操作');
  }
}

export function createGmail({ google, fetch: get = fetch }) {
  return async function gmail(input) {
    const account = typeof input?.account === 'string' ? input.account.trim().toLowerCase() : '';
    if (!account) throw new Error('请指定要核对的 Gmail 账户');
    const { route, payload } = requestFor(input);
    const { access_token: token } = await google.access(['gmail']);
    async function request(route, payload) {
      const headers = { Authorization: `Bearer ${token}` };
      const init = { headers, signal: AbortSignal.timeout(20000) };
      if (payload) {
        headers['Content-Type'] = 'application/json';
        init.method = 'POST';
        init.body = JSON.stringify(payload);
      }
      const result = await get(new URL(route, ROOT), init);
      if (!result.ok) throw new Error(`Gmail API 请求失败（${result.status}）`);
      return payload ? { success: true } : result.json();
    }
    const profile = await request('profile');
    if (profile.emailAddress?.toLowerCase() !== account) {
      throw new Error('Gmail 授权账户和要检查的账户不同');
    }
    return request(route, payload);
  };
}
