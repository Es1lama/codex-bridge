import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import bridgeLinks from './vendor/bridge/links.js';

const preview = new Map(Object.entries({
  html:'text/html', htm:'text/html', pdf:'application/pdf', png:'image/png',
  jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', webp:'image/webp',
  txt:'text/plain', md:'text/plain', csv:'text/plain', json:'text/plain', jsonl:'text/plain',
}));
const download = new Set(['docx','doc','xlsx','xls','pptx','ppt','zip','odt','ods','odp','rtf','epub']);

function inside(root, file) {
  const relative = path.relative(root, file);
  return relative && !path.isAbsolute(relative) && !relative.split(path.sep).some(s => s.startsWith('.'));
}

// Only serve a numbered link in a reply. Never accept a file path from HTTP.
export async function replyFile(req, res, query, turns, cwd, dataDir) {
  const fail = (message = "无法预览。链接仅支持当前会话项目内的常用文档和图片。") => {
    res.writeHead(404, {'Content-Type':'text/plain; charset=utf-8', 'Cache-Control':'no-store'});
    res.end(message);
  };
  const itemId = query.get('item'), index = query.get('link');
  if (!itemId || !/^\d+$/.test(index) ||
      (req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site']))) return fail();
  let item;
  for (const turn of turns) {
    item = turn.items?.find(i => i.id === itemId && ['agentMessage','plan'].includes(i.type));
    if (item) break;
  }
  if (!item?.text) return fail();
  let target;
  bridgeLinks(item.text, link => {
    if (!link.external && link.index === Number(index)) target = link.target;
  });
  if (!target) return fail();
  let handle;
  try {
    const local = /^file:\/\/\//i.test(target) ? fileURLToPath(target) : decodeURIComponent(target);
    if (local.split(path.sep).includes('..') || /[\0\r\n]/.test(local)) return fail();
    const roots = [cwd];
    // A resumed thread can have a different cwd from its .codex-bridge project.
    const parent = path.dirname(dataDir);
    if (path.basename(parent) === '.codex-bridge') roots.push(path.dirname(parent));
    const original = path.resolve(cwd, local);
    // Match both spellings of each root (e.g. macOS /var and /private/var),
    // then require the resolved file to remain under that same real root.
    let allowed;
    for (const root of roots) {
      const real = await fs.promises.realpath(root);
      const aliases = [root, real];
      if (process.platform === 'darwin' && real.startsWith('/private/var/')) aliases.push(real.slice(8));
      if (real !== path.parse(real).root && aliases.some(base => inside(base, original))) {
        allowed = real;
        break;
      }
    }
    if (!allowed) return fail();
    const file = await fs.promises.realpath(original);
    if (!inside(allowed, file)) return fail();
    const ext = path.extname(file).slice(1).toLowerCase();
    if (!preview.has(ext) && !download.has(ext)) return fail();
    handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile()) { await handle.close(); return fail(); }
    const mime = preview.get(ext) || 'application/octet-stream';
    const disposition = download.has(ext) ? 'attachment' : 'inline';
    const name = encodeURIComponent(path.basename(file)).replace(/'/g,'%27');
    res.writeHead(200, {
      'Content-Type': mime + (mime.startsWith('text/') ? '; charset=utf-8' : ''),
      'Content-Disposition': disposition + "; filename*=UTF-8''" + name,
      'Content-Length': stat.size, 'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer',
      'X-Content-Type-Options':'nosniff', 'Cross-Origin-Resource-Policy':'same-origin',
      // Standalone HTML reports may have interactive controls. Keep scripts in
      // an opaque origin without Bridge credentials, forms or network access.
      'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; frame-ancestors 'none'",
    });
    const stream = handle.createReadStream();
    res.on('close', () => stream.destroy());
    stream.on('error', () => res.destroy()).pipe(res);
  } catch (error) {
    await handle?.close().catch(() => {});
    if (!res.headersSent) fail(error.code === 'ENOENT' ? '原路径找不到文件。文件可能已被移动、改名或撤回，请查看会话中的最新回复。' : undefined);
    else res.destroy();
  }
}
