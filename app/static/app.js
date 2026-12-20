'use strict';
const $ = id => document.getElementById(id);
let token = '', profile = null, capture = null;
let lastCodeQuestion = '', lastCodeAnswer = '', photoURLs = [];
let installPrompt = null;
let session = new AbortController();
let photoLoad = null;
let sending = false;
let statusTimer;
let statusVersion=0;
function checkSession(signal) {
  if (signal.aborted) throw new DOMException('Session ended', 'AbortError');
}
function notice(text, error=false) { $('notice').textContent=text; $('notice').className=error?'error':''; }
async function api(path, options={}) {
  const signal = session.signal;
  const headers = {...options.headers};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body && !(options.body instanceof FormData)) {headers['Content-Type']='application/json'; options.body=JSON.stringify(options.body);}
  const response = await fetch(path, {signal, ...options, headers, credentials:'omit'});
  checkSession(signal);
  if (!response.ok) {
    const data = await response.json().catch(()=>({detail:'Request failed.'}));
    checkSession(signal);
    if(response.status===401 && !path.startsWith('/auth/login')) signedOut();
    throw new Error(typeof data.detail==='string'?data.detail:'Please check the form fields.');
  }
  return response;
}
async function json(path, options) {
  const signal=session.signal;
  const data=await (await api(path,options)).json();
  checkSession(signal);
  return data;
}
function run(handler) {return async event => {event?.preventDefault(); const button=event?.submitter||((event?.currentTarget?.tagName==='BUTTON')?event.currentTarget:null); if(button)button.disabled=true; try{notice('Working…'); await handler(event); if($('notice').textContent==='Working…')notice('Done.');}catch(e){if(e.name!=='AbortError')notice(e.message,true);}finally{if(button)button.disabled=false;}};}
function signedOut() {
  session.abort();
  session=new AbortController();
  photoLoad?.abort();
  clearTimeout(statusTimer);
  $('model-summary').textContent='Checking local models...';
  $('model-info').textContent='';
  $('code-document').replaceChildren();
  $('save-lesson').hidden=true;
  $('workspace').querySelectorAll('form').forEach(form=>form.reset());
  token='';profile=null;cancelVoice();$('voice-overflow').hidden=true;window.speechSynthesis?.cancel();$('auth').hidden=false;$('workspace').hidden=true;$('logout').hidden=true;$('identity').textContent='Not signed in';['messages','memory-list','image-list','lesson-list','code-list','code-answer','photo-answer','mfa-secret'].forEach(id=>$(id).replaceChildren());photoURLs.forEach(URL.revokeObjectURL);photoURLs=[];lastCodeAnswer='';lastCodeQuestion='';document.querySelectorAll('textarea').forEach(t=>t.value='');}
async function signedIn(data) {token=data.access_token;let historyRows;[profile,historyRows]=await Promise.all([json('/auth/me'),json('/conversations')]);$('auth').hidden=true;$('workspace').hidden=false;$('logout').hidden=false;$('identity').textContent=profile.username+' · '+profile.clearance;$('clearance-badge').textContent=profile.clearance;$('password').value='';$('otp').value='';$('auto-collect').checked=profile.auto_collect;$('mfa-status').textContent=profile.mfa_enabled?'MFA is enabled.':'MFA is not enabled yet.';const list=$('messages');
  list.replaceChildren(...historyRows.map(m=>makeBubble(m.speaker,m.message)));
  switchTab('chat');
  list.scrollTop=list.scrollHeight;
  refreshModels();
  api("/voice/prepare",{method:"POST"}).catch(()=>{});
  notice('Welcome, '+profile.username+'.');}
function credentials(){return {username:$('username').value,password:$('password').value,otp:$('otp').value||null};}
$('auth-form').addEventListener('submit',run(async()=>signedIn(await json('/auth/login',{method:'POST',body:credentials()}))));
$('register').addEventListener('click',run(async()=>{if(!$('auth-form').reportValidity())return;await signedIn(await json('/auth/register',{method:'POST',body:credentials()}));}));
$('logout').addEventListener('click',run(async()=>{await api('/auth/logout',{method:'POST'});signedOut();notice('Signed out.');}));
function makeBubble(speaker,text){const el=document.createElement('div');el.className='bubble'+(speaker==='User'?' user':'');const label=document.createElement('small');label.textContent=speaker==='User'?'You':'Athena';el.append(label,document.createTextNode(text));return el;}
function speak(text){if(!$('read-aloud').checked)return;const synth=window.speechSynthesis;if(!synth){notice('Speech output is not supported in this browser.',true);return;}const voice=synth.getVoices().find(v=>v.localService&&v.lang.startsWith('en'))||synth.getVoices().find(v=>v.localService);if(!voice){notice('No local speech voice found. Install a Windows speech voice.',true);return;}synth.cancel();const utterance=new SpeechSynthesisUtterance(text);utterance.voice=voice;synth.speak(utterance);}
$('message').addEventListener('keydown',event=>{
  if(event.key==='Enter' && !event.shiftKey && !event.isComposing &&
      !event.repeat && matchMedia('(pointer:fine)').matches) {
    event.preventDefault();
    if(!sending) $('chat-form').requestSubmit();
  }
});
$('chat-form').addEventListener('submit',run(async()=>{
  const input=$('message'), list=$('messages'), signal=session.signal;
  const message=input.value.trim();
  if(!message || sending || capture)return;
  sending=true;
  $('record').disabled=true;
  $('clear-chat').disabled=true;
  const own=makeBubble('User',message);
  const pending=makeBubble('AI','Thinking...');
  pending.classList.add('pending');
  list.append(own,pending);
  list.scrollTop=list.scrollHeight;
  input.value='';
  input.focus();
  try {
    const result=await json('/chat',{method:'POST',body:{message}});
    checkSession(signal);
    const atEnd=list.scrollHeight-list.scrollTop-list.clientHeight<80;
    pending.replaceWith(makeBubble('AI',result.response));
    if(atEnd) list.scrollTop=list.scrollHeight;
    notice(result.memory_action?'Memory '+result.memory_action+'.':'Reply ready.');
    speak(result.response);
  } catch(error) {
    pending.remove();
    if(!signal.aborted){
      own.querySelector('small').textContent='You (reply unavailable)';
      if(!input.value) input.value=message;
    }
    throw error;
  } finally {
    sending=false;
    $('record').disabled=false;
    $('clear-chat').disabled=false;
  }
}));
$('clear-chat').addEventListener('click',run(async()=>{if(!confirm('Clear your conversation history? Stored facts are kept separately.'))return;await api('/conversations',{method:'DELETE'});$('messages').replaceChildren();}));
function releaseMic(job) {
  clearInterval(job.clock);
  clearTimeout(job.limit);
  job.stream?.getTracks().forEach(track=>track.stop());
}
function finishVoice(job) {
  releaseMic(job);
  if(capture!==job)return;
  capture=null;
  $('record').disabled=false;
  $('record').textContent='Record voice';
  $('record').classList.remove('recording');
  $('voice-cancel').hidden=true;
  $('voice-language').disabled=false;
  $('voice-hints').disabled=false;
  $('chat-form').querySelector('[type=submit]').disabled=false;
}
function cancelVoice(){
  const job=capture;
  if(!job)return;
  job.controller.abort();
  if(job.rec?.state==='recording')job.rec.stop();
  finishVoice(job);
  notice('Recording cancelled.');
}
$('voice-cancel').addEventListener('click',cancelVoice);
window.addEventListener('pagehide',cancelVoice);
async function insertSpeech(job) {
  releaseMic(job);
  if(job!==capture)return;
  $('record').disabled=true;
  $('record').textContent='Transcribing...';
  notice('Recognizing speech locally...');
  try {
    const body=new FormData();
    body.append('file',new Blob(job.chunks,{type:job.rec.mimeType}),'speech');
    body.append('language',$('voice-language').value);
    body.append('hints',$('voice-hints').value.trim());
    const result=await json('/voice/transcribe',{method:'POST',body,signal:job.controller.signal});
    if(job!==capture)return;
    const input=$('message');
    if(!result.text){notice('No speech detected. Try speaking closer to the microphone.');return;}
    const next=[input.value.trimEnd(),result.text].filter(Boolean).join(' ');
    if(next.length>input.maxLength){
      $('voice-overflow').hidden=false;
      $('voice-overflow').value=result.text;
      notice('Draft is full. Copy the transcript below.',true);
      return;
    }
    input.value=next;
    input.focus();
    input.setSelectionRange(next.length,next.length);
    input.scrollTop=input.scrollHeight;
    notice('Review the transcript, then send.');
  } catch(e){
    if(capture===job)notice(e.message,true);
  } finally {finishVoice(job);}
}
$('record').addEventListener('click',async()=>{
  if(capture){
    if(capture.rec?.state==='recording')capture.rec.stop();
    return;
  }
  if(sending || !token)return;
  if(!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder){
    notice('Use localhost or HTTPS in a browser with microphone support.',true);
    return;
  }
  window.speechSynthesis?.cancel();
  const job=capture={controller:new AbortController(),chunks:[]};
  $('record').disabled=true;
  $('voice-language').disabled=true;
  $('voice-hints').disabled=true;
  $('voice-cancel').hidden=false;
  $('chat-form').querySelector('[type=submit]').disabled=true;
  notice('Waiting for microphone access...');
  try {
    job.stream=await navigator.mediaDevices.getUserMedia({audio:{
      channelCount:{ideal:1},echoCancellation:true,noiseSuppression:true,autoGainControl:true
    }});
    if(capture!==job){releaseMic(job);return;}
    const mimeType=['audio/webm;codecs=opus','audio/webm','audio/mp4'].find(x=>MediaRecorder.isTypeSupported(x));
    const rec=job.rec=new MediaRecorder(job.stream,mimeType?{mimeType}:{});
    rec.ondataavailable=e=>{if(e.data.size && capture===job)job.chunks.push(e.data);};
    rec.onerror=()=>{if(capture===job){cancelVoice();notice('Recording interrupted. Try again.',true);}};
    rec.onstop=()=>insertSpeech(job);
    rec.start();
    const start=performance.now();
    $('record').disabled=false;
    $('record').classList.add('recording');
    const tick=()=>{$('record').textContent='Stop recording ('+Math.floor((performance.now()-start)/1000)+'s)';};
    tick();
    job.clock=setInterval(tick,500);
    job.limit=setTimeout(()=>{if(rec.state==='recording')rec.stop();},89000);
    notice('Listening. Stop when you finish speaking.');
  } catch(e){
    if(capture===job)notice(e.name==='NotAllowedError'?'Allow microphone access to record.':'Microphone unavailable. Check your input device.',true);
    finishVoice(job);
  }
});
function card(title,text){const el=document.createElement('article');el.className='card';const h=document.createElement('h3');h.textContent=title;const p=document.createElement('p');p.textContent=text;el.append(h,p);return el;}
function action(label,fn){const b=document.createElement('button');b.className='secondary';b.textContent=label;b.addEventListener('click',run(fn));return b;}
async function loadMemories(){const rows=await json('/memories');$('memory-list').replaceChildren();if(!rows.length)$('memory-list').textContent='No active memories yet. Try “I enjoy Python.”';rows.forEach(r=>{const el=card(r.relation.replaceAll('_',' '),r.value);el.append(action('Forget',async()=>{await api('/memories/'+r.id,{method:'DELETE'});await loadMemories();}));$('memory-list').append(el);});}
$('refresh-memories').addEventListener('click',run(loadMemories));
async function loadPhotos(){
  photoLoad?.abort();
  const controller=photoLoad=new AbortController();
  const signal=controller.signal;
  const rows=await json('/images',{signal});
  checkSession(signal);
  photoURLs.forEach(URL.revokeObjectURL);
  photoURLs=[];
  const list=$('image-list');
  const queue=[];
  let active=0;
  async function pump(){
    while(!signal.aborted && active<3 && queue.length){
      const img=queue.shift();
      active++;
      try{
        const blob=await (await api('/images/'+img.dataset.id+'/content',{signal})).blob();
        if(signal.aborted || !img.isConnected)continue;
        img.src=URL.createObjectURL(blob);
        photoURLs.push(img.src);
      }catch(error){
        if(!signal.aborted)img.alt='Preview unavailable';
      }finally{active--;}
    }
  }
  const observer=new IntersectionObserver(entries=>{
    for(const entry of entries)if(entry.isIntersecting){
      observer.unobserve(entry.target);
      queue.push(entry.target);
    }
    for(let i=0;i<3;i++)pump();
  },{rootMargin:'320px'});
  signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  list.replaceChildren(...rows.map(r=>{
    const el=card('Picture '+r.id,r.caption);
    const img=document.createElement('img');
    img.alt=r.caption;
    img.dataset.id=r.id;
    img.decoding='async';
    el.prepend(img);
    el.append(action('Delete picture',async()=>{
      if(!confirm('Delete this stored picture and caption?'))return;
      await api('/images/'+r.id,{method:'DELETE'});
      el.remove();
      observer.unobserve(img);
      if(img.src)URL.revokeObjectURL(img.src);
    }));
    observer.observe(img);
    return el;
  }));
  if(!rows.length) list.textContent='No saved pictures yet.';
}
$('image-form').addEventListener('submit',run(async()=>{const file=$('image-file').files[0];if(file.size>8*1024*1024)throw new Error('Pictures must be under 8 MB.');const body=new FormData();body.append('file',file);body.append('caption',$('image-caption').value);body.append('describe',$('describe-image').checked);await api('/images',{method:'POST',body});$('image-form').reset();await loadPhotos();}));
$('photo-question').addEventListener('submit',run(async()=>{$('photo-answer').textContent=(await json('/images/ask',{method:'POST',body:{message:$('photo-query').value}})).response;}));
async function loadCode(){const rows=await json('/code');$('code-document').replaceChildren(new Option('No saved reference',''));$('code-list').replaceChildren();for(const r of rows){$('code-document').append(new Option(r.name,r.id));const el=card(r.name,r.content.slice(0,140));el.append(action('Open',async()=>{$('code-name').value=r.name;$('code-content').value=r.content;$('code-document').value=r.id;}),action('Delete',async()=>{await api('/code/'+r.id,{method:'DELETE'});await loadCode();}));$('code-list').append(el);}}
$('code-file').addEventListener('change',run(async()=>{const file=$('code-file').files[0];if(!file)return;if(file.size>50000)throw new Error('Load a source file under 50 KB.');$('code-name').value=file.name;$('code-content').value=await file.text();}));
$('code-form').addEventListener('submit',run(async()=>{const result=await json('/code',{method:'POST',body:{name:$('code-name').value,content:$('code-content').value}});await loadCode();$('code-document').value=result.id;}));
$('code-question').addEventListener('submit',run(async()=>{lastCodeQuestion=$('code-query').value;const result=await json('/code/ask',{method:'POST',body:{message:lastCodeQuestion,level:$('code-level').value,document_id:Number($('code-document').value)||null}});lastCodeAnswer=result.response;$('code-answer').textContent=result.response;$('save-lesson').hidden=false;}));
$('save-lesson').addEventListener('click',run(async()=>{await switchTab('learning');$('lesson-prompt').value=lastCodeQuestion;$('lesson-answer').value=lastCodeAnswer;$('lesson-level').value=$('code-level').value;$('lesson-approved').checked=false;notice('Check and correct the answer before approving it.');}));
async function loadLessons(){const rows=await json('/learning/examples');$('lesson-list').replaceChildren();rows.forEach(r=>{const el=card((r.approved?'Approved · ':'Review needed · ')+r.level,r.prompt);const answer=document.createElement('details');const summary=document.createElement('summary');summary.textContent='Read answer';const p=document.createElement('p');p.className='answer';p.textContent=r.answer;answer.append(summary,p);el.append(answer,action(r.approved?'Unapprove':'Approve',async()=>{await api('/learning/examples/'+r.id,{method:'PATCH',body:{approved:!r.approved}});await loadLessons();}),action('Delete',async()=>{await api('/learning/examples/'+r.id,{method:'DELETE'});await loadLessons();}));$('lesson-list').append(el);});}
$('lesson-form').addEventListener('submit',run(async()=>{await api('/learning/examples',{method:'POST',body:{prompt:$('lesson-prompt').value,answer:$('lesson-answer').value,level:$('lesson-level').value,approved:$('lesson-approved').checked}});$('lesson-form').reset();await loadLessons();}));
$('auto-collect').addEventListener('change',run(async()=>{await api('/learning/collection',{method:'PUT',body:{enabled:$('auto-collect').checked}});}));
$('import-history').addEventListener('click',run(async()=>{const result=await json('/learning/import-history',{method:'POST'});await loadLessons();notice(result.imported+' previous answers added for review.');}));
$('export-lessons').addEventListener('click',run(async()=>{const blob=await(await api('/learning/export')).blob();if(!blob.size)throw new Error('Approve some examples first.');const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='athena-user-'+profile.id+'.jsonl';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}));
$('mfa-setup').addEventListener('click',run(async()=>{const data=await json('/auth/mfa/setup',{method:'POST',body:{password:$('mfa-password').value}});$('mfa-secret').textContent='Enter this setup key into your authenticator app: '+data.secret;}));
$('mfa-form').addEventListener('submit',run(async()=>{const data=await json('/auth/mfa/confirm',{method:'POST',body:{password:$('mfa-password').value,otp:$('mfa-code').value}});token=data.access_token;$('mfa-secret').textContent='';$('mfa-form').reset();$('mfa-status').textContent='MFA is enabled.';}));
async function switchTab(name){if(name!=='chat' && capture)cancelVoice();if(name!=='photos')photoLoad?.abort();if(!token){notice('Sign in first.');return;}document.querySelectorAll('.tab').forEach(t=>t.hidden=t.id!=='tab-'+name);document.querySelectorAll('nav button').forEach(b=>b.classList.toggle('active',b.dataset.tab===name));if(name==='memories')await loadMemories();if(name==='photos')await loadPhotos();if(name==='code')await loadCode();if(name==='learning')await loadLessons();}
document.querySelectorAll('nav button').forEach(b=>b.addEventListener('click',run(()=>switchTab(b.dataset.tab))));

async function refreshModels(){
  clearTimeout(statusTimer);
  const version=++statusVersion;
  if(!token)return;
  const signal=session.signal;
  try{
    const state=await json('/models/status');
    if(version!==statusVersion)return;
    const names={chat:'Chat',memory:'Memory search',vision:'Picture descriptions',voice:'Voice'};
    const missing=Object.keys(names).filter(k=>!state[k]).map(k=>names[k]);
    $('model-summary').textContent=missing.length?'Model setup incomplete':'Local models installed';
    $('model-info').textContent=(state.ollama?'Ollama connected. ':'Ollama unavailable. ')+
      (missing.length?'Check setup for '+missing.join(', ')+'. Run Setup-Athena.cmd after installing Ollama.':'All four models detected.');
    if(missing.length)statusTimer=setTimeout(refreshModels,60000);
  }catch(error){
    if(!signal.aborted && version===statusVersion){
      $('model-summary').textContent='Model status unknown';
      $('model-info').textContent='Check the local server, then retry.';
    }
  }
}
$('check-models').addEventListener('click',run(refreshModels));
function updateConnection(){
  $('connection').textContent=navigator.onLine?'Online':'Offline';
  $('connection').classList.toggle('offline',!navigator.onLine);
}
window.addEventListener('online',updateConnection);
window.addEventListener('offline',updateConnection);
updateConnection();
window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();installPrompt=event;$('install-app').hidden=false;});
$('install-app').addEventListener('click',async()=>{if(!installPrompt)return;installPrompt.prompt();await installPrompt.userChoice;installPrompt=null;$('install-app').hidden=true;});
window.addEventListener('appinstalled',()=>{installPrompt=null;$('install-app').hidden=true;notice('Athena is installed.');});
if('serviceWorker' in navigator){window.addEventListener('load',()=>navigator.serviceWorker.register('/service-worker.js').catch(()=>notice('App installation is unavailable in this browser.',true)));}
