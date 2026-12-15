/* VWOMA | WebRTC data channels and manual QR/SDP signaling.
 * Keeps the pairing camera live through ICE gathering and the QR exchange.
 * Dependencies on application state, UI, clock synchronization and events
 * are injected by joint-app.js; no server and no bundler are required.
 */
(function registerTransport(root) {
    'use strict';
    function createTransport({ s, VERSION, STUN_SERVERS, MAX_PEERS, MAX_TOKEN, MAX_MESSAGE, QR_CHUNK_SIZE, MAX_QR_PAGES, uid, now, finite, $, running, tell, incident, guard, tab, open, workspace, requireHostEdit, localStatus, renderDevices, savePlan, renderPlan, startSync, onMessage, revealActionTarget=()=>{} }) {
    let cameraRequest=null, cameraGeneration=0, scannerGeneration=0;
    function cameraActive() {
        return !!s.scan?.getVideoTracks().some(track=>track.readyState==='live' && track.enabled);
    }
    async function ensurePairCamera() {
        if(cameraActive())return s.scan;
        if(cameraRequest)return cameraRequest;
        if(!navigator.mediaDevices?.getUserMedia)throw Error('Este navegador no permite acceder a la cámara.');
        const generation=cameraGeneration;
        $('jointPairStatus').textContent='Permite la cámara; permanecerá activa hasta completar la conexión.';
        // Start from the user's click, before creating any PeerConnection.
        const request=navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
        const pending=request.then(stream=>{
            if(generation!==cameraGeneration){
                stream.getTracks().forEach(track=>track.stop());
                throw Error('Se ha cancelado el acceso a la cámara. Inicia de nuevo el emparejamiento.');
            }
            if(!stream.getVideoTracks().some(track=>track.readyState==='live' && track.enabled)){
                stream.getTracks().forEach(track=>track.stop());
                throw Error('La cámara no está activa. Reinicia el emparejamiento.');
            }
            if(s.scan)s.scan.getTracks().forEach(track=>track.stop());
            s.scan=stream;s.capturePermission=true;
            $('jointStopScan').hidden=false;
            for(const track of stream.getVideoTracks())track.addEventListener('ended',()=>{
                if(s.scan!==stream)return;
                const p=s.peers.get(s.role==='host'?s.currentInvite:s.pendingOffer?.host);
                diagnosticEvent(p,'cámara','La pista de vídeo ha terminado durante el emparejamiento');
                if(p&&!p.opened)failPair(p,'La cámara se ha detenido durante el emparejamiento');
                else stopScan();
            });
            return stream;
        }).finally(()=>{if(cameraRequest===pending)cameraRequest=null;});
        cameraRequest=pending;
        return pending;
    }
    function requirePairCamera(p) {
        if(p.cameraGeneration!==cameraGeneration || !cameraActive() || p.pairFailed || p.pc.signalingState==='closed')
            throw Error('El emparejamiento se ha detenido. Inicia una conexión nueva.');
    }
    root.addEventListener?.('pagehide',()=>stopScan());
    // Bidirectional manual signaling, compressible QR; never send SDP to a service.
    async function encodeToken(payload) {
        const bytes=new TextEncoder().encode(JSON.stringify(payload));
        let data=bytes, prefix='J1.';
        if(typeof CompressionStream!=='undefined') {
            data=new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer()); prefix='J1z.';
        }
        return prefix+btoa(String.fromCharCode(...data)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    }
    async function decodeToken(raw) {
        let token=raw.trim();
        if(token.startsWith('https://')||token.startsWith('http://')) token=new URL(token).hash.replace(/^#joint=/,'');
        if(token.length>MAX_TOKEN || !/^J1z?\.[\w-]+$/.test(token)) throw Error('El código no es una invitación o respuesta válida.');
        const [prefix,b64]=token.split('.');
        const data=Uint8Array.from(atob(b64.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
        let decoded=data;
        if(prefix==='J1z') {
            if(typeof DecompressionStream==='undefined') throw Error('Este navegador no admite códigos comprimidos. Actualiza el navegador.');
            const reader=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
            const chunks=[]; let count=0;
            while(true) {const {done,value}=await reader.read();if(done)break;count+=value.length;if(count>100000){await reader.cancel();throw Error('Código demasiado grande.');}chunks.push(value);}
            decoded=new Uint8Array(count);let offset=0;for(const chunk of chunks){decoded.set(chunk,offset);offset+=chunk.length;}
        }
        const t=JSON.parse(new TextDecoder().decode(decoded));
        if(t.v!==VERSION || !['offer','answer'].includes(t.kind) || typeof t.session!=='string' || typeof t.peer!=='string' || typeof t.host!=='string' || !t.sdp || t.sdp.type!==t.kind || typeof t.sdp.sdp!=='string' || t.sdp.sdp.length>60000 || !finite(t.expires) || Date.now()>t.expires) throw Error('Código caducado o incompatible. Genera una nueva invitación.');
        if(!['local','stun'].includes(t.network))throw Error('Modo de conexión incompatible. Recarga la web en ambos móviles y crea una invitación nueva.');
        // STUN discovers addresses; it does not relay measurement data or prove LAN routing.
        const candidates=t.sdp.sdp.split(/\r?\n/).filter(l=>l.startsWith('a=candidate:'));
        const allowed=t.network==='local'?/ typ host(?: |$)/:/ typ (?:host|srflx|prflx)(?: |$)/;
        if(!candidates.length || candidates.some(l=>!allowed.test(l))) throw Error('El código no contiene direcciones admitidas para ese modo de conexión.');
        return t;
    }
    function stopQrCycle() {
        clearInterval(s.qrPageTimer);s.qrPageTimer=null;s.qrPages=[];s.qrPageIndex=0;
    }
    function qrTransferPages(code) {
        const transfer=uid().replace(/-/g,'').slice(0,12),pages=[];
        for(let index=0;index<code.length;index+=QR_CHUNK_SIZE)pages.push(code.slice(index,index+QR_CHUNK_SIZE));
        if(!pages.length||pages.length>MAX_QR_PAGES)throw Error('El código de conexión es demasiado grande para compartirlo por QR. Reinicia el emparejamiento.');
        return pages.map((chunk,index)=>'JQ1.'+transfer+'.'+(index+1)+'.'+pages.length+'.'+chunk);
    }
    function renderQrPage() {
        const pages=s.qrPages;if(!pages.length)return;
        const page=pages[s.qrPageIndex];$('jointQr').replaceChildren();
        if(typeof qrcode!=='function'){$('jointQr').textContent='El generador QR no se ha cargado. Recarga la página.';return;}
        try {
            const qr=qrcode(0,'L');qr.addData(page);qr.make();
            $('jointQr').innerHTML=qr.createSvgTag({cellSize:4,margin:3,scalable:true})+'<p class="joint-help">QR '+(s.qrPageIndex+1)+' de '+pages.length+' · mantén la cámara enfocada hasta completar todos.</p>';
        } catch(e) {$('jointQr').textContent='No se pudo crear esta página QR. Reinicia el emparejamiento.';}
    }
    function acceptQrPage(raw) {
        const value=String(raw||'').trim();
        const match=value.match(/^JQ1\.([a-f0-9]{12})\.(\d{1,3})\.(\d{1,3})\.([.\w-]+)$/i);
        if(!match)return value;
        const [,transfer,indexText,totalText,chunk]=match,index=Number(indexText),total=Number(totalText);
        if(!Number.isInteger(index)||!Number.isInteger(total)||total<1||total>MAX_QR_PAGES||index<1||index>total||chunk.length>QR_CHUNK_SIZE)throw Error('Página QR de conexión no válida.');
        if(!s.qrInbound||s.qrInbound.transfer!==transfer||s.qrInbound.total!==total)s.qrInbound={transfer,total,pages:Array(total)};
        s.qrInbound.pages[index-1]=chunk;
        const received=s.qrInbound.pages.filter(Boolean).length;
        $('jointPairStatus').textContent='QR recibido: '+received+' de '+total+' páginas.';
        if(received!==total)return null;
        const complete=s.qrInbound.pages.join('');s.qrInbound=null;return complete;
    }
    async function showToken(payload) {
        const code=await encodeToken(payload);
        // La señalización se comparte exclusivamente mediante las páginas QR.
        stopQrCycle();s.qrPages=qrTransferPages(code);renderQrPage();
        const current=s.peers.get(s.role==='host'?s.currentInvite:s.pendingOffer?.host);
        diagnosticEvent(current,'códigos QR preparados',s.qrPages.length+' página(s) · '+code.length+' caracteres');
        revealActionTarget('jointQr','center');
        if(s.qrPages.length>1)s.qrPageTimer=setInterval(()=>{s.qrPageIndex=(s.qrPageIndex+1)%s.qrPages.length;renderQrPage();},2300);
    }
    function openPair(mode='join') {
        $('jointPairTitle').textContent=mode==='offer'?'Invitar a un móvil':'Leer invitación o respuesta';
        $('jointPairHelp').textContent=mode==='offer'?'El participante lee esta invitación. Después, lee aquí su respuesta para completar la conexión.':'Escanea el código QR del otro móvil.';
        stopQrCycle();$('jointQr').replaceChildren(); $('jointPairStatus').textContent='';
        $('jointGenerateAnswer').hidden=true;
        $('jointPairDiagnostics').hidden=true;$('jointPairDiagnosticsText').textContent='';
        $('jointNetworkMode').disabled=s.role==='guest';
        updateAndroidNearbyNotice();
        if(!$('jointPairDialog').open)$('jointPairDialog').showModal();
    }
    function browserLabel() {
        const ua=navigator.userAgent||'';
        if(/iPhone|iPad|iPod/.test(ua))return 'Safari/WebKit en iPhone o iPad';
        if(/Android/.test(ua)&&/Chrome\//.test(ua))return 'Chrome en Android';
        if(/Edg\//.test(ua))return 'Microsoft Edge en ordenador';
        if(/Firefox\//.test(ua))return 'Firefox en ordenador';
        if(/Chrome\//.test(ua))return 'Chrome en ordenador';
        if(/Safari\//.test(ua)&&!/Chrome\//.test(ua))return 'Safari/WebKit';
        return 'Navegador no identificado';
    }
    function isAndroidChrome() {
        const ua=navigator.userAgent||'';
        return /Android/.test(ua)&&/Chrome\//.test(ua)&&!/EdgA\//.test(ua)&&!/OPR\//.test(ua);
    }
    function updateAndroidNearbyNotice() {
        const notice=$('jointAndroidNearbyNotice');
        if(notice)notice.hidden=!isAndroidChrome();
    }
    function diagnosticEvent(p,event,detail='') {
        if(!p)return;
        if(!p.diagnostics)p.diagnostics=[];
        p.diagnostics.push({ms:Math.max(0,Math.round(now()-(p.createdAt||now()))),event:String(event),detail:String(detail).slice(0,240)});
        if(p.diagnostics.length>80)p.diagnostics.shift();
    }
    function diagnosticText(p,stage,error='') {
        const stunErrors=(p?.diagnostics||[]).filter(row=>row.event==='error STUN');
        const explanation=stunErrors.some(row=>/^701\b/.test(row.detail))?'El código 701 significa que este móvil no pudo alcanzar el servidor STUN.':'';
        const lines=[
            'Diagnóstico de conexión v4',
            'Etapa: '+stage,
            'Navegador: '+browserLabel(),
            'Modo: '+(p?.network||$('jointNetworkMode').value),
            ...(p?.answerQrAgeMs!=null?['Tiempo estimado de QR de respuesta: '+(p.answerQrAgeMs/1000).toFixed(1)+' s (relojes de ambos móviles; puede haber desfase)']:[]),
            ...(p?.guestAnswerShownAt!=null?['Respuesta visible en participante desde hace: '+Math.max(0,Math.round((now()-p.guestAnswerShownAt)/1000))+' s']:[]),
            'ICE D · detección automática: '+(p?.hotspotAlternativeStatus==='auto-replaced'
                ?p.hotspotReplacements+' candidato(s) .local → '+p.hotspotAutoDecision.address+'; puerto original, sin duplicados'
                :p?.hotspotAlternativeStatus||'no evaluado'),
            ...(p?.hotspotAlternatives?['Candidatos adicionales hacia el hotspot: '+p.hotspotAlternatives]:[]),
            ...(p?.hotspotAutoDecision?[
                'Decisión D: '+p.hotspotAutoDecision.action+' · '+p.hotspotAutoDecision.reason,
                'IP locales D: '+(p.hotspotAutoDecision.guestIPv4.join(', ')||'ninguna')]:[]),
            ...(p?.hotspotAutoProbe?['Sonda D: '+p.hotspotAutoProbe.finishedBy+
                ' · '+(p.hotspotAutoProbe.durationMs??'?')+' ms · '+(p.hotspotAutoProbe.candidateCount??0)+' candidatos']:[]),
            'Permiso de cámara concedido en esta sesión: '+(s.capturePermission?'sí':'no o desconocido'),
            'Cámara activa ahora: '+(cameraActive()?'sí':'no'),
            ...(p?['Cámara activa al crear WebRTC: '+(p.cameraAtCreation?'sí':'no'),
                'Cámara activa al preparar el QR: '+(p.cameraAtQr==null?'pendiente':p.cameraAtQr?'sí':'no')]:[]),
            'Estado: '+(p?(p.failureDetails||pairingDetails(p)):'sin conexión creada'),
            ...(p?['Candidatos propios:',...candidateDetails(p.pc.localDescription).map(row=>'· '+row),'Candidatos del otro extremo:',...candidateDetails(p.pc.remoteDescription).map(row=>'· '+row)]:[]),
            error?'Error: '+error:'',
            explanation,
            ...(p?.iceStats?.pairs?.length?['', 'Pares ICE · última instantánea ('+p.iceStats.label+'):', ...p.iceStats.pairs.map(row=>'· '+row)]:[]),
            ...(p?.iceStats?.note?['', 'Pares ICE: '+p.iceStats.note]:[]),
            '',
            'Eventos:',
            ...(p?.diagnostics||[]).map(row=>'+'+row.ms+' ms · '+row.event+(row.detail?' · '+row.detail:''))
        ];
        return lines.filter((line,index)=>line||index>=8).join('\n').trim();
    }
    function showPairDiagnostic(p,stage,error='') {
        const value=diagnosticText(p,stage,error);s.lastPairDiagnostic=value;
        $('jointPairDiagnosticsText').textContent=value;$('jointPairDiagnostics').hidden=false;
        return value;
    }
    function pairingError(p,stage,message) {
        showPairDiagnostic(p,stage,message);
        const error=Error(message);error.pairDiagnostic=true;return error;
    }
    async function gather(pc) {
        const p=pc.__jointPeer;diagnosticEvent(p,'búsqueda ICE',pc.iceGatheringState);
        if(pc.iceGatheringState==='complete'){diagnosticEvent(p,'búsqueda ICE terminada',candidateSummary(pc.localDescription));return true;}
        return await new Promise((resolve,reject)=>{
            let settled=false;
            const finish=(value,error)=>{
                if(settled)return;settled=true;clearTimeout(timer);
                pc.removeEventListener('icegatheringstatechange',stateListener);
                pc.removeEventListener('icecandidate',candidateListener);
                if(error)reject(error);else resolve(value);
            };
            const enough=()=>{
                const sdp=pc.localDescription?.sdp||'';
                const srflx=/^a=candidate:.* typ srflx(?: |\r?$)/m.test(sdp);
                return p?.network==='stun'&&srflx;
            };
            const timer=setTimeout(()=>{
                if(p?.network==='local'){
                    finish(false,pairingError(p,'búsqueda de direcciones','La búsqueda de direcciones locales no terminó en 15 segundos. Se descarta este intento para no crear un QR incompleto. Reinicia el emparejamiento.'));
                    return;
                }
                // An unreachable STUN server must not discard usable local candidates.
                if(/^a=candidate:/m.test(pc.localDescription?.sdp||'')){
                    diagnosticEvent(p,'límite de 20 s',candidateSummary(pc.localDescription));finish(false);
                }else finish(false,pairingError(p,'búsqueda de direcciones','No se han encontrado direcciones de conexión. Abre el diagnóstico para comprobar si Safari ha filtrado las direcciones o si STUN ha devuelto un error.'));
            },p?.network==='local'?15000:20000);
            function stateListener(){
                diagnosticEvent(p,'estado de búsqueda ICE',pc.iceGatheringState);
                if(pc.iceGatheringState==='complete'){
                    if(p?.network==='local'&&!/^a=candidate:.* typ host(?: |\r?$)/m.test(pc.localDescription?.sdp||''))finish(false,pairingError(p,'búsqueda de direcciones','La búsqueda local terminó sin direcciones host utilizables. Reinicia el emparejamiento.'));
                    else {diagnosticEvent(p,'búsqueda ICE terminada',candidateSummary(pc.localDescription));finish(true);}
                }
            }
            function candidateListener(e){
                if(e.candidate&&enough()){
                    diagnosticEvent(p,'candidatos suficientes para el código',candidateSummary(pc.localDescription));finish(false);
                }
            }
            pc.addEventListener('icegatheringstatechange',stateListener);
            pc.addEventListener('icecandidate',candidateListener);stateListener();
        });
    }
    function candidateSummary(description) {
        const rows=(description?.sdp||'').split(/\r?\n/).filter(l=>l.startsWith('a=candidate:'));
        const host=rows.filter(l=>/ typ host(?: |$)/.test(l));
        const mdns=host.filter(l=>/\.local(?: |$)/i.test(l)).length;
        const srflx=rows.filter(l=>/ typ srflx(?: |$)/.test(l)).length;
        return 'locales '+host.length+' (mDNS '+mdns+'), STUN '+srflx;
    }
    function parsedCandidates(description) {
        return (description?.sdp||'').split(/\r?\n/).filter(line=>line.startsWith('a=candidate:')).map(line=>{
            const match=line.match(/^a=candidate:\S+\s+\d+\s+(\S+)\s+\d+\s+(\S+)\s+(\d+)\s+typ\s+(\S+)(?:.*?\stcptype\s+(\S+))?/i);
            return match?{protocol:String(match[1]).toUpperCase(),address:String(match[2]),port:String(match[3]),type:String(match[4]).toLowerCase(),tcpType:String(match[5]||'').toLowerCase()}:null;
        }).filter(Boolean);
    }
    function candidateEndpoint(candidate) {
        const address=String(candidate?.address||candidate?.ip||'?'),port=candidate?.port??'?';
        return address.includes(':')?'['+address+']:'+port:address+':'+port;
    }
    function candidateLabel(candidate, fallbacks=[]) {
        if(!candidate)return 'sin candidato';
        const port=String(candidate.port??'');
        const protocol=String(candidate.protocol||'').toLowerCase();
        const type=String(candidate.candidateType||candidate.type||'').toLowerCase();
        const fallback=fallbacks.find(row=>String(row.port)===port&&String(row.protocol||'').toLowerCase()===protocol&&(!type||row.type===type));
        const display=(String(candidate.address||candidate.ip||'')&&String(candidate.address||candidate.ip||'')!=='?')?candidate:(fallback?{...candidate,address:fallback.address,port:fallback.port,type:fallback.type,tcpType:candidate.tcpType||fallback.tcpType}:candidate);
        return [String(display.protocol||'?').toUpperCase(),String(display.candidateType||display.type||'?').toLowerCase(),candidateEndpoint(display),display.tcpType].filter(Boolean).join(' · ');
    }
    function candidateDetails(description) {
        const rows=parsedCandidates(description);return rows.length?rows.map(row=>candidateLabel(row)):['ninguno'];
    }
    function icePairSnapshot(stats, localDescription, remoteDescription) {
        const reports=new Map();stats.forEach(report=>reports.set(report.id,report));
        const localFallbacks=parsedCandidates(localDescription),remoteFallbacks=parsedCandidates(remoteDescription);
        const rank={succeeded:0,'in-progress':1,inprogress:1,waiting:2,frozen:3,failed:4};
        const pairs=[];
        stats.forEach(report=>{
            if(report.type!=='candidate-pair')return;
            const state=String(report.state||'desconocido'),local=reports.get(report.localCandidateId),remote=reports.get(report.remoteCandidateId);
            const sent=Number.isFinite(report.requestsSent)?report.requestsSent:'—',received=Number.isFinite(report.responsesReceived)?report.responsesReceived:'—';
            pairs.push({rank:rank[state]??5,text:state+(report.nominated?' · nominada':'')+' · '+candidateLabel(local,localFallbacks)+' → '+candidateLabel(remote,remoteFallbacks)+' · comprobaciones '+sent+' / respuestas '+received});
        });
        return pairs.sort((a,b)=>a.rank-b.rank).slice(0,16).map(pair=>pair.text);
    }
    async function captureIceStats(p,label) {
        if(!p?.pc?.getStats||p.iceStatsPending)return;
        p.iceStatsPending=true;
        try {
            const pairs=icePairSnapshot(await p.pc.getStats(),p.pc.localDescription,p.pc.remoteDescription);
            // Algunos navegadores vacían getStats() al cerrar RTCPeerConnection.
            // Conservamos la última instantánea útil: es la que explica el fallo.
            if(pairs.length||!p.iceStats?.pairs?.length){
                p.iceStats={label,pairs,note:pairs.length?'':'El navegador no expuso parejas ICE todavía.'};
            }else{
                p.iceStats={...p.iceStats,note:'La consulta final ya no expuso parejas ICE; se conserva la última instantánea útil ('+p.iceStats.label+').'};
            }
            diagnosticEvent(p,'instantánea de pares ICE',label+' · '+pairs.length+' parejas');
        } catch(error) {p.iceStats={label,pairs:[],note:'No se pudieron consultar las parejas ICE: '+String(error?.name||'error')};}
        finally {
            p.iceStatsPending=false;
            if(p.pairFailed)showPairDiagnostic(p,p.failureStage||'apertura del canal',p.failureMessage||'');
        }
    }
    function scheduleIceStats(p) {
        if(p.iceStatsTimers)return;
        p.iceStatsTimers=[300,1200,3500,8000,14000].map(delay=>setTimeout(()=>{
            if(s.peers.get(p.id)===p&&!p.pairFailed&&!p.opened)captureIceStats(p,'muestra '+(delay/1000)+' s');
        },delay));
    }
    function pairingDetails(p) {
        return 'ICE: '+p.pc.iceConnectionState+' · enlace: '+p.pc.connectionState+' · canal: '+(p.channel?.readyState||'pendiente')+' · modo: '+p.network+' · este móvil: '+candidateSummary(p.pc.localDescription)+' · otro móvil: '+candidateSummary(p.pc.remoteDescription);
    }
    function pairStatus(p, message) {
        if(s.peers.get(p.id)!==p || p.pairFailed)return;
        p.pairStatus=message;
        // A background participant must not replace another invitation's status.
        if(s.role==='guest'||s.currentInvite===p.id)$('jointPairStatus').textContent=message;
    }
    function disposePeer(p) {
        if(!p.opened && p.cameraGeneration===cameraGeneration && (s.role==='guest'||s.currentInvite===p.id))stopScan();
        clearTimeout(p.pairTimer);p.pairTimer=null;
        (p.iceStatsTimers||[]).forEach(clearTimeout);p.iceStatsTimers=null;
        p.pc.onconnectionstatechange=null;p.pc.oniceconnectionstatechange=null;
        p.pc.onicegatheringstatechange=null;p.pc.onsignalingstatechange=null;
        p.pc.onicecandidate=null;p.pc.onicecandidateerror=null;p.pc.ondatachannel=null;
        if(p.channel){p.channel.onopen=null;p.channel.onclose=null;p.channel.onerror=null;}
        p.pc.close();
    }
    function failPair(p, reason) {
        if(s.peers.get(p.id)!==p||p.pairFailed||p.opened)return;
        const next=p.network==='local'?'Prueba el modo Compatibilidad con punto de acceso (STUN), con Internet disponible.':'Si utilizas un punto de acceso, prueba ambos móviles en un router Wi-Fi común para comparar. STUN no puede superar todos los bloqueos; esta versión no dispone de retransmisión TURN.';
        p.failureDetails=pairingDetails(p);
        const message=reason+' ('+p.failureDetails+'). '+next+' Mantén ambas páginas abiertas. Pulsa Reiniciar emparejamiento y vuelve a intercambiar los dos códigos.';
        p.failureStage='apertura del canal';p.failureMessage=message;
        captureIceStats(p,'fallo');diagnosticEvent(p,'conexión fallida',reason);showPairDiagnostic(p,p.failureStage,message);
        pairStatus(p,message);p.pairFailed=true;disposePeer(p);
        if(s.role==='guest'||s.currentInvite===p.id)tell(message,true);
        renderDevices();
    }
    function watchPair(p, timeout=30000) {
        clearTimeout(p.pairTimer);
        if(p.opened||p.pairFailed||s.peers.get(p.id)!==p)return;
        p.pairTimer=setTimeout(()=>failPair(p,'No se ha abierto el canal en '+Math.round(timeout/1000)+' segundos'),timeout);
    }
    async function setRemoteDescriptionWithHotspot(p,description) {
        // ICE D: exclusivamente ofertas locales recibidas por el participante.
        // La sonda local identifica la subred del hotspot antes de cambiar la oferta.
        const enabled=s.role==='guest' && p.network==='local' &&
            description?.type==='offer';
        const helper=root.VWOMAIceHotspot;
        let result={description,replaced:0,status:'disabled'};
        p.hotspotAlternatives=0;
        p.hotspotReplacements=0;
        p.hotspotAutoDecision=null;
        p.hotspotAutoProbe=null;
        if(enabled){
            if(!helper?.autoDecide || !helper?.probeLocalICECandidates ||
                !helper?.replaceRemoteMdnsWithIP || !helper?.addRemoteHotspotCandidates)
                throw Error('No se ha cargado la detección ICE automática. Recarga VWOMA en ambos teléfonos.');
            const connection=p.pc;
            const hasMdns=helper.autoDecide(description,[]).remoteMdns;
            const numericOffer=hasMdns?null:helper.addRemoteHotspotCandidates(description);
            const hasNumericAlternative=!!numericOffer?.added.length;
            let detected=[];
            if(hasMdns||hasNumericAlternative){
                diagnosticEvent(p,'ICE D · sonda local','Iniciando búsqueda provisional de candidatos sin STUN/TURN');
                try {
                    const probe=await helper.probeLocalICECandidates();
                    // No aplicar una oferta antigua tras cerrar o reemplazar
                    // el PeerConnection durante el escaneo o un reinicio.
                    if(p.pc!==connection || s.peers.get(p.id)!==p ||
                        p.pairFailed || connection.signalingState==='closed')
                        throw Error('El emparejamiento se ha reiniciado durante la detección ICE.');
                    detected=probe.candidateLines;
                    p.hotspotAutoProbe={
                        finishedBy:probe.finishedBy,durationMs:probe.durationMs,
                        completed:probe.completed,candidateCount:detected.length
                    };
                    diagnosticEvent(p,'ICE D · sonda completada',
                        probe.finishedBy+' · '+probe.durationMs+' ms · '+detected.length+' candidatos');
                }catch(error){
                    if(p.pc!==connection || s.peers.get(p.id)!==p ||
                        p.pairFailed || connection.signalingState==='closed')
                        throw Error('El emparejamiento se ha reiniciado durante la detección ICE.');
                    p.hotspotAutoProbe={finishedBy:'error',candidateCount:0,
                        error:String(error?.message||error)};
                    diagnosticEvent(p,'ICE D · sonda no disponible',
                        'Se conserva SDP original si no se reconoce la red: '+String(error?.message||error));
                }
            }
            const decision=helper.autoDecide(description,detected,hasNumericAlternative);
            p.hotspotAutoDecision=decision;
            diagnosticEvent(p,'ICE D · decisión',decision.reason);
            if(decision.action==='replace'){
                const changed=helper.replaceRemoteMdnsWithIP(description,decision.address);
                result={...changed,replaced:changed.changed.length,status:'auto-replaced'};
                diagnosticEvent(p,'ICE D · sustitución mDNS por IP directa',
                    changed.changed.length+' candidato(s): '+changed.changed.map(x=>
                        x.originalHost+':'+x.originalPort+' → '+x.replacementIP+':'+x.originalPort
                    ).join(', ')+'; puerto y prioridad originales, sin candidatos adicionales');
            }else if(decision.action==='add'){
                result={...numericOffer,status:'auto-added'};
                p.hotspotAlternatives=numericOffer.added.length;
                diagnosticEvent(p,'ICE D · ruta adicional hacia el hotspot',numericOffer.added.map(({address,port})=>
                    address+':'+port+' + '+decision.address+':'+port
                ).join(', '));
            }else{
                result={description,replaced:0,status:hasMdns||hasNumericAlternative?'auto-original':'no-mdns-host'};
                diagnosticEvent(p,'ICE D · SDP conservado','Oferta original sin cambios');
            }
        }
        p.hotspotAlternativeStatus=result.status;
        p.hotspotReplacements=result.replaced||0;
        const signalingState=p.pc.signalingState;
        try{
            return await p.pc.setRemoteDescription(result.description);
        }catch(error){
            diagnosticEvent(p,'error al aplicar SDP ICE D',
                String(error?.message||error));
            if(result.status==='auto-added' && s.peers.get(p.id)===p && !p.pairFailed &&
                signalingState!=='closed' && p.pc.signalingState===signalingState){
                p.hotspotAlternativeStatus='auto-add-rejected';
                p.hotspotAlternatives=0;
                diagnosticEvent(p,'ICE D · SDP original','El navegador rechazó la alternativa; se aplica la oferta original.');
                return p.pc.setRemoteDescription(description);
            }
            throw error;
        }
    }
    function localDescription(p) {
        const description=p.pc.localDescription;
        const allowed=p.network==='local'?/^a=candidate:.* typ host(?: |\r?$)/m:/^a=candidate:.* typ (?:host|srflx|prflx)(?: |\r?$)/m;
        if(!description || !allowed.test(description.sdp))
            throw pairingError(p,'preparación del código de respuesta','El navegador no ha proporcionado direcciones utilizables. Abre el diagnóstico, comprueba los permisos de cámara y reinicia el emparejamiento.');
        return {type:description.type,sdp:description.sdp};
    }
    async function prepareSafariConnection() {
        await ensurePairCamera();
        $('jointPairStatus').textContent='Cámara activa hasta completar la conexión. Lee una invitación nueva.';
    }
    async function pairingAction(action) {
        if(s.pairBusy)throw Error('Espera a que termine la operación de emparejamiento.');
        s.pairBusy=true;$('jointScanCode').disabled=true;$('jointRetryPair').disabled=true;
        try{return await action();}finally{s.pairBusy=false;$('jointScanCode').disabled=false;$('jointRetryPair').disabled=false;}
    }
    async function retryPair() {
        if(s.pairBusy||running()||s.transaction)throw Error('Espera a que termine la operación actual.');
        await stopScan();
        for(const [id,p] of s.peers)if(p.channel?.readyState!=='open'){
            disposePeer(p);s.peers.delete(id);
            if(s.role==='host')for(const point of s.plan.points)if(point.device===id)point.device=null;
        }
        s.currentInvite=null;s.pendingOffer=null;$('jointGenerateAnswer').hidden=true;
        if(s.role==='host'){savePlan();return pairingAction(invite);}
        if(s.peers.size)throw Error('La conexión ya está abierta. Cierra este cuadro para continuar.');
        s.role=null;s.session=null;s.id=uid();
        $('jointLanding').hidden=false;$('jointWorkspace').hidden=true;
        openPair();$('jointPairStatus').textContent='Pide al maestro una invitación nueva. No reutilices la respuesta anterior.';
    }
    function wirePeer(p) {
        const changed=()=>{
            if(s.peers.get(p.id)!==p||p.pairFailed)return;
            diagnosticEvent(p,'estado de conexión','ICE '+p.pc.iceConnectionState+'; enlace '+p.pc.connectionState);
            if(['checking','failed','disconnected'].includes(p.pc.iceConnectionState)||['connecting','failed'].includes(p.pc.connectionState))captureIceStats(p,'estado '+p.pc.iceConnectionState+'/'+p.pc.connectionState);
            if(p.pc.connectionState==='failed'||p.pc.iceConnectionState==='failed'){
                if(s.role==='guest'&&p.guestAnswerShownAt!=null)
                    diagnosticEvent(p,'tiempo desde QR de respuesta',Math.max(0,Math.round((now()-p.guestAnswerShownAt)/1000))+' s hasta ICE failed');
                if(s.role==='guest'&&!p.opened){
                    if(p.answerShown)failPair(p,'La conexión ICE ha fallado antes de abrir el canal. El maestro debe leer el QR de respuesta lo antes posible después de generarlo. Crea una invitación nueva, ya que el QR anterior no se puede reutilizar.');
                    else {diagnosticEvent(p,'fallo ICE aplazado','la respuesta todavía se está preparando');pairStatus(p,'Preparando respuesta; todavía no cierres esta página.');}
                }else failPair(p,'La conexión directa ha fallado');
            }
            else if(!p.opened&&p.answerAccepted)pairStatus(p,'Estableciendo conexión… '+pairingDetails(p));
            if(['disconnected','failed','closed'].includes(p.pc.connectionState)) {
                if(s.run) incident('connection',p.name+': '+p.pc.connectionState);
            }
            renderDevices();
        };
        p.pc.onconnectionstatechange=changed;p.pc.oniceconnectionstatechange=changed;
        p.pc.onicegatheringstatechange=()=>diagnosticEvent(p,'estado ICE',p.pc.iceGatheringState);
        p.pc.onsignalingstatechange=()=>diagnosticEvent(p,'señalización',p.pc.signalingState);
        p.pc.onicecandidate=e=>{
            if(!e.candidate){diagnosticEvent(p,'fin de candidatos');return;}
            const line=e.candidate.candidate||'',type=e.candidate.type||line.match(/ typ (\w+)/)?.[1]||'desconocido';
            const protocol=e.candidate.protocol||line.split(' ')[2]||'protocolo desconocido';
            diagnosticEvent(p,'candidato',type+' · '+protocol+' · cámara activa: '+(cameraActive()?'sí':'no'));
        };
        p.pc.onicecandidateerror=e=>{
            const code=Number(e.errorCode)||0;
            const meaning=code===701?'no se pudo alcanzar el servidor STUN':String(e.errorText||'error de servidor ICE');
            diagnosticEvent(p,'error STUN',code+' · '+meaning);
            showPairDiagnostic(p,'búsqueda de direcciones',meaning);
        };
        p.pc.ondatachannel=e=>wireChannel(p,e.channel);
    }
    function newPeer(id, network=$('jointNetworkMode').value) {
        if(typeof RTCPeerConnection==='undefined') throw Error('WebRTC no está disponible en este navegador.');
        if(!['local','stun'].includes(network))throw Error('Selecciona un modo de conexión válido.');
        const pc=new RTCPeerConnection({iceServers:network==='stun'?STUN_SERVERS:[]});
        const p={id,network,name:'Móvil '+(s.peers.size+1),pc,createdAt:now(),diagnostics:[],requests:new Map(),samples:[],status:null,model:null,route:null,lastSeen:now(),incoming:null,acks:new Map()};
        p.cameraGeneration=cameraGeneration;p.cameraAtCreation=cameraActive();
        pc.__jointPeer=p;diagnosticEvent(p,'conexión creada',network+' · cámara activa: '+(p.cameraAtCreation?'sí':'no'));
        s.peers.set(id,p);wirePeer(p);return p;
    }
    function send(p,msg) {
        if(p.channel?.readyState!=='open') return false;
        try {p.channel.send(JSON.stringify({...msg,v:VERSION,session:s.session}));return true;} catch(e){incident('send',e.message);return false;}
    }
    function broadcast(msg) {for(const p of s.peers.values()) send(p,msg);}
    function wireChannel(p,channel) {
        p.channel=channel;
        channel.onopen=()=>{
            if(p.opened||p.pairFailed||s.peers.get(p.id)!==p)return;
            p.opened=true;clearTimeout(p.pairTimer);p.pairTimer=null;diagnosticEvent(p,'canal de datos','abierto');
            s.pendingOffer=null;$('jointGenerateAnswer').hidden=true;stopQrCycle();
            pairStatus(p,'Conexión establecida. Canal de datos abierto.');
            if(s.role==='guest'||s.currentInvite===p.id){
                if($('jointPairDialog').open)$('jointPairDialog').close();
                stopScan();tab('Devices');
            }
            p.lastSeen=now();send(p,{type:'HELLO',id:s.id,name:s.name,status:localStatus()});
            if(s.role==='host'){send(p,{type:'PLAN',plan:s.plan});startSync(p);}
            tell('Canal de datos establecido. Asigna el móvil a un punto y activa su acelerómetro.');
            checkRoute(p);renderDevices();renderPlan();
        };
        channel.onclose=()=>{incident('connection','Canal cerrado: '+p.name);if(!p.opened)failPair(p,'El canal se ha cerrado antes de conectar');else tell('Se ha cerrado la conexión con '+p.name+'.',true);renderDevices();};
        channel.onerror=()=>{incident('connection','Error de canal: '+p.name);if(!p.opened)failPair(p,'No se ha podido abrir el canal de datos');};
        channel.onmessage=e=>{
            const received=now();
            try {
                if(typeof e.data!=='string'||e.data.length>MAX_MESSAGE) throw Error('Mensaje no admitido.');
                const msg=JSON.parse(e.data);if(msg.v!==VERSION||msg.session!==s.session)return;
                p.lastSeen=received;
                Promise.resolve(onMessage(p,msg,received)).catch(error=>{incident('protocol',error.message);tell(error.message,true);});
            } catch(error){incident('protocol',error.message);}
        };
        // The remote data channel can already be open when datachannel is delivered.
        if(channel.readyState==='open')channel.onopen();
    }
    async function checkRoute(p) {
        try {
            const stats=await p.pc.getStats();let pair;
            stats.forEach(r=>{if(r.type==='transport'&&r.selectedCandidatePairId)pair=stats.get(r.selectedCandidatePairId);});
            if(!pair)stats.forEach(r=>{if(r.type==='candidate-pair'&&r.state==='succeeded'&&r.nominated)pair=r;});
            const a=pair&&stats.get(pair.localCandidateId),b=pair&&stats.get(pair.remoteCandidateId);
            if(a&&b){
                const types=[a.candidateType,b.candidateType];
                p.route=types.includes('relay')?'Ruta con retransmisión TURN':types.every(t=>t==='host')?'Ruta entre candidatos locales (host)':types.some(t=>t==='srflx'||t==='prflx')?'Ruta directa con descubrimiento de direcciones; no certifica recorrido por Wi-Fi':'Ruta no verificable con las estadísticas disponibles';
            }else p.route='Ruta no verificable con las estadísticas disponibles';
        }catch(e){p.route='Ruta pendiente de verificación';}
        renderDevices();
    }
    async function invite() {
        requireHostEdit();
        for(const [id,p] of s.peers) if(p.channel?.readyState!=='open' && p.pc.connectionState!=='connecting'){disposePeer(p);s.peers.delete(id);}
        if(s.peers.size>=MAX_PEERS)throw Error('Máximo 8 participantes en este prototipo.');
        openPair('offer'); $('jointPairStatus').textContent='Preparando invitación…';
        stopScan();
        const generation=cameraGeneration;
        let p;
        try {
            await ensurePairCamera();
            if(generation!==cameraGeneration)throw Error('Se ha cancelado el emparejamiento.');
            p=newPeer(uid());s.currentInvite=p.id;wireChannel(p,p.pc.createDataChannel('upm-joint',{ordered:true}));
            await p.pc.setLocalDescription(await p.pc.createOffer());p.gatherComplete=await gather(p.pc);
            requirePairCamera(p);p.cameraAtQr=cameraActive();
            const expires=Date.now()+10*60*1000; p.expires=expires;
            if(s.peers.get(p.id)!==p)return;
            await showToken({v:VERSION,kind:'offer',network:p.network,session:s.session,host:s.id,peer:p.id,name:s.name,expires,sdp:localDescription(p)});
            pairStatus(p,'Invitación válida durante 10 minutos. Esperando respuesta del participante. Direcciones: '+candidateSummary(p.pc.localDescription)+(p.gatherComplete?'':'. Búsqueda limitada a 20 s; se utilizan las direcciones disponibles.'));
            watchPair(p,10*60*1000);
        }catch(e){
            if(!e.pairDiagnostic)showPairDiagnostic(p,'creación de invitación',e.message||String(e));
            if(p){disposePeer(p);s.peers.delete(p.id);}
            else if(generation===cameraGeneration)stopScan();
            throw e;
        }
    }
    async function createGuestAnswer() {
        const t=s.pendingOffer;
        if(s.role!=='guest'||!t)throw Error('Primero lee una invitación del maestro.');
        for(const [id,old] of s.peers){if(old.channel?.readyState!=='open'){disposePeer(old);s.peers.delete(id);}}
        const generation=cameraGeneration;
        let p;
        $('jointGenerateAnswer').disabled=true;$('jointGenerateAnswer').hidden=true;
        $('jointQr').replaceChildren();
        try {
            await ensurePairCamera();
            if(generation!==cameraGeneration || s.pendingOffer!==t)throw Error('La invitación ha cambiado o se ha cancelado. Reinicia el emparejamiento.');
            p=newPeer(t.host,t.network);p.name=String(t.name||'Maestro').slice(0,40);
            pairStatus(p,'Generando respuesta local completa…');
            await setRemoteDescriptionWithHotspot(p,t.sdp);
            requirePairCamera(p);
            await p.pc.setLocalDescription(await p.pc.createAnswer());
            scheduleIceStats(p);
            p.gatherComplete=await gather(p.pc);
            if(s.peers.get(p.id)!==p||p.pairFailed)return;
            requirePairCamera(p);p.cameraAtQr=cameraActive();
            if(['failed','closed'].includes(p.pc.iceConnectionState)||['failed','closed'].includes(p.pc.connectionState)){
                diagnosticEvent(p,'respuesta descartada','ICE falló antes de mostrar el código');
                throw pairingError(p,'creación de respuesta','La conexión ha fallado antes de poder mostrar una respuesta utilizable. Reinicia el emparejamiento.');
            }
            $('jointPairHelp').textContent='Muestra inmediatamente esta respuesta a la cámara que ya está abierta en el maestro. Mantén ambas páginas abiertas.';
            await showToken({v:VERSION,kind:'answer',network:p.network,session:s.session,host:t.host,peer:t.peer,expires:t.expires,generatedAt:Date.now(),sdp:localDescription(p)});
            p.guestAnswerShownAt=now();
            p.answerShown=true;diagnosticEvent(p,'respuesta mostrada','ICE completo; lista para que la lea el maestro');
            if(!p.opened)pairStatus(p,'Respuesta completa preparada. Muéstrala ahora a la cámara del maestro. Direcciones: '+candidateSummary(p.pc.localDescription)+'.');
            watchPair(p,120000);
        }catch(e){
            if(!e.pairDiagnostic)showPairDiagnostic(p,'creación de respuesta',e.message||String(e));
            if(p && s.peers.get(p.id)===p){disposePeer(p);s.peers.delete(p.id);}
            else if(!p && generation===cameraGeneration)stopScan();
            throw e;
        }finally{$('jointGenerateAnswer').disabled=false;}
    }
    async function readCode(raw) {
        if(running()||s.transaction)throw Error('No se pueden incorporar móviles durante un ensayo.');
        const generation=cameraGeneration;
        const t=await decodeToken(raw);
        if(generation!==cameraGeneration)throw Error('Se ha cancelado la lectura. Inicia de nuevo el emparejamiento.');
        if(t.kind==='offer') {
            if(s.role==='host')throw Error('El maestro debe leer una respuesta, no otra invitación.');
            if(s.peers.size)throw Error('Ya existe una conexión. Sal de la sesión antes de unirte a otra.');
            s.role='guest';s.id=t.peer;s.session=t.session;s.name='Participante';
            $('jointNetworkMode').value=t.network;$('jointNetworkMode').disabled=true;
            s.pendingOffer=t;workspace();
            $('jointQr').replaceChildren();
            $('jointPairHelp').textContent='Invitación guardada. Ahora abre «Escanear QR» en el maestro. Cuando su cámara ya muestre imagen, vuelve aquí y pulsa el botón azul.';
            $('jointPairStatus').textContent='Todavía no se ha creado ninguna conexión: así evitamos que la respuesta caduque mientras preparas el otro móvil.';
            $('jointGenerateAnswer').textContent='El maestro ya está escaneando: generar respuesta';$('jointGenerateAnswer').hidden=false;
        } else {
            if(s.role!=='host'||t.session!==s.session||t.host!==s.id)throw Error('Esta respuesta pertenece a otra sesión.');
            const p=s.peers.get(t.peer);if(!p || p.pc.signalingState!=='have-local-offer')throw Error('Invitación no disponible o ya utilizada.');
            if(t.network!==p.network)throw Error('La respuesta usa otro modo de conexión. Genera una invitación nueva.');
            s.currentInvite=p.id;p.answerAccepted=true;watchPair(p);
            if(Number.isFinite(t.generatedAt)&&t.generatedAt>0){
                p.answerQrAgeMs=Date.now()-t.generatedAt;
                diagnosticEvent(p,'respuesta QR recibida por maestro',
                    (p.answerQrAgeMs/1000).toFixed(1)+' s desde generación (relojes de móviles distintos)');
            }else diagnosticEvent(p,'respuesta QR recibida por maestro','sin marca temporal en código antiguo');
            try {
                await setRemoteDescriptionWithHotspot(p,t.sdp);
                scheduleIceStats(p);
                if(!p.opened)pairStatus(p,'Respuesta aceptada. Estableciendo conexión… '+pairingDetails(p));
            }catch(e){failPair(p,'No se pudo aceptar la respuesta: '+e.message);throw e;}
        }
    }
    async function stopScan(keepCamera=false) {
        // Finishing a QR stops decoding/preview only. Closing, cancelling and
        // errors use the default and release the stream and pending requests.
        scannerGeneration++;
        if(s.scanFrame)cancelAnimationFrame(s.scanFrame);s.scanFrame=null;
        $('jointScanner').srcObject=null;$('jointScanner').hidden=true;
        if(keepCamera!==true){
            cameraGeneration++;cameraRequest=null;
            if(s.scan)s.scan.getTracks().forEach(t=>t.stop());s.scan=null;
        }
        $('jointStopScan').hidden=!cameraActive();
    }
    async function scanCode() {
        if(typeof jsQR!=='function')throw Error('El lector QR no se ha cargado. Recarga la página.');
        stopScan(true);
        const generation=scannerGeneration;
        try {
            const stream=await ensurePairCamera();
            if(generation!==scannerGeneration)return;
            const video=$('jointScanner');video.srcObject=stream;video.hidden=false;$('jointStopScan').hidden=false;await video.play();
            if(generation!==scannerGeneration)return;
            // Keep the live preview in view, scrolling the dialog, not the page behind it.
            revealActionTarget('jointScanner','center');
            if(s.role==='host'&&s.currentInvite){
                const p=s.peers.get(s.currentInvite);if(p)pairStatus(p,'Cámara preparada. En el participante pulsa ahora «El maestro ya está escaneando: generar respuesta».');
            }
            const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
            let lastScanAt=0;
            const frame=()=>{
                if(!s.scan||generation!==scannerGeneration)return;
                const frameAt=now();
                if(frameAt-lastScanAt<125){s.scanFrame=requestAnimationFrame(frame);return;}
                lastScanAt=frameAt;
                if(video.readyState>=2) {
                    const scale=Math.min(1,760/video.videoWidth);canvas.width=video.videoWidth*scale;canvas.height=video.videoHeight*scale;
                    ctx.drawImage(video,0,0,canvas.width,canvas.height);const img=ctx.getImageData(0,0,canvas.width,canvas.height),result=jsQR(img.data,img.width,img.height);
                    if(result){
                        try {
                            const complete=acceptQrPage(result.data);
                            if(complete){
                                stopScan(true);
                                const cameraAttempt=cameraGeneration;
                                guard(()=>pairingAction(async()=>{
                                    try{await readCode(complete);}
                                    catch(error){if(cameraAttempt===cameraGeneration)stopScan();throw error;}
                                }))();
                                return;
                            }
                        } catch(error) {stopScan();tell(error.message||String(error),true);$('jointPairStatus').textContent=error.message||String(error);return;}
                    }
                }
                s.scanFrame=requestAnimationFrame(frame);
            };frame();
        }catch(error){if(generation===scannerGeneration)stopScan();throw error;}
    }


        return Object.freeze({
            encodeToken, decodeToken, stopQrCycle, qrTransferPages, renderQrPage, acceptQrPage, showToken, openPair, browserLabel, isAndroidChrome, updateAndroidNearbyNotice, diagnosticEvent, diagnosticText, showPairDiagnostic, pairingError, gather, setRemoteDescriptionWithHotspot, candidateSummary, parsedCandidates, candidateEndpoint, candidateLabel, candidateDetails, icePairSnapshot, captureIceStats, scheduleIceStats, pairingDetails, pairStatus, disposePeer, failPair, watchPair, localDescription, prepareSafariConnection, pairingAction, retryPair, wirePeer, newPeer, send, broadcast, wireChannel, checkRoute, invite, createGuestAnswer, readCode, stopScan, scanCode
        });
    }
    const api = Object.freeze({ createTransport });
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    } else {
        root.VWOMATransport = api;
    }
})(globalThis);
