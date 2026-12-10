/* =========================================================
   MEDIDA CONJUNTA — prototipo estático sin servidor de señalización.
   Relojes de página y eventos DOM, NO timestamps hardware certificados.
   Invitación + respuesta; STUN opcional, sin servidor de retransmisión TURN.
   Todas las duraciones y marcas internas están expresadas en ms.
   ========================================================= */
(() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const root = $('jointApp');
    if (!root) return;
    // Keep Android-specific overscroll handling away from Safari/iPhone.
    if (typeof navigator!=='undefined' && /Android/i.test(navigator.userAgent||''))
        document.documentElement?.classList?.add('vwoma-android');
    const VERSION = 4;
    // Only these app-owned endpoints are used; invitation codes cannot inject servers.
    const STUN_SERVERS = [{urls:['stun:stun.l.google.com:19302','stun:stun1.l.google.com:19302']}];
    const MAX_PEERS = 8, MAX_POINTS = 64, MAX_SAMPLES = 500000, MAX_SYNC_SAMPLES = 25000;
    const MAX_TOKEN = 50000, MAX_MESSAGE = 90000, QR_CHUNK_SIZE = 430, MAX_QR_PAGES = 256;
    const activeStates = new Set(['preparing', 'armed', 'recording']);
    const uid = () => {
        if(typeof crypto.randomUUID==='function')return crypto.randomUUID();
        const bytes=crypto.getRandomValues(new Uint8Array(16));bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
        const hex=[...bytes].map(value=>value.toString(16).padStart(2,'0')).join('');
        return hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);
    };
    const now = () => performance.now();
    const finite = Number.isFinite;
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
    const s = globalThis.VWOMAJointState.createState(uid);
    const running = () => s.run && activeStates.has(s.run.state);
    function tell(message, error=false) { $('jointNotice').textContent=message; $('jointNotice').dataset.error=String(error); }
    function incident(kind, detail) {
        const item={kind, detail:String(detail), time:now()}; s.incidents.push(item);
        if (s.run) s.run.incidents.push(item);
    }
    function guard(fn) { return async (...args) => {try {await fn(...args);} catch(e) {tell(e.message || String(e),true); $('jointPairStatus').textContent=e.message || String(e);}}; }
    // Reveal a newly active control in the page or the pairing dialog.
    const revealActionTarget=(id,position='start')=>
        globalThis.VWOMAScrollNavigation?.revealTarget?.($(id),position);
    const {tab}=globalThis.VWOMATabNavigation.createNavigation({
        $,window,raf:typeof requestAnimationFrame==='function'?requestAnimationFrame:null,
        renderComparison:()=>renderComparison(),
        onMeasureVisible:()=>{s.jointCharts.time?.resize();s.jointCharts.spectrum?.resize();renderMeasureGuide();},
        isRecording:()=>!!running()||!!s.transaction||document.body?.classList?.contains('recording-lock')||false,
        isAllowed:name=>s.role!=='guest'||!['Results','Compare','OMA'].includes(name),
        onChange:(name,previous)=>{
            const measure=name==='Measure';
            document.body.classList.toggle('joint-measure-fixed',measure);
            document.body.classList.toggle('joint-measuring',measure&&(!!running()||!!s.transaction));
            if(s.role==='host'&&(name==='Measure'||previous==='Measure')){
                const index=s.setupPlan?.activeIndex;
                if(measure&&Number.isInteger(index)&&currentValid()){
                    s.setupMeasure={id:uid(),index};
                    for(const peer of setupReadinessPeers())sendSetupMeasure(peer);
                }else if(s.setupMeasure){
                    broadcast({type:'SETUP_MEASURE_CLOSE',id:s.setupMeasure.id});
                    s.setupMeasure=null;
                }
            }
            // Every transition to Setups, including programmatic transitions,
            // renders the reference selector immediately.
            if(name==='Setups'){
                renderSetups();renderMeasureGuide();
                // A participant explicitly requests the master's latest campaign
                // whenever this view is opened, including automatic navigation.
                if(s.role==='guest')requestSetupState();
            }
            // La pestaña Medir ya es una pantalla fija que ocupa 100dvh.
            // NO mover el documento subyacente: Android puede devolver al
            // usuario arriba al cerrar el ensayo y volver a Resultados.
        }
    });
    function open() {
        if (typeof isRecording!=='undefined' && isRecording) throw Error('Detén primero el ensayo individual.');
        const firstOpen=root.hidden;
        if (firstOpen) {
            s.returnTo=[...document.querySelectorAll('main > section, main > form')].find(el=>el!==root && getComputedStyle(el).display!=='none');
            for (const el of document.querySelectorAll('main > section, main > form')) if(el!==root) el.style.display='none';
        }
        root.hidden=false;
        document.documentElement.classList.add('joint-workspace-active');
        document.body.classList.add('joint-workspace-active');
        // Abrir la aplicación explícitamente sí desplaza al inicio.
        // Las llamadas repetidas mientras ya está abierta NO lo hacen.
        if(firstOpen)window.scrollTo({top:0});
    }
    function workspace() {
        // Joining a new session must not keep an older campaign revision:
        // otherwise the observer rejects the new host's revision as stale.
        if(s.role==='guest'){s.remoteSetups=null;s.remoteSetupsViewKey=null;s.setupMeasure=null;}
        $('jointLanding').hidden=true; $('jointWorkspace').hidden=false;
        $('jointExit').hidden=true;
        root.dataset.jointRole=s.role;
        // The participant only needs Plan / Devices / Sync / Setups.
        // Set the DOM role and [hidden] independently of the CSS safeguard.
        const guest=s.role==='guest';
        for(const name of ['Results','Compare','OMA']){
            const button=$('jointTab'+name);
            button.hidden=guest;
            button.disabled=guest;
            button.setAttribute('aria-hidden',String(guest));
        }
        $('jointRole').textContent=s.role==='host'?'Maestro':'Participante';
        $('jointPair').hidden=s.role!=='host'; $('jointSessionLabel').textContent=s.session.slice(0,8);
        $('jointDeviceName').value=s.name;
        renderPlan(); renderDevices(); tab('Plan');
    }
    function requireHostEdit() {
        if (s.role!=='host') throw Error('El plano lo edita el maestro.');
        if (running() || s.transaction) throw Error('El plano queda bloqueado durante el ensayo.');
    }
    /* Plane and point management are isolated from WebRTC/clock synchronization.
       Keep injected callbacks wired to this application's existing state. */
    const { checkPlan, savePlan, pointFor, deviceName, deviceCode, planViewport, geometry, niceMetricStep, planGridStep, planLabelStep, snapPlanPosition, resetPlanView, planPointScale, pointLabelPlacement, pointAtPlanEdge, renderPlan, setPlanFilter, svgPosition, zoomPlanAt, suggestedPointPosition, addPoint, updatePlanPoint, deletePlanPoint } = globalThis.VWOMAPlan.createController({
        s, finite, MAX_POINTS, running, $, tell, broadcast: (...args) => broadcast(...args),
        storageKey:'upm-joint-plan-vwoma-preview-v1', escape, requireHostEdit, renderDevices,
        onPlanChanged:()=>{if(s.role==='host')publishSetupState();}
    });
    // The host is the sole source of truth for the participant's read-only
    // setup view. It only transmits plan/assignment/status metadata.
    const setupObserver=globalThis.VWOMASetupObserver.createController({
        s,$,escape,
        onActivated:()=>{
            // A new host activation should lead the participant directly to
            // the selected setup card, without disturbing live acquisition.
            if(running()||s.transaction||document.body?.classList?.contains('recording-lock'))return;
            if($('jointWorkspace').hidden)return;
            if(s.setupMeasure&&!$('jointPanelMeasure').hidden)return;
            tab('Setups');
            if(!$('jointPanelSetups').hidden)
                revealActionTarget('jointGuestSetupSelection','start');
        }
    });
    function hostSetupSnapshot(){
        return globalThis.VWOMASetupObserver.snapshot(
            s,s.setupStateRevision||0,!s.setupPlan||currentValid());
    }
    function publishSetupState(){
        if(s.role!=='host')return;
        s.setupStateRevision=(s.setupStateRevision||0)+1;
        broadcast({type:'SETUPS_STATE',state:hostSetupSnapshot()});
    }
    function requestSetupState(){
        if(s.role!=='guest')return false;
        const host=[...s.peers.values()].find(p=>p.channel?.readyState==='open');
        return !!host&&send(host,{type:'SETUPS_REQUEST',lastRevision:s.remoteSetups?.revision??-1});
    }
    // Planificación espacial desacoplada de los gestos del plano, WebRTC,
    // las gráficas y la adquisición. La sincronización se conserva entre setups.
    const {renderSetups,generateSetups,createManualSetup,setSetupMode,editSelectedSetup,selectSetup,applySetup,repeatSetup,markMeasured,confirmMeasured,
           syncReady,currentValid} = globalThis.VWOMASetupPlanner.createController({
        s,$,escape,requireHostEdit,running,savePlan,tell,tab,renderDevices,
        confirmChange:message=>confirm(message),
        // Preserve the legacy planner for future development; this UI uses immutable automatic setups.
        allowManual:false,allowSetupEditing:false,
        renderGuestSetups:()=>setupObserver.render(),
        onSetupChanged:()=>publishSetupState()
    });
    const {renderMeasureGuide} = globalThis.VWOMAMeasureGuide.createController({
        s,$,escape,currentValid
    });
    // Only share the coarse platform family, never the full user agent or device identifiers.
    function detectDevicePlatform(nav) {
        const hint=String(nav?.userAgentData?.platform||'');
        const ua=String(nav?.userAgent||'');
        const platform=String(nav?.platform||'');
        if (/android/i.test(hint))return 'android';
        if (/ios|ipados|macos/i.test(hint))return 'apple';
        if (/android/i.test(ua))return 'android';
        if (/\b(?:iPhone|iPad|iPod|Macintosh|Mac OS X)\b/i.test(ua)||/^(?:iPhone|iPad|iPod|Mac)/i.test(platform))return 'apple';
        if (/windows|linux|chrome\s?os|cros/i.test(hint+' '+ua+' '+platform))return 'computer';
        return null;
    }
    const localPlatform=detectDevicePlatform(typeof navigator!=='undefined'?navigator:null);
    function devicePlatformMarkup(platform) {
        let label,icon;
        if(platform==='apple'){
            label='Apple';
            icon='<path fill="currentColor" d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01ZM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.57-2.33 4.5-3.74 4.25Z"/>';
        }else if(platform==='android'){
            label='Android';
            icon='<path fill="currentColor" fill-rule="evenodd" d="M2.5 16a9.5 9.5 0 0 1 19 0v2h-19v-2ZM7 13a1.15 1.15 0 1 0 2.3 0A1.15 1.15 0 1 0 7 13Zm7.7 0a1.15 1.15 0 1 0 2.3 0 1.15 1.15 0 1 0-2.3 0Z"/><path d="m6.5 8.6-2-3.5m13 3.5 2-3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none"/>';
        }else if(platform==='computer'){
            label='PC';
            icon='<rect x="3" y="4.5" width="18" height="13" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 17.5v3m-4 0h8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>';
        }else return '';
        return '<span class="joint-device-platform"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">'+icon+'</svg><span>'+label+'</span></span>';
    }
    function localStatus() {return {id:s.id,name:s.name,platform:localPlatform,sensor:s.sensor && now()-s.lastSample<2000,rate:sampleRate(),visible:document.visibilityState==='visible',point:pointFor()?.id||null,state:s.run?.state||'idle',calibrated:s.calibration.complete};}
    function sampleRate() {const a=s.rateTimes; return a.length>2?(a.length-1)*1000/(a[a.length-1]-a[0]):0;}
    // Keep the actual article/text DOM nodes during live status refreshes.
    // Replacing jointDevices.innerHTML every second discards Chrome Android's
    // scroll anchor mid-fling, causing the observed jump to the beginning.
    function patchDeviceMarkup(container,markup) {
        if(container.innerHTML===markup)return;
        const template=document.createElement('template');
        template.innerHTML=markup;
        const patch=(parent,next)=>{
            let current=parent.firstChild;
            for(let wanted=next.firstChild;wanted;wanted=wanted.nextSibling){
                if(!current){parent.appendChild(wanted.cloneNode(true));continue;}
                if(current.nodeType!==wanted.nodeType||current.nodeName!==wanted.nodeName){
                    const following=current.nextSibling;
                    parent.replaceChild(wanted.cloneNode(true),current);
                    current=following;
                    continue;
                }
                if(current.nodeType===3){
                    if(current.nodeValue!==wanted.nodeValue)current.nodeValue=wanted.nodeValue;
                }else if(current.nodeType===1){
                    for(const attr of [...current.attributes])
                        if(!wanted.hasAttribute(attr.name))current.removeAttribute(attr.name);
                    for(const attr of [...wanted.attributes])
                        if(current.getAttribute(attr.name)!==attr.value)current.setAttribute(attr.name,attr.value);
                    const unchangedI18nLabel=current.hasAttribute('data-joint-device-label')&&
                        wanted.hasAttribute('data-joint-device-label')&&
                        current.getAttribute('data-joint-device-label')===wanted.getAttribute('data-joint-device-label');
                    if(!unchangedI18nLabel)patch(current,wanted);
                }
                current=current.nextSibling;
            }
            while(current){
                const following=current.nextSibling;
                parent.removeChild(current);
                current=following;
            }
        };
        patch(container,template.content);
    }
    function deviceLabel(phrase) {
        const safe=escape(phrase);
        return '<span data-joint-device-label="'+safe+'">'+safe+'</span>';
    }
    const deviceSeparator=' <span class="joint-device-separator" aria-hidden="true">·</span> ';
    function activeSetupReadinessIndex() {
        if(s.role==='host')return Number.isInteger(s.setupPlan?.activeIndex)?s.setupPlan.activeIndex:null;
        if(s.role==='guest')return s.setupMeasure?.index??null;
        return null;
    }
    function setupReadinessState() {
        const index=activeSetupReadinessIndex();
        if(index===null)return null;
        const revision=s.setupMeasure?.id??s.setupStateRevision??0;
        const key=String(s.session||'')+':'+index+':'+revision;
        if(!s.setupReadiness||s.setupReadiness.key!==key)
            s.setupReadiness={key,index,local:false,hostReady:false,peers:new Map(),starting:false};
        return s.setupReadiness;
    }
    function setupReadinessPeers() {
        if(s.role!=='host')return [];
        const setup=s.setupPlan?.setups?.[s.setupPlan.activeIndex];
        const ids=[...new Set((setup?.assignments||[]).map(a=>a.deviceId).filter(id=>id&&id!==s.id))];
        return ids.map(id=>s.peers.get(id)).filter(Boolean);
    }
    function sendSetupMeasure(peer) {
        const measure=s.setupMeasure;
        if(!measure||peer.setupMeasureAck===measure.id)return;
        const assignment=s.setupPlan?.setups[measure.index]?.assignments.find(a=>a.deviceId===peer.id);
        if(assignment)send(peer,{type:'SETUP_MEASURE_OPEN',id:measure.id,index:measure.index,pointId:assignment.pointId});
    }
    function setupReadinessError() {
        const ready=setupReadinessState();
        if(!ready)return 'Activa un setup antes de confirmar la posición.';
        const local=localStatus();
        if(!local.sensor||!local.visible)return 'Activa el acelerómetro y mantén la página visible.';
        if(!pointFor())return 'Asigna este móvil a un punto del setup.';
        if(!local.calibrated)return 'Completa la calibración de ejes antes de confirmar.';
        if(s.role==='host') {
            const setup=s.setupPlan?.setups?.[ready.index];
            if(!setup||!currentValid())return 'Activa un setup válido antes de confirmar.';
            if(!s.calibration.complete)return 'Completa la calibración de ejes del maestro.';
            const peers=setupReadinessPeers();
            const requiredIds=new Set((setup.assignments||[]).map(a=>a.deviceId).filter(id=>id&&id!==s.id));
            if(!s.setupPlan.singleSensor&&!requiredIds.size)return 'Conecta el móvil asignado a este setup.';
            if(peers.length!==requiredIds.size)return 'Conecta todos los móviles asignados a este setup.';
            if(peers.some(p=>p.channel?.readyState!=='open'||!p.status?.sensor||!p.status?.visible||
                !p.status?.calibrated||now()-p.lastSeen>6000))
                return 'Espera a que todos los móviles tengan el sensor preparado.';
            if(peers.length&&!s.syncCalibration.accepted)return 'Completa la sincronización antes de confirmar.';
        } else {
            const host=[...s.peers.values()].find(p=>p.channel?.readyState==='open');
            if(!host||local.point!==s.setupMeasure?.pointId)return 'Espera a que el maestro active un setup válido.';
            if(!s.syncCalibration.accepted||s.syncModel.count<8)return 'Completa la sincronización física antes de confirmar.';
        }
        return '';
    }
    async function maybeStartSetupMeasurement(state) {
        if(s.role!=='host'||!state||!state.local||state.starting||running()||s.transaction)return;
        const peers=setupReadinessPeers();
        if(peers.some(peer=>state.peers.get(peer.id)!==true))return;
        state.starting=true;
        renderDevices();
        try { await startRun(); }
        catch(error) {
            state.local=false;state.hostReady=false;state.peers.clear();state.starting=false;
            broadcast({type:'SETUP_READY_RESET',setupIndex:state.index,measureId:s.setupMeasure?.id});
            renderDevices();
            throw error;
        }
    }
    async function confirmSetupReady() {
        const state=setupReadinessState();
        if(!state)return startRun();
        const error=setupReadinessError();
        if(error)throw Error(error);
        if(state.local)return;
        state.local=true;
        if(s.role==='guest') {
            const host=[...s.peers.values()].find(p=>p.channel?.readyState==='open');
            if(!host){state.local=false;throw Error('No hay conexión con el maestro.');}
            if(!send(host,{type:'SETUP_READY',setupIndex:state.index,measureId:s.setupMeasure.id,ready:true})){
                state.local=false;throw Error('No se pudo enviar la confirmación al maestro. Vuelve a pulsar el botón.');
            }
        } else broadcast({type:'SETUP_READY_STATUS',setupIndex:state.index,measureId:s.setupMeasure?.id,ready:true});
        renderDevices();
        await maybeStartSetupMeasurement(state);
    }

    function renderDevices() {
        const local=localStatus(),localPoint=pointFor();
        const localName=s.name==='Maestro'?deviceLabel('Maestro'):escape(s.name);
        let html='<article class="joint-device-card"><div class="joint-device-heading"><strong>'+
            localName+deviceSeparator+deviceLabel(s.role==='host'?'Maestro':'Este móvil')+
            '</strong>'+devicePlatformMarkup(local.platform)+'</div><p>'+
            deviceLabel(local.sensor?'Sensor activo':'Sensor sin datos recientes')+deviceSeparator+
            (local.rate?local.rate.toFixed(1)+' Hz':'— Hz')+deviceSeparator+
            (localPoint?.name?escape(localPoint.name):deviceLabel('Sin punto asignado'))+
            '</p><small>'+deviceLabel(local.calibrated?'Ejes calibrados':'Calibración de ejes pendiente')+
            deviceSeparator+deviceLabel(local.visible?'Página visible':'Página oculta')+'</small></article>';
        for(const p of s.peers.values()){
            const st=p.status||{},m=p.model,peerPoint=pointFor(p.id);
            const clock=m?.count?
                deviceLabel('RTT mínimo:')+' '+m.rtt.toFixed(2)+' ms'+deviceSeparator+
                deviceLabel('desfase estimado:')+' '+m.offset.toFixed(2)+' ms'+deviceSeparator+
                m.count+' '+deviceLabel('intercambios'):
                deviceLabel('Relojes pendientes de estimación');
            const peerName=p.name==='Maestro'?deviceLabel('Maestro'):
                p.name?escape(p.name):deviceLabel('Conectando…');
            html+='<article class="joint-device-card"><div class="joint-device-heading"><strong>'+
                peerName+'</strong>'+devicePlatformMarkup(st.platform)+'</div><p>'+
                deviceLabel(p.channel?.readyState==='open'?'Conectado':'Desconectado')+deviceSeparator+
                deviceLabel(st.sensor?'Sensor activo':'Sensor sin confirmar')+deviceSeparator+
                (finite(st.rate)?st.rate.toFixed(1)+' Hz':'— Hz')+'</p><p>'+
                (peerPoint?.name?escape(peerPoint.name):deviceLabel('Sin punto asignado'))+
                deviceSeparator+deviceLabel(p.route||'Ruta pendiente de comprobar')+
                '</p><small>'+deviceLabel(st.calibrated?'Ejes calibrados':'Calibración pendiente')+
                deviceSeparator+clock+'</small></article>';
        }
        if(s.role==='guest'&&s.syncModel.count)
            html+='<p class="joint-help">'+deviceLabel('Mi reloj respecto al maestro:')+
                ' '+s.syncModel.offset.toFixed(2)+' ms '+deviceLabel('(estimado)')+'. '+
                deviceLabel('RTT mínimo:')+' '+s.syncModel.rtt.toFixed(2)+' ms.</p>';
        patchDeviceMarkup($('jointDevices'),html);
        const hasParticipants=[...s.peers.values()].some(p=>p.channel?.readyState==='open');
        const measuring=!!running()||!!s.transaction;
        const ready=setupReadinessState();
        const setupMode=!!ready;
        // Setup acquisition stays on this instrument screen while each operator
        // confirms position. No tab or second start action is needed.
        $('jointStart').hidden=measuring||(s.role!=='host'&&!setupMode);
        const activeIndex=s.setupPlan?.activeIndex;
        const activeSetup=Number.isInteger(activeIndex)?s.setupPlan.setups[activeIndex]:null;
        const measuredAlready=!!(activeSetup?.measuredRunId||activeSetup?.completedRunId);
        const needsSetupActivation=!!s.setupPlan&&
            (activeIndex===null||!currentValid()||
             (measuredAlready&&s.setupRepeatArmedIndex!==activeIndex)||
             (!s.setupPlan.singleSensor&&s.setupPlan.masterPointId!==s.setupMasterChoice));
        if(setupMode) {
            const allPeersReady=s.role==='host'&&setupReadinessPeers().every(peer=>ready.peers.get(peer.id)===true);
            $('jointStart').disabled=measuring||ready.local||(s.role==='host'&&needsSetupActivation)||!!setupReadinessError();
            $('jointStartLabel').textContent=ready.local?
                (s.role==='host'?(allPeersReady?'Iniciando medida automáticamente…':'Esperando confirmación del participante…'):
                    (ready.hostReady?'Ambos listos; iniciando…':'Esperando confirmación del maestro…')):
                (s.role==='host'&&setupReadinessPeers().some(peer=>ready.peers.get(peer.id)===true)?
                    'El participante está listo; confirma tu posición':'Confirmar que estoy listo y en posición');
            $('jointStart').setAttribute('aria-pressed',String(ready.local));
        } else {
            $('jointStart').disabled=measuring||needsSetupActivation||
                !s.calibration.complete||(hasParticipants&&!s.syncCalibration.accepted);
            $('jointStartLabel').textContent='Iniciar medida';
            $('jointStart').setAttribute('aria-pressed','false');
        }
        $('jointStop').hidden=!measuring;
        $('jointInstrumentBack').disabled=measuring||!!ready?.local;
        for(const b of document.querySelectorAll('#jointTabs [data-joint-tab]'))
            b.disabled=(s.role==='guest'&&['Results','Compare','OMA'].includes(b.dataset.jointTab))||
                ((measuring||!!ready?.local)&&b.dataset.jointTab!=='Measure');
        document.body.classList.toggle('joint-measuring',$('jointPanelMeasure').hidden===false&&measuring);
        $('jointSoloHint').hidden=s.role!=='host'||hasParticipants;
        $('jointDuration').disabled=s.role!=='host'||!!running()||!!s.transaction;
        $('jointSetupDuration').disabled=$('jointDuration').disabled;
        $('jointEnableSensor').disabled=s.sensorEnabled;
        $('jointStop').disabled=!measuring;
        $('jointPair').disabled=!!running()||!!s.transaction;
        if(!$('jointPanelSync').hidden)renderSyncCalibration();
        if(!$('jointPanelSetups').hidden){renderSetups();renderMeasureGuide();}
        if(!$('jointPanelMeasure').hidden && !measuring)renderMeasureGuide();
        const currentSetup=s.setupPlan?.activeIndex;
        const label=currentSetup!=null?'Setup '+(currentSetup+1)+' · adquisición':'Adquisición · VWOMA';
        if($('jointInstrumentTitle').textContent!==label)$('jointInstrumentTitle').textContent=label;
    }

    /* WebRTC transport and QR signaling are separate from acquisition and clocks.
       Keep method bindings writable for the existing diagnostic test harness. */
    let { encodeToken, decodeToken, stopQrCycle, qrTransferPages, renderQrPage, acceptQrPage, showToken, openPair, browserLabel, isAndroidChrome, updateAndroidNearbyNotice, diagnosticEvent, diagnosticText, showPairDiagnostic, pairingError, gather, candidateSummary, parsedCandidates, candidateEndpoint, candidateLabel, candidateDetails, icePairSnapshot, captureIceStats, scheduleIceStats, pairingDetails, pairStatus, disposePeer, failPair, watchPair, localDescription, pairingAction, retryPair, wirePeer, newPeer, send, broadcast, wireChannel, checkRoute, invite, createGuestAnswer, readCode, stopScan, scanCode } = globalThis.VWOMATransport.createTransport({
        s, VERSION, STUN_SERVERS, MAX_PEERS, MAX_TOKEN, MAX_MESSAGE, QR_CHUNK_SIZE, MAX_QR_PAGES, uid, now, finite, $, running, tell, incident, guard, tab, open,
        workspace: (...args) => workspace(...args), requireHostEdit, localStatus,
        renderDevices: (...args) => renderDevices(...args), savePlan, renderPlan,
        startSync: (...args) => startSync(...args),
        onMessage: (...args) => onMessage(...args),
        revealActionTarget
    });

    // Clock estimation is independent of WebRTC and of the browser UI.
    // Retain the original default model for participant -> master conversion.
    const clockModel = globalThis.VWOMAClockModel.createClockModel({now, finite});
    const { median, clockFit, fitSetupClock, fromMaster, validModel,
            modelOffsetAt, offsetResidual, selectedForModel, syncMetric } = clockModel;
    const toMaster=(t,m=s.syncModel)=>clockModel.toMaster(t,m);

    function syncOnce(p,phase='idle',runId=null) {
        if(p.channel?.readyState!=='open')return;
        const id=uid(),t1=now();p.requests.set(id,{time:t1,phase,runId});send(p,{type:'SYNC_REQUEST',id,t1});
        if(!p.lastRequestCleanup || t1-p.lastRequestCleanup>=1000){for(const [key,request] of p.requests)if(t1-request.time>10000)p.requests.delete(key);p.lastRequestCleanup=t1;}
    }
    async function startSync(p,count=24,spacing=100,phase='connection',runId=null) {
        if(p.syncing&&p.syncPromise)await p.syncPromise;
        p.syncing=true;
        p.syncPromise=(async()=>{
            try {for(let i=0;i<count&&p.channel?.readyState==='open';i++){syncOnce(p,phase,runId);await pause(spacing);}}
            finally {p.syncing=false;p.syncPromise=null;}
        })();
        return p.syncPromise;
    }

    // Only host-directed section changes scroll the guest's page.
    // Repeated axis messages must not restart scrolling mid-gesture.
    let lastGuestSyncViewId=null;
    function followHostSyncView(id) {
        const firstView=lastGuestSyncViewId!==id;
        lastGuestSyncViewId=id;
        tab('Sync');
        renderSyncCalibration();
        if(firstView&&!$('jointPhysicalSync').hidden)
            revealActionTarget('jointPhysicalSync','start');
    }

    async function onMessage(p,m,received) {
        if(m.type==='HELLO') {
            if(m.id!==p.id)throw Error('Identificador de dispositivo inesperado.');
            p.name=String(m.name||'Móvil').slice(0,40);p.status=m.status;renderPlan();renderDevices();
            // A freshly connected phone also receives the current campaign.
            if(s.role==='host'){
                send(p,{type:'SETUPS_STATE',state:hostSetupSnapshot()});
                sendSetupMeasure(p);
            }
            return;
        }
        if(m.type==='STATUS'){p.status=m.status;p.name=String(m.status?.name||p.name).slice(0,40);return;}
        if(m.type==='SETUPS_REQUEST'&&s.role==='host'){
            // The participant is a read-only subscriber, never an editor.
            send(p,{type:'SETUPS_STATE',state:hostSetupSnapshot()});
            return;
        }
        if(m.type==='SETUPS_STATE_ACK'&&s.role==='host'){
            if(Number.isSafeInteger(m.revision)&&m.revision===s.setupStateRevision)
                p.setupStateAck=m.revision;
            return;
        }
        if(m.type==='SETUPS_STATE'&&s.role==='guest'){
            if(p.id!==[...s.peers.keys()][0])return;
            const updated=setupObserver.receive(m.state);
            // ACK both a new valid snapshot and a duplicate resend. The host
            // can retry until the participant confirms this precise revision.
            if(s.remoteSetups&&m.state?.revision===s.remoteSetups.revision)
                send(p,{type:'SETUPS_STATE_ACK',revision:s.remoteSetups.revision});
            if(updated&&!$('jointPanelSetups').hidden)renderSetups();
            return;
        }
        if(m.type==='SYNC_REQUEST'&&s.role==='guest') {
            if(typeof m.id!=='string'||!finite(m.t1))return;
            send(p,{type:'SYNC_REPLY',id:m.id,t1:m.t1,t2:received,t3:now()});return;
        }
        if(m.type==='SYNC_REPLY'&&s.role==='host') {
            const request=p.requests.get(m.id);if(request===undefined)return;p.requests.delete(m.id);
            const t1=request.time;
            if(!finite(m.t2)||!finite(m.t3)||m.t3<m.t2)return;
            const rtt=(received-t1)-(m.t3-m.t2);if(rtt<0||rtt>2000)return;
            const row={t1,t2:m.t2,t3:m.t3,t4:received,rtt,offset:((m.t2-t1)+(m.t3-received))/2,local:(m.t2+m.t3)/2,phase:request.phase,runId:request.runId};
            if(row.phase==='during'&&s.run?.id===row.runId){p.runExchanges ||= [];p.runExchanges.push(row);}else{p.samples.push(row);if(p.samples.length>MAX_SYNC_SAMPLES)p.samples.shift();}
            if(!p.lastModelUpdate || received-p.lastModelUpdate>=250){p.model=clockFit(p.samples);p.lastModelUpdate=received;if(p.model)send(p,{type:'CLOCK_MODEL',model:p.model});}
            return;
        }
        if(m.type==='CLOCK_MODEL'&&s.role==='guest') {
            if(!validModel(m.model))return;
            s.syncModel={...m.model,updated:now()};p.model=m.model;
            if(m.exchange){s.syncLog.push(m.exchange);if(s.syncLog.length>MAX_SYNC_SAMPLES)s.syncLog.shift();}
            return;
        }
        if(m.type==='SYNC_UI_BEGIN'&&s.role==='guest'){
            if(typeof m.id!=='string'||!m.id)return;
            if(s.syncCalibration.id!==m.id)
                s.syncCalibration={id:m.id,phase:'network',accepted:false,gesture:null,results:{},models:{},correctionMs:0};
            followHostSyncView(m.id);
            return;
        }
        if(m.type==='SYNC_SKIP_PHYSICAL'&&s.role==='guest'){
            if(typeof m.id!=='string'||!m.id||!localStatus().sensor||!s.calibration.complete){
                send(p,{type:'SYNC_SKIP_REJECT',id:m.id,reason:'Sensor o calibración de ejes no disponibles.'});
                return;
            }
            if(s.syncCalibration.id===m.id&&s.syncCalibration.accepted&&s.syncCalibration.physicalSkipped){
                send(p,{type:'SYNC_SKIP_ACK',id:m.id});return;
            }
            // No physical lag and no automatic inversion of calibrated axes.
            // Keep the separately estimated network clock model unchanged.
            s.syncCalibration={
                id:m.id,phase:'accepted',accepted:true,physicalSkipped:true,
                correctionMs:0,gesture:null,results:{},models:{},peerIds:[]
            };
            followHostSyncView(m.id);
            tell('Sincronización física omitida. No se aplica desfase físico (0 ms).');
            renderSyncCalibration();renderDevices();
            send(p,{type:'SYNC_SKIP_ACK',id:m.id});
            return;
        }
        if(m.type==='SYNC_SKIP_ACK'&&s.role==='host'){
            confirmSyncSkipped(p.id,m.id);return;
        }
        if(m.type==='SYNC_SKIP_REJECT'&&s.role==='host'){
            if(s.syncCalibration.id===m.id&&s.syncCalibration.phase==='skipping'){
                s.syncCalibration.phase='failed';s.syncCalibration.accepted=false;
                s.syncCalibration.lastFeedback='Un participante no pudo omitir la sincronización física.';
                tell(p.name+': '+String(m.reason||s.syncCalibration.lastFeedback),true);
                renderSyncCalibration();
            }
            return;
        }
        if(m.type==='SYNC_GUIDE_BEGIN'&&s.role==='guest'){
            if(typeof m.id!=='string'||!localStatus().sensor||!s.calibration.complete)return;
            receiveSyncGuide(m.id);
            // Also covers a guest that missed the early UI notification.
            followHostSyncView(m.id);
            tell('Relojes preparados. Observa el ejemplo antes de comenzar.');
            return;
        }
        if(m.type==='SYNC_UI_SETUPS'&&s.role==='guest'){
            // The master sends this only after every participant has ACKed
            // the applied calibration signs; do not jump on partial results.
            if(typeof m.id!=='string'||m.id!==s.syncCalibration.id||!s.syncCalibration.accepted)return;
            tab('Setups');
            if(!$('jointPanelSetups').hidden)
                revealActionTarget('jointPanelSetups','start');
            return;
        }
        if(m.type==='SYNC_AXIS_PROGRESS'&&s.role==='guest'){
            if(s.syncCalibration.id!==m.id||!['x','y','z'].includes(m.axis)||!finite(m.lag)||!finite(m.correlation))return;
            const state=s.syncCalibration;
            state.results[s.id]??={axes:{},accepted:false,correctionMs:0};
            state.results[s.id].axes[m.axis]={axis:m.axis,lag:m.lag,correlation:m.correlation};
            state.phase='gesture-ready';state.guidePhase='ready';state.gesture=null;
            state.lastFeedback='✓ Eje '+m.axis.toUpperCase()+' sincronizado. Espera al siguiente gesto.';
            renderSyncCalibration();
            return;
        }
        if(m.type==='SYNC_AXIS_RETRY'&&s.role==='guest'){
            if(s.syncCalibration.id!==m.id||!['x','y','z'].includes(m.axis))return;
            const state=s.syncCalibration;
            if(state.results?.[s.id]?.axes)delete state.results[s.id].axes[m.axis];
            state.phase='gesture-ready';state.guidePhase='ready';state.gesture=null;
            state.lastFeedback='Repetir eje '+m.axis.toUpperCase()+'. Espera al maestro.';
            renderSyncCalibration();
            return;
        }
        if(m.type==='SYNC_GESTURE_ARM'&&s.role==='guest') {
            if(typeof m.id!=='string'||!finite(m.start)||!finite(m.end)||m.end-m.start<6000||!localStatus().sensor||!s.calibration.complete){send(p,{type:'SYNC_GESTURE_REJECT',id:m.id,reason:'Sensor o calibración de ejes no disponibles.'});return;}
            armSyncGesture(m,s.syncModel);send(p,{type:'SYNC_GESTURE_READY',id:m.id});tell('Prueba física preparada. Sigue la cuenta atrás junto al maestro.');return;
        }
        if(m.type==='SYNC_GESTURE_READY'&&s.role==='host')return;
        if(m.type==='SYNC_GESTURE_REJECT'&&s.role==='host'){if(s.syncCalibration.id===m.id){s.syncCalibration.phase='failed';tell(p.name+': '+String(m.reason||'no pudo preparar la prueba.'),true);renderSyncCalibration();}return;}
        if(m.type==='SYNC_GESTURE_CHUNK'&&s.role==='host') {
            if(s.syncCalibration.id!==m.id||!['x','y','z'].includes(m.axis)||!Number.isInteger(m.index)||!Number.isInteger(m.total)||m.total<1||m.total>40||m.index<0||m.index>=m.total||!Array.isArray(m.samples)||m.samples.length>400||!m.calibration?.map)return;
            p.gestureChunks ||= {};
            const key=m.id+':'+m.axis;
            let item=p.gestureChunks[key];
            if(!item)item=p.gestureChunks[key]={total:m.total,parts:new Array(m.total),calibration:m.calibration};
            if(item.total!==m.total)return;
            item.parts[m.index]=m.samples;
            if(Array.from({length:item.total},(_,i)=>Array.isArray(item.parts[i])).every(Boolean)) {
                delete p.gestureChunks[key];
                return onMessage(p,{type:'SYNC_GESTURE_RESULT',id:m.id,axis:m.axis,samples:item.parts.flat(),calibration:item.calibration},received);
            }
            return;
        }
        if(m.type==='SYNC_GESTURE_RESULT'&&s.role==='host') {
            // Conserva incluso las ventanas cortas para diagnosticar por qué falló el iPhone.
            if(s.syncCalibration.id!==m.id||!Array.isArray(m.samples)||m.samples.length>16000)return;
            if(!m.calibration?.map)return;
            if(!['x','y','z'].includes(m.axis))return;
            const result=s.syncCalibration.results[p.id]||{windows:{},axes:{},calibration:m.calibration,accepted:false};
            result.windows[m.axis]=m.samples;result.calibration=m.calibration;s.syncCalibration.results[p.id]=result;renderSyncCalibration();return;
        }
        if(m.type==='SYNC_GESTURE_APPLY'&&s.role==='guest') {
            if(s.syncCalibration.id!==m.id||!finite(m.correctionMs)||!m.axes)return;
            try {
                // The master's axis convention is authoritative. These are
                // ABSOLUTE coefficient signs, never relative multipliers:
                // applying the same message twice cannot invert an axis twice.
                const calibration=calibrationMath.applyAlignedSigns(s.calibration,m.calibrationSigns);
                const signInversions=['x','y','z'].filter(axis=>m.axes[axis]?.polarity===-1);
                s.calibration=calibration;
                const signs={x:calibration.map.x.sign,y:calibration.map.y.sign,z:calibration.map.z.sign};
                s.syncCalibration.results[s.id]={axes:m.axes,correctionMs:m.correctionMs,
                    calibrationSigns:signs,signInversions,accepted:true};
                s.syncCalibration.calibrationSigns=signs;
                s.syncCalibration.signInversions=signInversions;
                s.syncCalibration.correctionMs=m.correctionMs;
                s.syncCalibration.accepted=true;s.syncCalibration.phase='accepted';
                // The host cannot mark sync accepted before receiving this ACK.
                send(p,{type:'SYNC_SIGNS_ACK',id:m.id,calibrationSigns:signs});
                tell('Sincronización validada. Coeficientes X/Y/Z: '+
                    ['x','y','z'].map(axis=>axis.toUpperCase()+' × '+(signs[axis]>0?'+1':'−1')).join(', ')+
                    '. Corrección temporal '+m.correctionMs.toFixed(2)+' ms.');
                renderCalibration();renderSyncCalibration();renderDevices();return;
            }catch(error){
                send(p,{type:'SYNC_SIGNS_REJECT',id:m.id,reason:String(error?.message||error)});
                tell('No se pudieron aplicar los signos de sincronización: '+String(error?.message||error),true);
                return;
            }
        }
        if(m.type==='SYNC_SIGNS_ACK'&&s.role==='host'){
            confirmSyncApplied(p.id,m.id,m.calibrationSigns);
            return;
        }
        if(m.type==='SYNC_SIGNS_REJECT'&&s.role==='host'){
            if(s.syncCalibration.id===m.id&&s.syncCalibration.phase==='applying'){
                s.syncCalibration.phase='failed';s.syncCalibration.accepted=false;
                s.syncCalibration.lastFeedback='El participante rechazó la corrección de signos.';
                tell(p.name+': '+String(m.reason||'no pudo aplicar los coeficientes.'),true);
                renderSyncCalibration();
            }
            return;
        }
        if(m.type==='PLAN'&&s.role==='guest'&&!running()) {
            s.plan=checkPlan(m.plan);
            s.selected=pointFor()?.id||s.plan.points[0]?.id;
            renderPlan();renderDevices();
            return;
        }
        if(m.type==='SETUP_MEASURE_OPEN'&&s.role==='guest'){
            if(s.peers.get(p.id)!==p||typeof m.id!=='string'||!Number.isInteger(m.index)||
                m.index<0||m.index>=MAX_POINTS||typeof m.pointId!=='string'||
                running()||s.transaction||$('jointWorkspace').hidden)return;
            if(s.setupMeasure?.id!==m.id){
                s.setupMeasure={id:m.id,index:m.index,pointId:m.pointId};
                tab('Measure');
                renderDevices();
            }
            if(!$('jointPanelMeasure').hidden)send(p,{type:'SETUP_MEASURE_ACK',id:m.id});
            return;
        }
        if(m.type==='SETUP_MEASURE_ACK'&&s.role==='host'){
            if(s.setupMeasure?.id===m.id)p.setupMeasureAck=m.id;
            return;
        }
        if(m.type==='SETUP_MEASURE_CLOSE'&&s.role==='guest'){
            if(s.setupMeasure?.id===m.id&&!running()){
                s.setupMeasure=null;s.setupReadiness=null;
                if(!$('jointPanelMeasure').hidden)tab('Setups');
                renderDevices();
            }
            return;
        }
        if(m.type==='SETUP_READY'&&s.role==='host') {
            const state=setupReadinessState();
            if(state&&s.setupMeasure&&m.measureId===s.setupMeasure.id&&m.setupIndex===state.index&&
                setupReadinessPeers().some(peer=>peer.id===p.id)) {
                state.peers.set(p.id,m.ready===true);
                renderDevices();
                void maybeStartSetupMeasurement(state).catch(error=>tell(error.message,true));
            }
            return;
        }
        if(m.type==='SETUP_READY_STATUS'&&s.role==='guest') {
            const state=setupReadinessState();
            if(state&&m.measureId===s.setupMeasure?.id&&m.setupIndex===state.index) {
                state.hostReady=m.ready===true;
                renderDevices();
            }
            return;
        }
        if(m.type==='SETUP_READY_RESET'&&s.role==='guest') {
            const state=setupReadinessState();
            if(state&&m.measureId===s.setupMeasure?.id&&m.setupIndex===state.index) {
                state.local=false;state.hostReady=false;state.starting=false;
                renderDevices();
            }
            return;
        }
        if(m.type==='PREPARE'&&s.role==='guest') {
            let reason='';
            if(running())reason='Ya hay un ensayo activo.';
            else if(s.run?.finishing)reason='El ensayo anterior todavía se está cerrando.';
            else if(!localStatus().sensor||document.hidden)reason='Sensor sin datos o página oculta.';
            else if(!pointFor())reason='Falta asignación a un punto.';
            // La ráfaga y el gesto ya han fijado la corrección del ensayo. El reloj
            // puede llevar más de 15 s sin mensajes porque el gesto físico dura 12 s.
            else if(!s.syncCalibration.accepted||s.syncModel.count<8)reason='Falta una sincronización física válida.';
            else if(typeof m.runId!=='string'||!finite(m.duration)||m.duration<5||m.duration>1800)reason='Duración no válida.';
            if(!reason)s.pending={id:m.runId,duration:m.duration,expires:now()+15000};
            send(p,{type:'READY',runId:m.runId,ok:!reason,reason});tell(reason||'Preparado. Esperando confirmación del maestro.',!!reason);return;
        }
        if(m.type==='READY'&&s.role==='host') {
            if(s.transaction?.id===m.runId){s.transaction.ready.set(p.id,{ok:m.ok===true,reason:String(m.reason||'')});}return;
        }
        if(m.type==='START_AT'&&s.role==='guest') {
            if(s.run?.id===m.runId){send(p,{type:'START_ACK',runId:m.runId});return;}
            if(!s.pending||s.pending.id!==m.runId||s.pending.expires<now()||!finite(m.start)||!finite(m.end)||m.end-m.start!==s.pending.duration*1000||m.start-toMaster(now())<500||!localStatus().sensor) {send(p,{type:'START_REJECT',runId:m.runId});return;}
            beginRun(m.runId,m.start,m.end,s.pending.duration);s.pending=null;send(p,{type:'START_ACK',runId:m.runId});return;
        }
        if(m.type==='START_ACK'&&s.role==='host'){if(s.transaction?.id===m.runId)s.transaction.acks.add(p.id);return;}
        if(m.type==='START_REJECT'&&s.role==='host'){if(s.transaction?.id===m.runId)s.transaction.error='Un participante no pudo programar el inicio.';return;}
        if(m.type==='STOP_REQUEST'&&s.role==='host'){stopRun('Solicitud de '+p.name);return;}
        if(m.type==='STOP_AT'&&s.role==='guest') {
            if(s.run?.id===m.runId&&running()&&finite(m.end)){s.run.end=Math.max(s.run.start,Math.min(s.run.end,m.end));incident('stop','Parada anticipada del maestro');}return;
        }
        if(m.type==='ABORT'&&s.role==='guest') {if(s.pending?.id===m.runId)s.pending=null;if(s.run?.id===m.runId&&running()){s.run.state='cancelled';incident('cancel',m.reason||'Ensayo cancelado');await finishRun(true);}return;}
        if(['TRANSFER_BEGIN','TRANSFER_CHUNK','TRANSFER_END','TRANSFER_ACK'].includes(m.type)){
            await handleTransferMessage(p,m);return;
        }
    }
    /* Browser storage and run recovery are delegated to the persistence layer.
       Database name is explicit so /pruebas/ can use a separate data store. */
    const {persist, persistBeforeClosing, storedRuns, storedChunks, saveCampaignSetup, storedCampaignSetups} =
        globalThis.VWOMAPersistence.createPersistence({
            s, runMeta, incident, tell,
            databaseName:'upm-joint-vwoma-preview-v1',
            indexedDB:typeof indexedDB==='undefined'?null:indexedDB,
            IDBKeyRange:typeof IDBKeyRange==='undefined'?null:IDBKeyRange,
            structuredClone:value=>structuredClone(value),
            setTimeout, clearTimeout
        });
    const repairArchivedPreviewMeta=meta=>meta?.schema==='pasarelas-upm-joint-vwoma-preview-v1'?{...meta,schema:'pasarelas-upm-joint-v1'}:meta;
    async function recover() {
        const entries=await storedRuns();
        $('jointRecoveryList').replaceChildren();
        if(!entries.length){$('jointRecoveryList').textContent='No hay registros locales guardados.';return;}
        for(const entry of entries.sort((a,b)=>b.meta.created.localeCompare(a.meta.created))) {
            const b=document.createElement('button');b.type='button';b.className='joint-secondary';b.textContent=entry.meta.created.slice(0,19)+' · '+entry.meta.device.name;
            b.onclick=guard(async()=>{
                const chunks=await storedChunks(entry.key);
                download('recuperado_'+entry.meta.id+'.json',{...repairArchivedPreviewMeta(entry.meta),recovered:true,samples:chunks.flatMap(v=>v.rows)});
            });$('jointRecoveryList').append(b);
        }
    }
    async function enableSensor() {
        if(!window.isSecureContext)throw Error('Abre la web mediante HTTPS para usar el acelerómetro.');
        if(s.sensorEnabled)return;
        s.sensor=false;s.sensorSource='';

        if(typeof DeviceMotionEvent==='undefined')throw Error('Este navegador no ofrece DeviceMotionEvent.');
        if(typeof DeviceMotionEvent.requestPermission==='function'&&await DeviceMotionEvent.requestPermission()!=='granted')throw Error('Debes permitir el acceso al movimiento.');
        window.addEventListener('devicemotion',motion);s.sensorEnabled=true;s.sensorSource='DeviceMotionEvent';
        tell('Esperando datos del acelerómetro mediante DeviceMotionEvent…');showCalibration();renderDevices();
        setTimeout(()=>{if(s.sensorEnabled&&!s.sensor)tell('No llegan datos mediante '+s.sensorSource+'. Revisa permiso de movimiento/sensores, que la página esté visible y que no esté activada la privacidad de sensores del teléfono.',true);},4000);
    }
    /* Axis calibration and physical clock correction are managed separately.
       Preserve original call sites and late-bind transport callbacks. */
    const calibrationMath=globalThis.VWOMACalibrationMath.createMath({
        median, finite, sampleRate
    });
    const {renderSyncCalibration, axisResultMarkup, showCalibration, calibrationAxisName, renderCalibration, renderCalibrationCountdown, beginCalibrationGuide, receiveSyncGuide, startCalibration, chooseManualCalibration, setManualCalibration, finishCalibration, correctedVector, armSyncGesture, startSyncCalibration, skipSyncCalibration, confirmSyncSkipped, startSyncGesture, finalizeSyncGesture, confirmSyncApplied}=
        globalThis.VWOMACalibration.createController({
            s, $, escape, now, toMaster, finite, sampleRate, tell,
            renderDevices:(...args)=>renderDevices(...args),
            tab, requireHostEdit, localStatus,
            startSync:(...args)=>startSync(...args), pause, clockFit,
            send:(...args)=>send(...args),
            broadcast:(...args)=>broadcast(...args),
            uid, structuredClone, setTimeout, median, math:calibrationMath, revealActionTarget,
            onSyncAccepted:()=>{
                // Let the operator choose the fixed reference and explicitly
                // generate the campaign. Synchronization must not replace it.
                tab('Setups');
                broadcast({type:'SYNC_UI_SETUPS',id:s.syncCalibration.id});
            }
        });

    // Ambos controles comparten la duración utilizada por la adquisición.
    const setupDuration=$('jointSetupDuration'), measureDuration=$('jointDuration');
    setupDuration.addEventListener('input',()=>{measureDuration.value=setupDuration.value;});
    measureDuration.addEventListener('input',()=>{setupDuration.value=measureDuration.value;});

    function motion(event) {
        const a=event.accelerationIncludingGravity;
        if(!a)return;
        recordJointMotion(finite(event.timeStamp)?event.timeStamp:null,a.x,a.y,a.z,finite(event.interval)?event.interval:null);
    }
    function recordJointMotion(timestamp,x,y,z,interval) {
        if(![x,y,z].every(finite))return;
        const received=now();
        // Event creation time, not hardware sampling time. Preserve raw and receipt.
        const used=received;
        if(running()&&s.lastSample&&received-s.lastSample>250)incident('sample-gap','Sin eventos de movimiento durante '+Math.round(received-s.lastSample)+' ms.');
        const run=s.run;
        // Durante el ensayo la malla queda anclada al modelo confirmado al arrancar.
        // Seguimos intercambiando mensajes de reloj para diagnóstico, pero sus ajustes
        // no desplazan retrospectiva ni progresivamente las muestras ya adquiridas.
        const captureModel=run&&activeStates.has(run.state)?run.initialClock:s.syncModel;
        const gesture=s.syncCalibration.gesture;
        // Durante el gesto físico se congela el modelo de reloj con el que se
        // programó la ventana, para evitar pequeños saltos entre eventos.
        const gestureModel=gesture&&gesture.phase!=='finished'?gesture.model:captureModel;
        const masterAtCapture=s.role==='host'?used:toMaster(used,gestureModel);
        const sample=[0,timestamp,received,x,y,z,interval,used,masterAtCapture];
        if(gesture&&gesture.phase!=='finished'&&masterAtCapture>=gesture.start-700&&masterAtCapture<=gesture.end+700)gesture.samples.push([masterAtCapture,x,y,z]);
        const calibration=s.calibration.active;
        if(calibration&&received<calibration.start)calibration.baseline.push([x,y,z]);
        else if(calibration&&received<=calibration.end)calibration.samples.push([x,y,z]);
        s.sensor=true;s.lastSample=received;s.rateTimes.push(received);if(s.rateTimes.length>120)s.rateTimes.shift();
        s.recent.push(sample);while(s.recent.length&&s.recent[0][2]<received-2000)s.recent.shift();
        s.preview.push(sample);if(s.preview.length>600)s.preview.shift();
        if(run&&activeStates.has(run.state)) {
            const t=masterAtCapture;
            if(t>=run.start-1000&&t<=run.end+1000)appendSample(run,sample);
        }
    }
    function stopJointSensor() {
        window.removeEventListener('devicemotion',motion);
        s.sensor=false;s.sensorEnabled=false;s.sensorSource='';
    }
    /* Browser presentation stays here; acquisition only invokes these hooks. */
    // Assigned after the export and storage services have been initialized.
    // The acquisition finish callback always fires before/after record transfers.
    let tryAutoArchive=()=>Promise.resolve(false);
    const acquisitionUi={
        enterRecording:()=>{
            $('jointDurationLabel').textContent='Inicio en';
            $('jointRunTime').textContent='00:04.0';
            document.body.classList.add('recording-lock');ensureJointCharts();
            setTimeout(()=>{s.jointCharts.time?.resize();s.jointCharts.spectrum?.resize();},50);
        },
        runArmed:()=>{renderPlan();renderDevices();tell('Inicio programado. Pantalla y gestos bloqueados durante la medida.');},
        preparing:()=>{
            $('jointDurationLabel').textContent='Preparando…';
            $('jointRunTime').textContent='--:--';
            $('jointMeasureState').textContent='Confirmando dispositivos…';
            renderPlan();renderDevices();
        },
        preparationInterrupted:()=>{
            $('jointMeasureState').textContent='Preparación interrumpida';
            $('jointDurationLabel').textContent='Duración';
            $('jointRunTime').textContent='00:00.0';
        },
        refresh:()=>{renderDevices();renderPlan();},
        exitRecording:()=>{
            document.body.classList.remove('recording-lock','joint-measuring');
            $('jointDurationLabel').textContent='Duración';
        },
        closing:()=>{$('jointMeasureState').textContent='Cerrando registro…';},
        finished:()=>{
            s.setupReadiness=null;
            if(s.role==='guest')s.setupMeasure=null;
            markMeasured();
            const planned=s.role==='host'&&!!s.setupPlan;
            // Guests always return to their read-only campaign. Only the
            // host can review Results / Compare / OMA after acquisition.
            tab(s.role==='guest'||planned?'Setups':'Results');
            renderPlan();renderDevices();renderSetups();renderMeasureGuide();
            if(s.role==='host')renderResults();
            if(planned){
                tell('Ensayo terminado. Guardando automáticamente cuando lleguen los registros de todos los móviles.');
                void tryAutoArchive();
            }
        }
    };
    const {appendSample,startDuringSync,stopDuringSync,requestWake,releaseWake,
           beginRun,startRun,stopRun,finishRun} =
        globalThis.VWOMAAcquisition.createAcquisition({
            s, MAX_SAMPLES, now, running, incident, toMaster, syncOnce,
            navigator, setInterval, clearInterval, requireHostEdit, localStatus,
            pageHidden:()=>document.hidden,
            readDuration:()=>$('jointDuration').value,
            pointFor, tell, pause, finite, uid,
            broadcast:(...args)=>broadcast(...args),
            send:(...args)=>send(...args),
            correctedVector, persist, persistBeforeClosing,
            sendRecord:(...args)=>sendRecord(...args),
            localRecord:(...args)=>localRecord(...args),
            structuredClone, ui:acquisitionUi,
            setupValid:()=>!s.setupPlan||currentValid()
        });

    function runMeta(run) {
        return {schema:'pasarelas-upm-joint-v1',id:run.id,session:run.session,created:run.created,state:run.state,device:run.device,plan:run.plan,setup:run.setup||null,windowMasterMs:{start:run.start,end:run.end,plannedEnd:run.plannedEnd},initialClock:run.initialClock,networkClock:run.networkClock||run.initialClock,finalClock:run.finalClock,syncModels:run.syncModels||{},synchronizationCalibration:run.synchronizationCalibration||null,synchronization:run.sync||[],incidents:run.incidents,sampleColumns:['sequence','eventTimeMs','receiptTimeMs','ax','ay','az','reportedIntervalMs','usedTimeMs','masterTimeAtCaptureMs'],acceleration:'includingGravity',units:'m/s²',timestampMeaning:'DOM event/receipt times; not certified hardware acquisition times',clockFormula:'masterMs = localMs - offset - drift * (localMs - reference)',clockCorrection:'masterTimeAtCaptureMs usa el modelo de reloj robusto fijado al inicio del ensayo más la corrección física fija de la tablilla; los intercambios posteriores solo diagnostican su estabilidad.',userAgent:navigator.userAgent};
    }
    function localRecord() {return s.run?{...runMeta(s.run),samples:s.run.samples}:null;}
    /* Binary file download, validated exports and common-grid interpolation. */
    const {download,exportSession,buildSessionExport,processedCommonExport,exportProcessedJson,exportProcessedCsv,exportCsv,comparisonExport,validComparisonExport,samplePeriodMs,structuralValue,resampleAxis,detrendPoints} =
        globalThis.VWOMAExports.createExports({
            s,finite,median,MAX_PEERS,toMaster,validModel,fitSetupClock,correctedVector,localRecord,
            document,Blob:typeof Blob==='undefined'?null:Blob,
            URL:typeof URL==='undefined'?null:URL,setTimeout
        });
    /* WebRTC file-transfer protocol is kept apart from signal acquisition. */
    const {sendRecord,handleTransferMessage} = globalThis.VWOMARecordTransfer.createTransfer({
        s,MAX_SAMPLES,finite,send:(...args)=>send(...args),
        renderResults:(...args)=>renderResults(...args),
        localRecord,uid,tell,crypto,TextEncoder,Uint8Array,setTimeout,clearTimeout,
        onRecordReceived:()=>{void tryAutoArchive();}
    });

    /* UI rendering of results, clock diagnostics, and cross-device charts. */
    const {renderResults,clearSyncCharts,jointTemporalOptions,histogramBins,histogramMarkup,timelineMarkup,makeHistogramChart,makeTimelineChart,modelSummaryMarkup,renderSyncResults,renderComparison} =
        globalThis.VWOMAResultsView.createResultsView({
            s,$,escape,Chart:typeof Chart==='undefined'?undefined:Chart,
            median,finite,running,syncMetric,selectedForModel,
            enableLegendToggling:(...args)=>enableLegendToggling(...args),
            comparisonExport,samplePeriodMs,structuralValue,
            resampleAxis,detrendPoints,
            clampTemporalXAxis,keepTemporalYAxisCentered,formatYAxisTick
        });

    // OMA/EFDD remains independent of acquisition and WebRTC. The source
    // may be the current finished joint trial, exported JSON, or recovered
    // individual setups from this browser.
    const {renderOMA,bindEvents:bindOmaEvents} =
        globalThis.VWOMAEFDDUI.createController({
            s,$,Chart:typeof Chart==='undefined'?null:Chart,
            efdd:globalThis.VWOMAEFDD,demo:globalThis.VWOMAOmaDemo,
            comparisonExport,download,
            storedRuns,storedChunks,storedCampaignSetups,escape,tell
        });

    // Conserva la leyenda nativa de Chart.js; un clic conmuta el eje en ambas gráficas.
    function toggleJointAxis(event, legendItem, legend) {
        const axis=legendItem.datasetIndex;
        if(!Number.isInteger(axis)||axis<0||axis>2)return;
        const visible=!legend.chart.isDatasetVisible(axis);
        for(const chart of [s.jointCharts.time,s.jointCharts.spectrum]){
            if(!chart)continue;
            chart.setDatasetVisibility(axis,visible);
            chart.update('none');
        }
    }
    function ensureJointCharts() {
        if(typeof Chart==='undefined')return false;
        const common={
            responsive:true,
            maintainAspectRatio:false,
            animation:false,
            events:['click'],
            parsing:false,
            plugins:{legend:{display:true,position:'top',align:'end',onClick:toggleJointAxis,labels:{boxWidth:28,padding:14,font:{size:12}}}},
            scales:{x:{type:'linear',grid:{color:'rgba(0,0,0,.08)'}},y:{grid:{color:'rgba(0,0,0,.08)'}}}
        };
        const datasets=()=>[
            {label:'X',data:[],borderColor:'#1565c0',borderWidth:2,pointRadius:0},
            {label:'Y',data:[],borderColor:'#c62828',borderWidth:2,pointRadius:0},
            {label:'Z',data:[],borderColor:'#2e7d32',borderWidth:2,pointRadius:0}
        ];
        if(!s.jointCharts.time)s.jointCharts.time=new Chart($('jointLive').getContext('2d'),{
            type:'line',data:{datasets:datasets()},
            options:{...common,scales:{
                x:{...common.scales.x,min:0,max:5,title:{display:true,text:'Tiempo (s)'}},
                y:{...common.scales.y,title:{display:true,text:'Aceleración (m/s²)'}}
            }}
        });
        if(!s.jointCharts.spectrum)s.jointCharts.spectrum=new Chart($('jointLiveSpectrum').getContext('2d'),{
            type:'line',data:{datasets:datasets()},
            options:{...common,plugins:{...common.plugins,legend:{display:false}},
                scales:{
                    x:{...common.scales.x,min:0,max:30,title:{display:true,text:'Frecuencia (Hz)'}},
                    y:{...common.scales.y,min:0,title:{display:true,text:'Amplitud'}}
                }}
        });
        return true;
    }
    function drawPreview() {
        if(!ensureJointCharts())return;
        const rows=s.preview.filter(v=>v[2]>now()-5000);if(rows.length<2)return;
        const baseline=s.run?.previewBaseline||[0,0,0],start=rows[0][2],values=rows.map(v=>correctedVector(v.slice(3,6)).map((value,index)=>value-baseline[index]));
        const chart=s.jointCharts.time,max=Math.max(.2,...values.flatMap(v=>v.map(Math.abs))),limit=Math.ceil(max*2)/2;
        chart.data.datasets.forEach((dataset,axis)=>dataset.data=rows.map((row,index)=>({x:(row[2]-start)/1000,y:values[index][axis]})));
        chart.options.scales.x.min=0;chart.options.scales.x.max=5;chart.options.scales.y.min=-limit;chart.options.scales.y.max=limit;chart.update('none');
    }
    function refreshJointPreviewBaseline(run) {
        const quiet=s.recent.filter(sample=>sample[2]>=now()-750).map(sample=>correctedVector(sample.slice(3,6)));
        if(quiet.length<6)return;
        run.previewBaseline=['x','y','z'].map((_,index)=>median(quiet.map(values=>values[index])));
    }
    function drawLiveSpectrum() {
        if(!ensureJointCharts())return;
        const rows=s.preview.filter(v=>v[2]>now()-5000);if(rows.length<16)return;
        const baseline=s.run?.previewBaseline||[0,0,0],source=rows.map(v=>{const q=correctedVector(v.slice(3,6));return {ax:q[0]-baseline[0],ay:q[1]-baseline[1],az:q[2]-baseline[2]};}),rate=sampleRate();if(!finite(rate)||rate<2)return;
        const chart=s.jointCharts.spectrum,spectra=[calculateSpectrum(source,'ax',rate),calculateSpectrum(source,'ay',rate),calculateSpectrum(source,'az',rate)],max=Math.max(.001,...spectra.flatMap(series=>series.map(p=>p.y))),limit=Math.ceil(max*100)/100;
        chart.data.datasets.forEach((dataset,axis)=>dataset.data=spectra[axis]);chart.options.scales.x.min=0;chart.options.scales.x.max=30;chart.options.scales.y.min=0;chart.options.scales.y.max=limit;chart.update('none');
    }
    function formatMeasureCountdown(ms) {
        // Redondeo hacia arriba a 0,1 s para que nunca indique 00:00.0
        // antes de completar el tiempo.
        const tenths=Math.ceil(Math.max(0,ms)/100);
        const minutes=String(Math.floor(tenths/600)).padStart(2,'0');
        const seconds=String(Math.floor((tenths%600)/10)).padStart(2,'0');
        return minutes+':'+seconds+'.'+(tenths%10);
    }
    function tick() {
        if(root.hidden)return;
        const r=s.run;
        if(s.calibration.active) {
            const a=s.calibration.active,t=now();
            if(t>=a.end)finishCalibration();
            else renderCalibrationCountdown();
        }
        const gesture=s.syncCalibration.gesture;
        // El cierre del gesto también debe usar el reloj del maestro en el participante.
        // Comparar now() local con gesture.end provocaba capturas vacías o retrasadas.
        const gestureMasterNow=gesture?(s.role==='host'?now():toMaster(now(),gesture.model||s.syncModel)):null;
        if(gesture&&finite(gestureMasterNow)&&gestureMasterNow>=gesture.end&&gesture.phase!=='finished') {
            gesture.phase='finished';
            if(s.role==='guest'&&!gesture.sent){
                gesture.sent=true;const host=[...s.peers.values()][0];
                const chunkSize=300,total=Math.max(1,Math.ceil(gesture.samples.length/chunkSize));
                for(let index=0;index<total;index++)send(host,{type:'SYNC_GESTURE_CHUNK',id:gesture.id,axis:gesture.axis,index,total,samples:gesture.samples.slice(index*chunkSize,(index+1)*chunkSize),calibration:s.calibration});
                tell('Ventana del gesto enviada al maestro. Procesando correlaciones…');
            }
        }
        // Only the visible calibration panel needs its 250 ms DOM refresh.
        // A hidden panel must never steal time from a native Android fling.
        if(!$('jointPanelSync').hidden)renderSyncCalibration();
        if(s.transaction?.phase==='ready'){
            $('jointMeasureState').textContent='Confirmando dispositivos…';
            if(!r){
                $('jointDurationLabel').textContent='Preparando…';
                $('jointRunTime').textContent='--:--';
            }
        }
        if(r&&activeStates.has(r.state)){
            const t=toMaster(now(),r.initialClock);
            if(t<r.start){
                refreshJointPreviewBaseline(r);
                const remaining=r.start-t;
                $('jointDurationLabel').textContent='Inicio en';
                $('jointRunTime').textContent=formatMeasureCountdown(remaining);
                $('jointMeasureState').textContent='Inicio en '+Math.max(0,Math.ceil(remaining/1000))+' s';
            }else{
                if(r.state==='armed')refreshJointPreviewBaseline(r);
                r.state='recording';
                const elapsed=Math.max(0,Math.min(t,r.end)-r.start);
                $('jointDurationLabel').textContent='Tiempo restante';
                $('jointRunTime').textContent=formatMeasureCountdown(r.end-t);
                $('jointMeasureState').textContent=t>r.end?'Guardando margen final…':Math.floor(elapsed/60000).toString().padStart(2,'0')+':'+Math.floor(elapsed/1000%60).toString().padStart(2,'0');
                $('jointProgress').value=Math.min(1,elapsed/Math.max(1,r.end-r.start));
            }
            if(t>r.end+1000)finishRun().catch(e=>tell(e.message,true));
        }
        $('jointSampleCount').textContent=r?.samples.length||0;
        // Tasa observada de DeviceMotion, no la solicitada al sensor.
        // Actualización aprox. una vez por segundo; borrar valores caducados.
        const freshSamples=s.sensorEnabled&&s.sensor&&now()-s.lastSample<1200;
        if(s.uiTick%4===0||!freshSamples){
            const hz=freshSamples?sampleRate():0;
            $('jointRate').textContent=Number.isFinite(hz)&&hz>0?hz.toFixed(1):'—';
        }
        // Hidden canvases must not redraw or resize while another tab is active.
        if(!$('jointPanelMeasure').hidden){
            drawPreview();
            if(s.uiTick%4===0)drawLiveSpectrum();
        }
        if(++s.uiTick%4===0){
            renderDevices();broadcast({type:'STATUS',status:localStatus()});if(running())persist();
            if(s.role==='host'&&s.setupMeasure&&!running()&&!s.transaction)
                for(const peer of setupReadinessPeers())sendSetupMeasure(peer);
            // The channel is reliable, but an update can be missed during
            // reconnects. Retry until ACK, and let guests poll when viewing.
            if(s.role==='host'&&s.setupPlan&&s.uiTick%16===0){
                const revision=s.setupStateRevision||0;
                const state=hostSetupSnapshot();
                for(const p of s.peers.values())
                    if(p.channel?.readyState==='open'&&p.setupStateAck!==revision)
                        send(p,{type:'SETUPS_STATE',state});
            }
            if(s.role==='guest'&&!$('jointPanelSetups').hidden&&s.uiTick%24===0)
                requestSetupState();
        }
    }
    function resetSession() {
        if((running()||s.transaction)&&!confirm('¿Cancelar la medida y salir? Los bloques guardados seguirán disponibles en este navegador.'))return;
        if(running()||s.transaction)stopRun('Salida de la sesión');
        if(s.run){if(running())s.run.state='cancelled';persist();}
        stopScan();if($('jointPairDialog').open)$('jointPairDialog').close();
        for(const p of s.peers.values())disposePeer(p);s.peers.clear();s.currentInvite=null;
        stopJointSensor();stopDuringSync();
        document.body.classList.remove('recording-lock','joint-measure-fixed','joint-measuring','joint-workspace-active');
        document.documentElement.classList.remove('joint-workspace-active');
        delete root.dataset.jointRole;
        releaseWake();
        for(const chart of s.compareCharts||[])chart.destroy();s.compareCharts=[];
        s.oma=null;s.role=null;s.session=null;s.setupPlan=null;s.remoteSetups=null;s.remoteSetupsViewKey=null;s.setupStateRevision=0;s.setupRepeatArmedIndex=null;s.autoSetupArchive=null;s.setupMasterChoice=null;s.setupMarkupCache=null;s.setupMode='auto';s.manualGuestPoints={};s.run=null;s.results.clear();s.compareExport=null;s.pending=null;s.transaction=null;s.syncLog=[];s.recent=[];s.rateTimes=[];s.preview=[];s.planView=null;s.planPan=null;s.planPinch=null;s.planFilter='support';s.planPointers.clear();
        s.calibration={map:{},active:null,complete:false,guidePhase:'idle'};s.syncCalibration={phase:'idle',accepted:false,gesture:null,results:{},models:{},correctionMs:0};$('jointCalibration').hidden=true;$('jointCalibrationOverride').hidden=true;
        s.setupMeasure=null;s.setupReadiness=null;
        s.syncModel={offset:0,drift:0,reference:0,rtt:null,count:0,updated:0};s.id=uid();
        root.hidden=true;$('jointLanding').hidden=false;$('jointWorkspace').hidden=true;
        $('jointExit').hidden=false;
        if(s.returnTo)s.returnTo.style.display='block';else $('mainMenu').style.display='block';
        history.replaceState(null,'',location.pathname+location.search);
    }

    // Existing session/business handlers stay in the coordinator; only DOM binding moves.
    function openStandaloneTest() {
        if(typeof Chart==='undefined')throw Error('No se ha cargado la librería de gráficas. Recarga la página con conexión.');
        mainMenu.style.display='none';testForm.style.display='block';
        if(accelerationChart===null){createAccelerationChart();createSpectrumChart();createPsdChart();createRmsChart();[accelerationChart,spectrumChart,psdChart,rmsChart].forEach(enableLegendToggling);}
    }
    function createJointSession() {
        open();s.id=uid();s.role='host';s.name='Maestro';s.session=uid();
        s.oma=null;s.setupPlan=null;s.remoteSetups=null;s.remoteSetupsViewKey=null;s.setupStateRevision=0;s.setupRepeatArmedIndex=null;s.autoSetupArchive=null;s.setupMasterChoice=null;s.setupMarkupCache=null;s.setupMode='auto';s.manualGuestPoints={};
        try{const stored=localStorage.getItem('upm-joint-plan-vwoma-preview-v1');if(stored)s.plan=checkPlan(JSON.parse(stored));}catch(e){tell('No se pudo recuperar el plano anterior.',true);}
        if(!s.plan.points.length)s.plan.points=[
            {id:'P1',name:'P1',x:s.plan.length/2,y:s.plan.width/2,axis:'z',angle:0,kind:'sensor',device:s.id},
            {id:'P2',name:'P2',x:s.plan.length/4,y:s.plan.width/2,axis:'z',angle:0,kind:'sensor',device:null}
        ];
        else{
            s.plan.points.forEach(p=>p.device=null);
            // Los apoyos e interpolaciones nunca se asocian a un móvil.
            const firstSensor=s.plan.points.find(p=>(p.kind||'sensor')==='sensor');
            if(firstSensor)firstSensor.device=s.id;
        }
        s.planFilter='support';
        s.selected=s.plan.points.find(p=>p.kind==='support')?.id||null;
        workspace();tell('Define el plano con sensores, apoyos y puntos de interpolación.');
    }
    // The setup is automatically verified, archived and exported once the
    // host's local record and all assigned participants' records are present.
    // Keep retry behind the existing control only if verification/storage fails.
    const autoArchive=globalThis.VWOMASetupAutoArchive.createController({
        s,buildSessionExport,saveCampaignSetup,storedCampaignSetups,confirmMeasured,
        download,tell,
        onStateChange:()=>{
            if(!$('jointPanelSetups').hidden)renderMeasureGuide();
        },
        advance:()=>{
            // All required records have been durably archived. Ready the next
            // setup without starting or activating anything automatically.
            s.run=null;s.results.clear();s.setupRepeatArmedIndex=null;
            s.setupPlan.activeIndex=null;
            for(const point of s.plan.points)
                if((point.kind||'sensor')==='sensor')point.device=null;
            $('jointProgress').value=0;
            $('jointMeasureState').textContent='Preparando dispositivos';
            $('jointRunTime').textContent='00:00.0';
            $('jointDurationLabel').textContent='Duración';
            savePlan();renderPlan();renderDevices();renderSetups();renderMeasureGuide();
            tab('Setups');publishSetupState();
        }
    });
    tryAutoArchive=force=>autoArchive.archive(force);
    async function confirmAndArchiveSetup(){return tryAutoArchive(true);}
    async function importSyncSetup(file){
        if(!file)return;
        if(file.size>150000000)throw Error('El JSON supera 150 MB.');
        let data;try{data=JSON.parse(await file.text());}catch(_){throw Error('El archivo no contiene JSON válido.');}
        if(data?.schema==='vwoma-oma-campaign-v1')throw Error('Selecciona el JSON de un único setup, no el archivo de campaña completa.');
        if(!data?.networkClockLog||typeof data.networkClockLog!=='object'||!data.windowMasterMs)throw Error('El archivo no contiene los intercambios de sincronización de un setup.');
        const runId=data.runId||data.records?.[0]?.id,calibration=data.synchronizationCalibration||data.records?.find(r=>r.synchronizationCalibration)?.synchronizationCalibration;
        const start=Number(data.windowMasterMs.start),end=Number(data.windowMasterMs.end);
        if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start)throw Error('La ventana temporal del setup no es válida.');
        const groups=Object.entries(data.networkClockLog).map(([id,rows],index)=>{
            if(!Array.isArray(rows))return null;
            const record=data.records?.find(r=>r.device?.id===id);
            const model=data.syncModels?.[id]||record?.initialClock||record?.exportClock||null;
            const prior=rows.filter(row=>row?.phase==='precal'&&(!calibration?.id||row.runId===calibration.id));
            const during=rows.filter(row=>row?.phase==='during'&&(!runId||row.runId===runId));
            return {key:'import'+index,name:record?.device?.name||id,preRows:prior,duringRows:during,model};
        }).filter(Boolean);
        if(!groups.some(group=>group.preRows.length||group.duringRows.length))throw Error('No hay intercambios de sincronización recuperables en este archivo.');
        s.syncView.focus={};
        s.importedSyncView={run:{start,end,plan:data.plan||{}},groups};
        renderSyncResults(s.importedSyncView.run,groups);
        $('jointSyncImportStatus').textContent='Resultados cargados: '+file.name;
    }
    $('jointSyncImport').addEventListener('change',guard(async event=>{
        try{await importSyncSetup(event.target.files?.[0]);}finally{event.target.value='';}
    }));
    globalThis.VWOMAUIEvents.bindEvents({
        s, $, guard, open, openStandaloneTest, resetSession,
        tab, renderResults, renderOMA, bindOmaEvents, renderSyncCalibration, renderSetups, generateSetups, createManualSetup, setSetupMode, editSelectedSetup, selectSetup, applySetup, repeatSetup, confirmMeasured:confirmAndArchiveSetup, retrySetupArchive:force=>tryAutoArchive(true), renderMeasureGuide,
        createJointSession, openPair, pairingAction,
        invite, retryPair, stopScan, scanCode,
        createGuestAnswer, requireHostEdit, checkPlan, savePlan, tell, addPoint,
        resetPlanView, download, deletePlanPoint, updatePlanPoint, setPlanFilter, pointAtPlanEdge, svgPosition, planViewport,
        geometry, zoomPlanAt, snapPlanPosition, renderPlan, localStatus, renderDevices,
        broadcast, publishSetupState, enableSensor, beginCalibrationGuide, startCalibration, chooseManualCalibration, setManualCalibration, startSyncCalibration,
        startSyncGesture, skipSyncCalibration, confirmSetupReady, stopRun, exportSession, exportCsv,
        exportProcessedJson, exportProcessedCsv, sendRecord, recover, renderComparison, validComparisonExport,
        requestWake, incident, running
    });
    setInterval(tick,250);
    if(location.hash.startsWith('#joint=')) {
        guard(()=>{open();openPair();$('jointPairStatus').textContent='Para conectarte, escanea el código QR del otro móvil.';history.replaceState(null,'',location.pathname+location.search);})();
    }
})();
