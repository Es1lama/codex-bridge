    const key='bridge.phone.v2', drafts=[], box=el('directInput');
    let selected=-1,names=[],connection=null,online=false,busy=false,identity='';
    const auth=()=>({'Authorization':'Bearer '+identity,'Content-Type':'application/json','X-Bridge':'1'});
    function unpair(){
      connection?.abort();
      if(localStorage.getItem(key)===identity)localStorage.removeItem(key);
      appState=null;online=false;pendingDeltaItems.clear();copyRegistry.clear();
      el('timeline').replaceChildren();el('rawList').replaceChildren();box.value='';
      document.body.hidden=true;location.replace('/');
    }
    async function call(route,params={},signal){
      const resp=await fetch('/'+route,{method:'POST',headers:auth(),credentials:'omit',redirect:'error',
        body:JSON.stringify(params),signal});
      if(resp.status===401){unpair();throw Error('请重新配对');}
      if(!resp.ok)throw Error(({400:'参数有误',409:'会话已变化，请核对最新状态',413:'消息过长',429:'请稍后重试',502:'会话未连接或已切换，请检查 Mac 上的会话'})[resp.status]||'连接失败');
      return resp;
    }
    function phoneHeader(){
      const running=Boolean(appState?.activeTurnId);
      const ready=online&&!busy&&!!appState;
      el('btnSend').textContent=running?'插话':'发送';
      el('btnSend').disabled=!ready||!['running','ready'].includes(appState?.status);
      el('btnSend').classList.toggle('steer-mode',running);
      box.placeholder=(running?'插话给':'发给')+'「'+names[selected]+'」';
      el('btnInterrupt').disabled=!ready||!running;
      el('btnRetry').disabled=!ready||!appState?.turns?.some(t=>t.prompt);
      el('btnRestart').disabled=!ready;
      for(const b of el('rooms').children)b.disabled=busy;
    }
    function phoneStream(){
      const es=new EventTarget(), ctrl=connection=new AbortController(), room=selected;
      let timer,watch;
      ctrl.signal.addEventListener('abort',()=>{clearTimeout(timer);clearTimeout(watch)});
      async function receive(){
        const child=new AbortController();
        const cancel=()=>child.abort();
        ctrl.signal.addEventListener('abort',cancel);
        function resetWatch(){clearTimeout(watch);watch=setTimeout(cancel,45000)}
        resetWatch();
        try{
          const response=await call('events',{room},child.signal);
          const reader=response.body.getReader(),decoder=new TextDecoder();
          let data='',fresh=true;
          while(!ctrl.signal.aborted){
            const {done,value}=await reader.read();
            if(done||ctrl.signal.aborted)break;
            resetWatch();data+=decoder.decode(value,{stream:true});
            let end;
            while((end=data.indexOf('\n\n'))>=0){
              const frame=data.slice(0,end);data=data.slice(end+2);
              if(frame.startsWith(':'))continue;
              const split=frame.indexOf('\ndata: ');
              if(split<0)continue;
              const type=frame.slice(7,split);
              if(fresh&&type==='snapshot'){fresh=false;online=true;es.onopen();}
              es.dispatchEvent(new MessageEvent(type,{data:frame.slice(split+7)}));
              if(type==='snapshot')phoneHeader();
            }
          }
        }catch(err){
          if(!ctrl.signal.aborted&&!appState)el('timeline').textContent=err.message+'，正在重连…';
        }finally{
          clearTimeout(watch);cancel();ctrl.signal.removeEventListener('abort',cancel);
          if(!ctrl.signal.aborted){
            online=false;phoneHeader();es.onerror();timer=setTimeout(receive,2500);
          }
        }
      }
      queueMicrotask(receive);return es;
    }
    function resizeInput(){
      box.style.height='auto';box.style.height=box.scrollHeight+2+'px';
      document.documentElement.style.setProperty('--bar',el('composerBar').offsetHeight+'px');
    }
    function selectRoom(i){
      if(busy||i===selected)return;
      if(selected>=0)drafts[selected]=box.value;
      connection?.abort();selected=i;appState=null;online=false;
      box.value=drafts[i]||'';resizeInput();
      sessionStorage.setItem('bridge.room',String(i));
      pendingDeltaItems.clear();openDetailsState.clear();copyRegistry.clear();
      window.getSelection()?.removeAllRanges();stickyBottom=true;isPointerDown=false;
      el('timeline').textContent='正在读取「'+names[i]+'」…';
      el('rawList').replaceChildren();el('rawCount').textContent='0';
      for(const id of ['tokenPill','modelPill','effortPill','threadPill','providerPill','statusPill'])el(id).textContent='…';
      if(el('tierPill'))el('tierPill').style.display='none';
      el('threadPill').title='';el('instanceName').textContent=names[i];
      el('statusDot').className='dot starting';el('ssePill').textContent='SSE: connecting…';
      [...el('rooms').children].forEach((b,j)=>{b.classList.toggle('active',i===j);b.setAttribute('aria-pressed',i===j)});
      phoneHeader();connectSSE();
    }
    async function act(route,text){
      if(!online||busy||!appState)return;
      const steer=appState.activeTurnId||null;
      const last=[...appState.turns].reverse().find(t=>t.prompt);
      const messages={restart:'重载/重启「'+names[selected]+'」？当前运行可能中断。',interrupt:'中断「'+names[selected]+'」当前任务？',retry:'重试「'+names[selected]+'」上一条消息？'+(steer?'将向当前任务插话。':'')};
      if(messages[route]&&!confirm(messages[route]))return;
      busy=true;phoneHeader();
      try{
        const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
        const response=await call(route,{room:selected,id,steer,text,last:last?.id});
        const result=await response.json();
        if(result.ok===false)throw Error(result.error||'未完成');
        if(route==='send'&&box.value===text){box.value='';resizeInput();}
        if(route==='send'||route==='retry'){stickyBottom=true;updateAutoScrollBtn();scrollToBottomIfAllowed();}
      }catch(err){alert(err.message+'。请核对会话记录，避免重复操作。')}
      finally{busy=false;phoneHeader();}
    }
    function sendFromUI(){if(box.value.trim()&&!el('btnSend').disabled)act('send',box.value)}
    el('btnInterrupt').onclick=()=>act('interrupt');
    el('btnRetry').onclick=()=>act('retry');
    el('btnRestart').onclick=()=>act('restart');
    el('closeRaw').onclick=()=>{showRaw=false;syncRawLayout()};
    el('more').onclick=()=>{
      const m=el('phoneMenu');m.hidden=!m.hidden;
      el('more').setAttribute('aria-expanded',String(!m.hidden));el('more').textContent=m.hidden?'更多':'收起';syncRawLayout();
    };
    el('logout').onclick=async()=>{
      if(!busy&&confirm('解除这台手机的配对？再次使用需要在 Mac 验证。')){
        try{await call('logout');unpair()}catch(err){alert(err.message)}
      }
    };
    box.oninput=resizeInput;
    function keyboard(){
      const v=window.visualViewport;
      const typing=document.activeElement===box;
      document.body.classList.toggle('typing',typing);
      const px=typing&&v&&v.scale===1?Math.max(0,innerHeight-v.height-v.offsetTop):0;
      document.documentElement.style.setProperty('--keyboard',px+'px');syncRawLayout();
    }
    box.onfocus=box.onblur=keyboard;
    window.visualViewport?.addEventListener('resize',keyboard);
    window.visualViewport?.addEventListener('scroll',keyboard);
    window.addEventListener('storage',e=>{if(e.key===key&&e.newValue!==identity)unpair()});
    window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
    document.addEventListener('visibilitychange',()=>{
      if(!document.hidden&&selected>=0){connection?.abort();online=false;phoneHeader();connectSSE();}
    });
    async function startPhone(){
      try{
        identity=localStorage.getItem(key);
        if(!identity){location.replace('/');return}
        const info=await (await call('check')).json();
        if(!info.names){location.replace('/');return}
        names=info.names;
        el('expiry').textContent='入口关闭时间 '+new Date(info.expires).toLocaleString();
        names.forEach((name,i)=>{
          const b=document.createElement('button');b.textContent=name;b.onclick=()=>selectRoom(i);el('rooms').appendChild(b);
        });
        const prev=Number(sessionStorage.getItem('bridge.room'));
        selectRoom(names[prev]?prev:0);
      }catch(err){el('timeline').textContent=err.message+'，请刷新重试。'}
    }
