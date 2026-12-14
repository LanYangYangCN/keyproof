// Set-Cookie 的最小解析。纯叶子：只关心分区键需要的属性。
//
// 与 cookiejarproof 的区别：这里**不判** cookie 的接收/删除/排序（那是那个项目的对象），
// 只取分区键的三个输入 —— `Partitioned`、`Secure`、`Domain`。
// 同名属性"最后一个胜出"（RFC 6265 §5.3），这一条两边一致。

export function parseSetCookie(line) {
  const raw = String(line ?? '');
  const semi = raw.indexOf(';');
  const head = semi === -1 ? raw : raw.slice(0, semi);
  const tail = semi === -1 ? '' : raw.slice(semi + 1);
  const eq = head.indexOf('=');
  if (eq <= 0) return { ok: false, raw, reason: 'no-name-value-pair' };

  const name = head.slice(0, eq).trim();
  const value = head.slice(eq + 1).trim();
  if (name === '') return { ok: false, raw, reason: 'empty-name' };

  const attrs = { domain: null, path: null, secure: false, partitioned: false, sameSite: null, maxAge: null, expires: null, httpOnly: false };
  for (const part of tail.split(';')) {
    const text = part.trim();
    if (text === '') continue;
    const i = text.indexOf('=');
    const an = (i === -1 ? text : text.slice(0, i)).trim().toLowerCase();
    const av = i === -1 ? '' : text.slice(i + 1).trim();
    if (an === 'domain') attrs.domain = av;
    else if (an === 'path') attrs.path = av;
    else if (an === 'secure') attrs.secure = true;
    else if (an === 'partitioned') attrs.partitioned = true;
    else if (an === 'httponly') attrs.httpOnly = true;
    else if (an === 'samesite') attrs.sameSite = av.toLowerCase();
    else if (an === 'max-age') attrs.maxAge = /^-?\d+$/.test(av) ? Number(av) : null;
    else if (an === 'expires') attrs.expires = av;
  }
  return { ok: true, raw, name, value, attrs };
}
