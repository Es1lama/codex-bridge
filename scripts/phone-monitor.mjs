import fs from 'node:fs';
import {createGzip,constants} from 'node:zlib';
import {once} from 'node:events';
const load=name=>fs.readFileSync(new URL(name,import.meta.url),'utf8');

// Reuse the desktop renderer and event listeners. Only adapt transport, controls and layout.
let page=load('./index.html');
function edit(start, end, replacement){
  const a=page.indexOf(start), b=end?page.indexOf(end,a+start.length):a+start.length;
  if(a<0||b<0)throw Error('Monitor template has changed: '+start);
  page=page.slice(0,a)+replacement+page.slice(b);
}
edit('initial-scale=1.0',null,'initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content');
edit('</style>',null,load('./phone.css')+'\n</style>');
edit('<header id="topHeader">',null,`<header id="topHeader">
  <nav id="phones" aria-label="会话"><div id="rooms"></div><button id="more" aria-expanded="false">更多</button></nav>
  <div id="phoneMenu" hidden><small id="expiry"></small><button id="logout" class="danger">解除配对</button></div>`);
edit('<span id="rawCount">0</span>',null,'<span id="rawCount">0</span><button id="closeRaw">关闭</button>');
edit('new EventSource("/api/events")',null,'phoneStream()');
edit('    el("btnInterrupt").onclick', '    el("btnSend").onclick',load('./phone.js')+'\n');
edit('    connectSSE();',null,'    startPhone();');
edit('      syncRawLayout();\n    }\n\n    function registerCopy',null,'      phoneHeader();\n      syncRawLayout();\n    }\n\n    function registerCopy');
// index.html now natively handles incremental per-slice DOM reuse, sub-agent grouping & 1.3x pagination.
edit('        appState = JSON.parse(e.data);',null,'        copyRegistry.clear();cachedPages=[];currentPage=0;followLatestPage=true;appState = JSON.parse(e.data);');
edit('        appState.turns = JSON.parse(e.data);',null,'        appState.turns = JSON.parse(e.data);');
edit('        <span>codex1 输出',null,'        <span>${esc(appState.instanceName)} 输出');
edit('codex1 已就绪',null,'${esc(appState.instanceName)} 已就绪');
edit('等待 codex1 响应...',null,'等待响应...');
edit('正在连接 codex1 实时流...',null,'正在连接实时流…');
export function monitor(nonce){
  return page.replaceAll('<script','<script nonce="'+nonce+'"');
}
const types={js:'text/javascript',css:'text/css',woff2:'font/woff2',woff:'font/woff',ttf:'font/ttf'};
export function asset(req,res){
  if(!/^\/vendor\/katex\/(katex\.min\.(js|css)|fonts\/KaTeX_[A-Za-z0-9_-]+\.(woff2?|ttf))$/.test(req.url))return false;
  const file=new URL('.'+req.url,import.meta.url);
  if(!fs.existsSync(file))return false;
  res.writeHead(200,{'Content-Type':types[req.url.split('.').pop()],'Cache-Control':'private, max-age=86400','X-Content-Type-Options':'nosniff'});
  res.end(fs.readFileSync(file));return true;
}

const streams=new Set();
export function disconnect(){for(const close of streams)close();}
export async function stream(req,res,room,valid,send){
  if(streams.size>=4)return send(429);
  const ctrl=new AbortController();
  let zip, timer, opened=false;
  function close(){
    streams.delete(close);clearInterval(timer);ctrl.abort();zip?.destroy();
    if(!res.destroyed)res.destroy();
  }
  streams.add(close);res.once('close',close);
  const timeout=setTimeout(close,30000);
  try{
    const r=await fetch('http://127.0.0.1:'+room.port+'/api/events',{redirect:'error',signal:ctrl.signal});
    if(!r.ok||!r.headers.get('content-type')?.startsWith('text/event-stream'))throw Error();
    const decoder=new TextDecoder();
    let buf='',out;
    for await(const chunk of r.body){
      if(!valid())break;
      buf+=decoder.decode(chunk,{stream:true});
      let n;
      while((n=buf.indexOf('\n\n'))>=0){
        const frame=buf.slice(0,n);buf=buf.slice(n+2);
        if(frame.startsWith(':'))continue;
        const match=/^event: (\w+)\ndata: (.+)$/s.exec(frame);
        if(!match)throw Error();
        const [,type,data]=match;
        if(!opened&&type!=='snapshot')throw Error();
        if(type==='snapshot'||type==='status'){
          const info=JSON.parse(data);
          if(!info.threadId||info.threadId!==room.thread)throw Error();
        }
        if(!opened){
          clearTimeout(timeout);
          const gzip=/\bgzip\b/.test(req.headers['accept-encoding']||'');
          res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store, no-transform',
            'X-Content-Type-Options':'nosniff',...(gzip?{'Content-Encoding':'gzip'}:{})});
          opened=true;out=res;
          if(gzip){
            zip=createGzip({level:2,flush:constants.Z_SYNC_FLUSH});
            zip.on('error',close);zip.pipe(res);out=zip;
          }
          timer=setInterval(()=>{if(!valid())close();else if(!out.writableNeedDrain)out.write(': live\n\n')},9000);
        }
        if(!valid())return;
        if(!out.write(frame+'\n\n'))await once(out,'drain',{signal:ctrl.signal});
      }
    }
  }catch{
    if(!res.headersSent&&!res.destroyed)send(502);
  }finally{
    clearTimeout(timeout);clearInterval(timer);streams.delete(close);ctrl.abort();
    if(opened)close();else if(!res.headersSent&&!res.destroyed)send(502);
  }
}
