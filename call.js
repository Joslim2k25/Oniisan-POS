// ══════ TEAM CALL: voice calls inside Oniisan POS (owner/admin ↔ cashier POS ↔ kitchen) ══════
// Loaded by index.html (POS/admin) and kitchen.html after the Team Chat code. Uses the page's `sb` (Supabase client),
// `tcMe()` (this screen's name) and `currentRole`.
// How it works: every open screen joins the Supabase Realtime channel "oniisan-call" and announces itself (presence),
// so the 📞 list shows who is online. A call is a direct WebRTC audio connection between the two browsers; the
// Realtime channel only carries the set-up messages (offer/answer/ICE). Nothing is recorded or stored.
// A missed call leaves a "📞 Missed call" message in Team Chat.
(function(){
  if(window.__oniCall)return;window.__oniCall=true;
  const ICE=[{urls:['stun:stun.l.google.com:19302','stun:stun1.l.google.com:19302','stun:stun.cloudflare.com:3478']}];
  const RING_MS=45000;
  // A fresh id for every page load. (Not sessionStorage: the POS opens the kitchen with window.open, which copies
  // sessionStorage, so both screens got the same id and could not see each other.)
  const myId=(crypto.randomUUID?crypto.randomUUID():Math.random().toString(36).slice(2)+Date.now().toString(36)).slice(0,12);
  const myName=()=>{try{return tcMe();}catch(e){return 'Oniisan';}};
  const myRole=()=>{try{return currentRole||'';}catch(e){return '';}};
  const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const roleIcon=r=>r==='kitchen'?'🍳':(r==='admin'||r==='owner')?'👑':'🧾';

  let ch=null,joined=false,peers={};          // peers: id -> {name, role}
  let call=null;                              // {id, peerId, peerName, pc, stream, dir, state, timer, pendingIce:[]}
  let ringCtx=null,ringTimer=null;

  // ---------- UI ----------
  function ensureUi(){
    if(document.getElementById('callOverlay'))return;
    const st=document.createElement('style');st.textContent=`
#callBtn{position:fixed;right:14px;bottom:76px;z-index:201;background:#1e8449;color:#fff;border:0;border-radius:28px;padding:12px 16px;font-weight:900;font-size:13px;box-shadow:0 4px 14px rgba(0,0,0,.35);cursor:pointer;display:none}
#callPick{display:none;position:fixed;right:14px;bottom:132px;z-index:1001;width:min(300px,calc(100vw - 28px));background:#fff;border-radius:14px;box-shadow:0 10px 40px rgba(0,0,0,.35);overflow:hidden;font-family:inherit}
#callPick .h{background:#1e8449;color:#fff;padding:10px 14px;font-weight:900;font-size:14px;display:flex;justify-content:space-between;align-items:center}
#callPick .h button{background:none;border:0;color:#fff;font-size:20px;cursor:pointer}
#callPick .who{display:flex;align-items:center;gap:10px;width:100%;text-align:left;padding:12px 14px;border:0;border-bottom:1px solid #eee;background:#fff;font-size:15px;font-weight:700;cursor:pointer;color:#1a1a1a}
#callPick .who:hover{background:#f2faf5}
#callPick .who span{margin-left:auto;font-size:20px}
#callPick .none{padding:16px;color:#888;font-size:13px;text-align:center}
#callOverlay{display:none;position:fixed;inset:0;z-index:100000;background:rgba(10,20,15,.92);color:#fff;align-items:center;justify-content:center;flex-direction:column;gap:14px;font-family:inherit;text-align:center;padding:20px}
#callOverlay .av{width:96px;height:96px;border-radius:50%;background:#1e8449;display:flex;align-items:center;justify-content:center;font-size:44px}
#callOverlay.ringing .av{animation:callPulse 1s infinite}
@keyframes callPulse{0%{box-shadow:0 0 0 0 rgba(46,204,113,.7)}100%{box-shadow:0 0 0 28px rgba(46,204,113,0)}}
@media(prefers-reduced-motion:reduce){#callOverlay.ringing .av{animation:none}}
#callOverlay .nm{font-size:26px;font-weight:900}
#callOverlay .stt{font-size:15px;opacity:.85;min-height:1.2em}
#callOverlay .btns{display:flex;gap:28px;margin-top:10px}
#callOverlay .btns button{width:72px;height:72px;border-radius:50%;border:0;font-size:30px;cursor:pointer;color:#fff}
#callOverlay .ans{background:#27ae60}#callOverlay .end{background:#e74c3c}#callOverlay .mute{background:#555}
#callOverlay .lbl{font-size:12px;opacity:.8;margin-top:6px}`;
    document.head.appendChild(st);
    const b=document.createElement('button');b.id='callBtn';b.textContent='📞 Tawag';b.onclick=togglePick;document.body.appendChild(b);
    const p=document.createElement('div');p.id='callPick';document.body.appendChild(p);
    const o=document.createElement('div');o.id='callOverlay';o.setAttribute('role','dialog');o.setAttribute('aria-live','assertive');
    o.innerHTML=`<div class="av" id="callAv">📞</div><div class="nm" id="callNm"></div><div class="stt" id="callStt"></div>
      <div class="btns" id="callBtns"></div><audio id="callAudio" autoplay playsinline></audio>`;
    document.body.appendChild(o);
  }
  function renderPick(){
    const p=document.getElementById('callPick');if(!p)return;
    const list=Object.entries(peers).filter(([id])=>id!==myId);
    p.innerHTML=`<div class="h">📞 Sino ang tatawagan?<button onclick="document.getElementById('callPick').style.display='none'" aria-label="Isara">×</button></div>`+
      (list.length?list.map(([id,v])=>`<button class="who" data-id="${esc(id)}">${String(v.name||'').startsWith(roleIcon(v.role))?'':roleIcon(v.role)+' '}${esc(v.name)}<span>📞</span></button>`).join('')
        :`<div class="none">Walang ibang naka-online ngayon.<br>Kailangang bukas ang POS o Kitchen screen para matawagan.</div>`);
    p.querySelectorAll('.who').forEach(el=>el.onclick=()=>{p.style.display='none';startCall(el.dataset.id);});
  }
  function togglePick(){const p=document.getElementById('callPick');const show=p.style.display!=='block';renderPick();p.style.display=show?'block':'none';}
  function showOverlay(name,role,status,buttons,ringing){
    ensureUi();const o=document.getElementById('callOverlay');o.style.display='flex';o.classList.toggle('ringing',!!ringing);
    document.getElementById('callAv').textContent=roleIcon(role);
    document.getElementById('callNm').textContent=name;document.getElementById('callStt').textContent=status;
    const bx=document.getElementById('callBtns');bx.innerHTML='';
    buttons.forEach(([cls,icon,label,fn])=>{const w=document.createElement('div');const btn=document.createElement('button');btn.className=cls;btn.textContent=icon;btn.setAttribute('aria-label',label);btn.onclick=fn;
      const l=document.createElement('div');l.className='lbl';l.textContent=label;w.appendChild(btn);w.appendChild(l);bx.appendChild(w);});
  }
  function setStatus(t){const e=document.getElementById('callStt');if(e)e.textContent=t;}
  function hideOverlay(){const o=document.getElementById('callOverlay');if(o){o.style.display='none';o.classList.remove('ringing');}}

  // ---------- ringtone (loud, repeats while ringing) ----------
  // Incoming: loud, piercing double-ring (square waves around 1.4-1.9 kHz, where ears are most sensitive), pushed
  // through a compressor + soft clipper so it plays at full loudness. Outgoing: a soft ring-back tone.
  let ringOut=null;
  function ringOut_(c){
    if(ringOut)return ringOut;
    const comp=c.createDynamicsCompressor();comp.threshold.value=-30;comp.knee.value=0;comp.ratio.value=20;comp.attack.value=0;comp.release.value=.1;
    const clip=c.createWaveShaper();const n=1024,curve=new Float32Array(n);for(let i=0;i<n;i++){const x=i*2/n-1;curve[i]=Math.tanh(3*x);}clip.curve=curve;
    const master=c.createGain();master.gain.value=1;
    comp.connect(clip);clip.connect(master);master.connect(c.destination);ringOut=comp;return comp;
  }
  function ringOnce(incoming){
    try{ringCtx=ringCtx||new (window.AudioContext||window.webkitAudioContext)();const c=ringCtx;if(c.state==='suspended')c.resume();
      if(incoming){
        const out=ringOut_(c);
        // two "brrring" bursts: each burst alternates 1400/1900 Hz every 50 ms for 0.6 s
        [0,0.9].forEach(b=>{for(let k=0;k<12;k++){const t=b+k*0.05,f=k%2?1900:1400;
          const o=c.createOscillator(),g=c.createGain();o.type='square';o.frequency.value=f;
          g.gain.setValueAtTime(0,c.currentTime+t);g.gain.linearRampToValueAtTime(1,c.currentTime+t+.005);g.gain.setValueAtTime(1,c.currentTime+t+.045);g.gain.linearRampToValueAtTime(0,c.currentTime+t+.05);
          o.connect(g);g.connect(out);o.start(c.currentTime+t);o.stop(c.currentTime+t+.055);}});
      }else{
        [440,480].forEach(f=>{const o=c.createOscillator(),g=c.createGain();o.type='sine';o.frequency.value=f;
          g.gain.setValueAtTime(.0001,c.currentTime);g.gain.exponentialRampToValueAtTime(.12,c.currentTime+.05);g.gain.setValueAtTime(.12,c.currentTime+1.2);g.gain.exponentialRampToValueAtTime(.0001,c.currentTime+1.3);
          o.connect(g);g.connect(c.destination);o.start();o.stop(c.currentTime+1.35);});
      }
    }catch(e){}
  }
  function ringStart(incoming){ringStop();ringOnce(incoming);if(incoming)try{navigator.vibrate&&navigator.vibrate([600,200,600,200,600]);}catch(e){}ringTimer=setInterval(()=>ringOnce(incoming),incoming?2200:4000);}
  function ringStop(){if(ringTimer)clearInterval(ringTimer);ringTimer=null;try{navigator.vibrate&&navigator.vibrate(0);}catch(e){}}

  // ---------- signalling ----------
  function send(type,to,data){if(ch)ch.send({type:'broadcast',event:'sig',payload:Object.assign({type,to,from:myId,fromName:myName(),fromRole:myRole(),callId:call&&call.id},data||{})});}
  function join(){
    if(joined||typeof sb==='undefined')return;joined=true;
    ch=sb.channel('oniisan-call',{config:{presence:{key:myId},broadcast:{self:false}}});
    ch.on('presence',{event:'sync'},()=>{const s=ch.presenceState();peers={};Object.entries(s).forEach(([id,arr])=>{const v=arr&&arr[arr.length-1];if(v)peers[id]={name:v.name,role:v.role};});
        if(document.getElementById('callPick')?.style.display==='block')renderPick();})
      .on('broadcast',{event:'sig'},({payload})=>{if(payload&&payload.to===myId)onSig(payload);})
      .subscribe(st=>{if(st==='SUBSCRIBED')ch.track({name:myName(),role:myRole()});});
  }
  // keep the announced name current (e.g. after a cashier logs in)
  let lastName='';setInterval(()=>{if(ch&&joined){const n=myName();if(n!==lastName){lastName=n;try{ch.track({name:n,role:myRole()});}catch(e){}}}},5000);

  // ---------- playback ----------
  // Browsers block sound that starts before the person taps the screen. The callee's audio arrives while it is still
  // ringing (before "Sagutin"), so we (re)start playback inside the tap, and show a "tap to hear" button if still blocked.
  function playRemote(){
    const a=document.getElementById('callAudio');if(!a||!a.srcObject)return;
    a.muted=false;a.volume=1;
    const pr=a.play&&a.play();
    if(pr&&pr.catch)pr.then(()=>hideHear()).catch(()=>showHear());
  }
  function showHear(){
    if(document.getElementById('callHear'))return;
    const b=document.createElement('button');b.id='callHear';b.textContent='🔊 I-tap para marinig';
    b.style.cssText='margin-top:6px;background:#f1c40f;color:#000;border:0;border-radius:22px;padding:12px 20px;font-weight:900;font-size:16px;cursor:pointer';
    b.onclick=()=>playRemote();document.getElementById('callOverlay').appendChild(b);
  }
  function hideHear(){const b=document.getElementById('callHear');if(b)b.remove();}

  // ---------- WebRTC ----------
  function newPc(){
    const pc=new RTCPeerConnection({iceServers:ICE});
    pc.onicecandidate=e=>{if(e.candidate&&call)send('ice',call.peerId,{c:e.candidate.toJSON()});};
    pc.ontrack=e=>{const a=document.getElementById('callAudio');if(a&&a.srcObject!==e.streams[0]){a.srcObject=e.streams[0];}if(call&&call.state!=='ringing')playRemote();};
    pc.onconnectionstatechange=()=>{if(!call)return;const s=pc.connectionState;
      if(s==='connected'){call.state='live';setStatus('Kausap ngayon');startClock();playRemote();}
      else if(s==='failed'){setStatus('Hindi makakonekta. Subukan ulit, o mag-chat muna.');setTimeout(()=>endCall(true),2500);}
      else if(s==='disconnected'){setStatus('Mahina ang koneksyon…');}};
    return pc;
  }
  async function getMic(){
    try{const st=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
      const tr=st.getAudioTracks()[0];if(!tr||tr.readyState!=='live'||tr.muted)setTimeout(()=>setStatus('⚠️ Walang naririnig sa mic ng device na ito. I-check ang mikropono.'),1500);
      return st;}
    catch(e){alert('Hindi magamit ang mikropono.\n\nPayagan ang "Microphone" para sa site na ito (i-tap ang 🔒 sa address bar), at siguraduhing may mic ang device.');return null;}
  }
  let clock=null;function startClock(){const t0=Date.now();stopClock();clock=setInterval(()=>{const s=Math.floor((Date.now()-t0)/1000);setStatus('Kausap ngayon · '+Math.floor(s/60)+':'+String(s%60).padStart(2,'0'));},1000);}
  function stopClock(){if(clock)clearInterval(clock);clock=null;}
  function liveButtons(){return [['mute','🎙️','Mute',toggleMute],['mute','🔊','Lakasan',()=>playRemote()],['end','📵','Ibaba',()=>endCall(true)]];}
  function toggleMute(e){if(!call||!call.stream)return;const tr=call.stream.getAudioTracks()[0];tr.enabled=!tr.enabled;const b=e.currentTarget;b.textContent=tr.enabled?'🎙️':'🔇';b.nextSibling&&(b.parentNode.querySelector('.lbl').textContent=tr.enabled?'Mute':'Naka-mute');}

  async function startCall(peerId){
    if(call){alert('May kasalukuyang tawag pa.');return;}
    const peer=peers[peerId];if(!peer){alert('Wala na siya sa online.');return;}
    const stream=await getMic();if(!stream)return;
    call={id:Math.random().toString(36).slice(2,10),peerId,peerName:peer.name,peerRole:peer.role,dir:'out',state:'calling',stream,pendingIce:[]};
    call.pc=newPc();stream.getTracks().forEach(t=>call.pc.addTrack(t,stream));
    showOverlay(peer.name,peer.role,'Tumatawag…',[['end','📵','Kanselahin',()=>endCall(true)]],false);
    ringStart(false);
    const offer=await call.pc.createOffer();await call.pc.setLocalDescription(offer);
    send('offer',peerId,{sdp:{type:call.pc.localDescription.type,sdp:call.pc.localDescription.sdp}});
    call.timer=setTimeout(()=>{if(call&&call.state==='calling'){setStatus('Walang sumagot.');missedNote(call.peerName);setTimeout(()=>endCall(true),1500);}},RING_MS);
  }
  async function answer(){
    if(!call||call.dir!=='in')return;ringStop();
    playRemote(); // inside the tap, so the browser allows the sound
    const stream=await getMic();if(!stream){decline();return;}
    call.stream=stream;call.state='connecting';clearTimeout(call.timer);
    stream.getTracks().forEach(t=>call.pc.addTrack(t,stream));
    const ans=await call.pc.createAnswer();await call.pc.setLocalDescription(ans);
    send('answer',call.peerId,{sdp:{type:call.pc.localDescription.type,sdp:call.pc.localDescription.sdp}});
    showOverlay(call.peerName,call.peerRole,'Kumokonekta…',liveButtons(),false);
    playRemote();
  }
  function decline(){if(!call)return;send('decline',call.peerId);cleanup();}
  function endCall(notify){if(!call)return;if(notify)send('bye',call.peerId);cleanup();}
  function cleanup(){
    ringStop();stopClock();
    if(call){clearTimeout(call.timer);try{call.stream&&call.stream.getTracks().forEach(t=>t.stop());}catch(e){}try{call.pc&&call.pc.close();}catch(e){}}
    call=null;const a=document.getElementById('callAudio');if(a)a.srcObject=null;hideHear();hideOverlay();
  }
  async function flushIce(){if(!call||!call.pc.remoteDescription)return;for(const c of call.pendingIce.splice(0)){try{await call.pc.addIceCandidate(c);}catch(e){}}}
  async function missedNote(name){try{await sb.from('team_messages').insert([{sender_name:myName(),sender_role:myRole()||null,body:'📞 Missed call kay '+name+'. Pakitawagan o i-chat po ako.'}]);}catch(e){}}

  async function onSig(m){
    if(m.type==='offer'){
      if(call){send('busy',m.from,{callId:m.callId});return;}
      ensureUi();
      call={id:m.callId,peerId:m.from,peerName:m.fromName,peerRole:m.fromRole,dir:'in',state:'ringing',pendingIce:[]};
      call.pc=newPc();await call.pc.setRemoteDescription(m.sdp);await flushIce();
      showOverlay(m.fromName,m.fromRole,'Tumatawag sa iyo…',[['end','📵','Tanggihan',decline],['ans','📞','Sagutin',answer]],true);
      ringStart(true);
      call.timer=setTimeout(()=>{if(call&&call.state==='ringing'){cleanup();}},RING_MS+3000);
      return;
    }
    if(!call||m.callId!==call.id)return;
    if(m.type==='answer'){ringStop();clearTimeout(call.timer);call.state='connecting';await call.pc.setRemoteDescription(m.sdp);await flushIce();showOverlay(call.peerName,call.peerRole,'Kumokonekta…',liveButtons(),false);}
    else if(m.type==='ice'){if(call.pc.remoteDescription){try{await call.pc.addIceCandidate(m.c);}catch(e){}}else call.pendingIce.push(m.c);}
    else if(m.type==='decline'){setStatus('Hindi sinagot (abala).');ringStop();setTimeout(cleanup,1500);}
    else if(m.type==='busy'){setStatus('May ibang kausap pa siya.');ringStop();setTimeout(cleanup,1500);}
    else if(m.type==='bye'){setStatus(call.state==='ringing'?'Missed call':'Tapos na ang tawag');ringStop();setTimeout(cleanup,1200);}
  }
  window.addEventListener('beforeunload',()=>{if(call)endCall(true);});

  // Show the 📞 button wherever the Team Chat button is visible (POS after login, kitchen after its access gate).
  function tick(){
    ensureUi();const fab=document.getElementById('tcFab');const visible=!!(fab&&fab.style.display!=='none');
    const cb=document.getElementById('callBtn');cb.style.display=visible?'block':'none';
    if(visible){
      // sit just above the 💬 Chat button wherever that is (POS has 🛵 Online Orders below Chat; kitchen does not)
      const cs=getComputedStyle(fab),bottom=(parseFloat(cs.bottom)||20)+fab.offsetHeight+10;
      cb.style.bottom=bottom+'px';cb.style.right=cs.right;cb.style.zIndex=String((parseInt(cs.zIndex)||201));
      const pk=document.getElementById('callPick');if(pk)pk.style.bottom=(bottom+cb.offsetHeight+10)+'px';
      join();
    }
  }
  setInterval(tick,3000);setTimeout(tick,2000);
  // Until someone taps the screen once, the browser keeps it silent (no ring). Show a banner asking for one tap.
  let unlocked=false;
  function soundBanner(){
    if(unlocked||document.getElementById('callSoundTip'))return;
    const fab=document.getElementById('tcFab');if(!(fab&&fab.style.display!=='none'))return;
    const d=document.createElement('div');d.id='callSoundTip';d.setAttribute('role','button');
    d.textContent='🔔 I-tap dito para tumunog ang tawag at chat';
    d.style.cssText='position:fixed;left:50%;transform:translateX(-50%);top:8px;z-index:99999;background:#f1c40f;color:#000;font-weight:900;font-size:15px;padding:10px 18px;border-radius:24px;box-shadow:0 4px 14px rgba(0,0,0,.35);cursor:pointer';
    document.body.appendChild(d);
  }
  setInterval(soundBanner,3000);
  function unlock(){if(unlocked)return;unlocked=true;try{ringCtx=ringCtx||new (window.AudioContext||window.webkitAudioContext)();if(ringCtx.state==='suspended')ringCtx.resume();}catch(e){}
    const d=document.getElementById('callSoundTip');if(d)d.remove();}
  ['pointerdown','touchstart','keydown'].forEach(ev=>document.addEventListener(ev,unlock,{passive:true}));
})();
