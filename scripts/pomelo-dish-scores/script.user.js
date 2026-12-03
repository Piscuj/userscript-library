// ==UserScript==
// @name         Pomelo Dish Scores
// @namespace    piscuj.pomelo.dish-scores
// @version      1.0.0
// @description  Remember the score you gave each Pomelo dish and show it when the dish is on the menu again.
// @updateURL    https://piscuj.github.io/userscript-library/scripts/pomelo-dish-scores/script.meta.js
// @downloadURL  https://piscuj.github.io/userscript-library/scripts/pomelo-dish-scores/script.user.js
// @match        https://konto.pomelo.com.pl/*
// @match        https://piscuj.github.io/userscript-library/*
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.addValueChangeListener
// @grant        GM.openInTab
// @grant        GM_info
// @sandbox      JavaScript
// @run-at       document-idle
// @noframes
// @license      MIT
// ==/UserScript==

(function(){
/* Bundled into each script. No remote telemetry or shared credential storage. */
function createControlReporter(config, env) {
  'use strict';
  env=env||globalThis;
  const ORIGIN = 'https://piscuj.github.io';
  const PATH = '/userscript-library/';
  const KEY = 'script-control:v1:';
  const WIRE = 'userscript-control:';
  const services = config.services;
  const clean = (v, max = 100) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max);
  const now = () => env.Date.now();
  const get = async (k, fallback) => {
    try { return await (env.GM?.getValue ? env.GM.getValue(k, fallback) : env.GM_getValue(k, fallback)); } catch { return fallback; }
  };
  const set = async (k, value) => {
    if (env.GM?.setValue) await env.GM.setValue(k, value); else await env.GM_setValue(k, value);
  };
  const version = clean(env.GM_info?.script?.version || config.version);
  const tab = env.crypto?.randomUUID?.() || String(Math.random()).slice(2);
  const context = new Map();
  let queue = Promise.resolve(), probe = null, processing = false, lastCommand = '', lastObservation = new Map();
  function account(value) {
    const id = value?.id == null ? 'unknown' : clean(value.id);
    return {id, label: clean(value?.label || (id === 'unknown' ? 'Identity unavailable' : 'Athlete ' + id)), evidence: id === 'unknown' ? 'unavailable' : 'observed', role: clean(value?.role || 'account')};
  }
  function scope(service, identity) {
    if (!services.includes(service)) return null;
    const a = account(identity), prior = context.get(service);
    if (!prior || prior.account.id !== a.id) context.set(service, {account:a, generation:(prior?.generation || 0) + 1});
    else prior.account = a;
    const current = context.get(service);
    return {service, account:a, generation:current.generation};
  }
  function valid(token) { return token && context.get(token.service)?.generation === token.generation && context.get(token.service)?.account.id === token.account.id; }
  function enqueue(job) {
    queue = queue.catch(() => {}).then(async () => {
      try {
        const locks = env.navigator?.locks;
        return locks?.request ? await locks.request('control-report:' + config.id, job) : await job();
      } catch { /* Reporting must not interrupt the script's primary function. */ }
    });
    return queue;
  }
  function write(token, event, detail = '') {
    if (!valid(token)) return Promise.resolve();
    return enqueue(async () => {
      if (!valid(token)) return;
      const key = KEY + token.service, old = await get(key, []);
      const rows = Array.isArray(old) ? old.filter(r => r?.account?.id !== token.account.id) : [];
      const previous = Array.isArray(old) ? old.find(r => r?.account?.id === token.account.id) : null;
      const row = {...previous, service:token.service, account:token.account, observedAt:now(), serviceVersion:version, tab};
      if (event === 'connected' || event === 'failed') row.check = {at:now(), state:event, label:clean(detail)};
      if (event === 'success') row.success = {at:now(), label:clean(detail)};
      rows.push(row); await set(key, rows.sort((a,b) => b.observedAt-a.observedAt).slice(0,10));
    });
  }
  function observe(service, identity) {
    const token = scope(service, identity); if (!token) return null;
    const signature = token.account.id + ':' + token.account.label;
    const prior = lastObservation.get(service);
    if (!prior || prior.signature !== signature || now()-prior.at >= 30000) {
      lastObservation.set(service,{signature,at:now()}); void write(token,'observed');
    }
    return token;
  }
  function record(service, identity, event, detail) { const token = scope(service,identity); return write(token,event,detail); }
  function invalidate(service,label='Credential changed; recheck required') {
    const prior=context.get(service),identity=prior?.account;
    context.set(service,{account:account(identity),generation:(prior?.generation||0)+1});
    return write(scope(service,identity),'failed',label);
  }
  async function snapshot() {
    await queue;
    const rows = (await Promise.all(services.map(s => get(KEY+s,[])))).flat();
    // Never expose arbitrary stored objects or raw errors to the library page.
    const reports = rows.filter(r => services.includes(r?.service) && Number.isFinite(r.observedAt)).map(r => {
      const result = {service:r.service, account:account(r.account), observedAt:r.observedAt, serviceVersion:clean(r.serviceVersion)};
      for (const key of ['check','success']) if (r[key] && Number.isFinite(r[key].at)) {
        result[key] = {at:r[key].at,label:clean(r[key].label)};
        if (key === 'check') result[key].state = r[key].state === 'connected' ? 'connected' : 'failed';
      }
      return result;
    });
    return {schema:1, scriptId:config.id, version, reports:reports.slice(0,40),capabilities:env.GM?.openInTab?['openUpdates']:[]};
  }
  async function command() {
    if (!probe || processing) return;
    const request = await get(KEY+'command',null);
    if (!request || request.id === lastCommand || request.action !== 'check' || !Number.isFinite(request.at) || now()-request.at > 20000 || request.at > now()+1000) return;
    lastCommand=request.id; processing=true;
    try { await probe(); } catch { /* Probes record their own sanitized outcome. */ } finally { processing=false; }
  }
  function onLibrary() {
    if (env.location?.origin !== ORIGIN || env.location?.pathname !== PATH) return false;
    const seen=new Set();
    env.addEventListener('message', async event => {
      // Firefox USERSCRIPT_WORLD wraps the source Window differently from both
      // window and unsafeWindow. The exact library origin/route is the boundary;
      // replies always go to this page, never to the requesting source window.
      if (event.origin !== ORIGIN) return;
      let req=event.data;
      if(typeof req==='string'){
        if(!req.startsWith(WIRE)||req.length>65536)return;
        try{req=JSON.parse(req.slice(WIRE.length));}catch{return;}
      }
      if(req?.channel!=='userscript-control-request'||req?.schema!==1)return;
      if (typeof req.requestId !== 'string' || !/^[a-zA-Z0-9-]{8,100}$/.test(req.requestId) || (req.scriptId && req.scriptId !== config.id)) return;
      if (!['snapshot','check','forget','updates'].includes(req.action)) return;
      if(seen.has(req.requestId))return;
      seen.add(req.requestId);if(seen.size>128)seen.delete(seen.values().next().value);
      if (req.action === 'forget') await enqueue(async () => {for (const service of services) await set(KEY+service,[]);});
      if (req.action === 'check') try { await set(KEY+'command',{id:req.requestId,action:'check',at:now()}); } catch {}
      if(req.action==='updates'&&env.GM?.openInTab){
        for(const id of (Array.isArray(req.ids)?req.ids:[]).filter(id=>typeof id==='string'&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)).slice(0,20))await env.GM.openInTab(ORIGIN+PATH+'scripts/'+id+'/script.user.js',{active:false,insert:true});
      }
      const data = await snapshot();
      // A primitive string crosses Firefox's USERSCRIPT_WORLD without exposing
      // sandbox objects to the page or requiring cloneInto/exportFunction.
      env.postMessage(WIRE+JSON.stringify({channel:'userscript-control-response',requestId:req.requestId,...data}),ORIGIN);
    });
    return true;
  }
  function intervals(page = env) {
    try {
      for (const root of page.document.querySelectorAll('[data-v-app]')) {
        const pinia = root.__vue_app__?.config?.globalProperties?.$pinia;
        const athlete = pinia?._s?.get('current-athlete')?.athlete;
        if (athlete?.id != null) return {id:String(athlete.id),label:athlete.name || athlete.firstname || 'Athlete '+athlete.id,role:'selected athlete'};
      }
    } catch {}
    return null;
  }
  function start(fn) {
    probe=fn;
    env.setInterval?.(() => {void command();},2500);
  }
  return {onLibrary,observe,scope,valid,write,record,invalidate,snapshot,intervals,start,flush:()=>queue};
}

const cc=createControlReporter({"id":"pomelo-dish-scores","version":"1.0.0","services":["pomelo"]},typeof window==='undefined'?globalThis:{Date,crypto:window.crypto,navigator:window.navigator,location:window.location,document:window.document,window,pageWindow:typeof unsafeWindow==='object'?unsafeWindow:window,addEventListener:window.addEventListener.bind(window),postMessage:window.postMessage.bind(window),setInterval:window.setInterval.bind(window),GM:typeof GM==='object'?GM:undefined,GM_info:typeof GM_info==='object'?GM_info:undefined,GM_getValue:typeof GM_getValue==='function'?GM_getValue:undefined,GM_setValue:typeof GM_setValue==='function'?GM_setValue:undefined});
if(cc.onLibrary())return;
(async function () {
  'use strict';
  const STORE='pomelo-dish-scores-v1', BADGE='pds-mine';
  // pure:start
  // Dish names are the only identity Pomelo shows on both the rating and the
  // menu pages; some carry stray spaces (e.g. "bananowo- karmelowy ").
  function dishKey(name) {
    return String(name??'').normalize('NFC').replace(/\s+/g,' ').trim().toLocaleLowerCase('pl');
  }
  function nameFromSelectLabel(label) {
    const match=/^\s*Wybierz\s+(.+)$/s.exec(String(label??''));
    return match?match[1].replace(/\s+/g,' ').trim():null;
  }
  // The rating stars look the same whether or not a dish was scored (Pomelo
  // shows five yellow stars for "not rated yet"), so the score comes from the
  // star component's React props: 0 means not rated, 1–5 is the saved score.
  function rateFromFiber(fiber) {
    for(let f=fiber,i=0;f&&i<10;f=f.return,i++) {
      const props=f.memoizedProps;
      if(props&&props.name==='rate'&&typeof props.value==='number')return validScore(props.value);
      const formik=props?.value?.values;
      if(formik&&typeof formik.rate==='number')return validScore(formik.rate);
    }
    return null;
  }
  function validScore(value) {
    return Number.isInteger(value)&&value>=1&&value<=5?value:null;
  }
  // Store shape: {[dishKey]: {name, days: {"YYYY-MM-DD": score}}}. Returns
  // true when the store changed.
  function recordScore(store,name,date,score) {
    const key=dishKey(name);
    if(!key||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!validScore(score))return false;
    const entry=store[key]||(store[key]={name:String(name).replace(/\s+/g,' ').trim(),days:{}});
    if(entry.days[date]===score)return false;
    entry.days[date]=score;
    return true;
  }
  // The score from the most recent day the dish was eaten.
  function lastScore(entry) {
    const dates=Object.keys(entry?.days||{}).filter(d=>validScore(entry.days[d])).sort();
    const date=dates[dates.length-1];
    return date?{date,score:entry.days[date]}:null;
  }
  function formatDay(date) {
    const [y,m,d]=date.split('-').map(Number);
    const month=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][m-1];
    return d+' '+month+' '+y;
  }
  // pure:end

  const isPomelo=location.hostname==='konto.pomelo.com.pl';
  if(!isPomelo)return;
  cc.observe('pomelo',null);
  cc.start(async()=>{
    const readable=!!document.querySelector('main');
    cc.record('pomelo',null,readable?'connected':'failed',readable?'Pomelo page readable; identity unavailable':'Open a signed-in Pomelo page');
  });

  let store=await GM.getValue(STORE,{});
  if(!store||typeof store!=='object')store={};
  GM.addValueChangeListener?.(STORE,(_key,_old,value,remote)=>{if(remote&&value&&typeof value==='object'){store=value;schedule();}});

  const dayOfPage=()=>location.pathname.match(/^\/(?:[a-z]{2}\/)?my-account\/my-orders\/details\/(\d{4}-\d{2}-\d{2})\//)?.[1]||null;
  // Firefox hides page-set properties behind Xray wrappers; wrappedJSObject
  // shows the page's own view. Chrome runs this script in the page world.
  function reactFiber(el) {
    try {
      const node=(el&&el.wrappedJSObject)||el;
      const key=Object.keys(node).find(k=>k.startsWith('__reactFiber$'));
      return key?node[key]:null;
    } catch { return null; }
  }
  function ratedDishName(stars) {
    for(let node=stars.parentElement;node&&node!==document.body;node=node.parentElement) {
      const tiles=node.querySelectorAll('.product-tile-v2');
      if(tiles.length>1)return null;
      if(tiles.length===1) {
        const tile=tiles[0];
        return (tile.querySelector('.product-tile-v2__content > div')?.textContent||tile.querySelector('img[alt]')?.alt||'').trim()||null;
      }
    }
    return null;
  }

  let saving=Promise.resolve();
  function collectScores() {
    const date=dayOfPage();
    if(!date)return;
    const found=[];
    for(const stars of document.querySelectorAll('[data-cy="RatingStars_div"]')) {
      const score=rateFromFiber(reactFiber(stars)), name=ratedDishName(stars);
      if(score&&name)found.push({name,score});
    }
    if(!found.some(({name,score})=>store[dishKey(name)]?.days?.[date]!==score))return;
    saving=saving.then(async()=>{
      const latest=await GM.getValue(STORE,{});
      const next=latest&&typeof latest==='object'?latest:{};
      let changed=false;
      for(const {name,score} of found)changed=recordScore(next,name,date,score)||changed;
      store=next;
      if(changed)await GM.setValue(STORE,next);
      schedule();
    }).catch(()=>{});
  }

  function badgeHost(button) {
    const card=button.closest('.product-tile-v2,[data-cy="DishListRow_article"],[data-cy="DetailedMenuColumn_div"]');
    return card?.querySelector('.product-tile-v2__image,[data-cy="DishListRowImage_div"]')||null;
  }
  function renderBadges() {
    for(const button of document.querySelectorAll('main button[role="radio"][aria-label^="Wybierz "]')) {
      const host=badgeHost(button);
      if(!host)continue;
      const last=lastScore(store[dishKey(nameFromSelectLabel(button.getAttribute('aria-label')))]);
      let badge=host.querySelector(':scope > .'+BADGE);
      if(!last){badge?.remove();continue;}
      const text='You ★ '+last.score, title='Your score on '+formatDay(last.date);
      if(badge&&badge.textContent===text&&badge.title===title)continue;
      if(!badge) {
        badge=document.createElement('span');
        badge.className=BADGE;
        badge.style.cssText='position:absolute;top:8px;left:8px;z-index:2;display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 8px;border-radius:6px;background:#1f2937;color:#fff;font:500 14px/1 Rubik,system-ui,sans-serif;white-space:nowrap;pointer-events:auto';
        if(getComputedStyle(host).position==='static')host.style.position='relative';
        host.append(badge);
      }
      const star=document.createElement('span');
      star.style.color='#eab308';
      star.textContent='★';
      badge.replaceChildren('You ',star,' '+last.score);
      badge.title=title;
    }
  }

  let timer=0;
  function schedule() {
    clearTimeout(timer);
    timer=setTimeout(()=>{collectScores();renderBadges();},250);
  }
  new MutationObserver(schedule).observe(document.body,{childList:true,subtree:true});
  // Clicking a star changes React state without always changing the DOM.
  document.addEventListener('click',()=>setTimeout(schedule,600),true);
  setInterval(()=>{if(dayOfPage())schedule();},3000);
  schedule();
})();
})();
