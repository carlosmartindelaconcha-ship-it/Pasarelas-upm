/* VWOMA | Accelerometer axis calibration and physical synchronization.
 * State changes and original UI gestures remain unchanged. Numerical
 * methods are supplied by calibration-math.js; network/clock callbacks are
 * injected rather than imported from the global application scope.
 */
(function registerCalibrationController(root) {
    'use strict';
    function createController({s, $, escape, now, toMaster, finite, sampleRate, tell, renderDevices, tab, requireHostEdit, localStatus, startSync, pause, clockFit, send, broadcast, uid, structuredClone, setTimeout, median, math, revealActionTarget=()=>{}, onSyncAccepted=()=>{}}) {
        const {linearDetrend, lowPassCalibration, calibrationLobes,
               filteredGestureSeries, interpolateGesture, correlationAt,
               estimateGestureAxis}=math;
        const correctedVector=(values,calibration=s.calibration)=>
            math.correctedVector(values,calibration);
        const CAL_CYCLE_MS=2000, CAL_GESTURE_MS=2500, CAL_INTRO_MS=5000, CAL_OBSERVE_MS=1100;
        const SYNC_GESTURE_MS=30000, SYNC_READY_MS=3000, SYNC_DEMO_MS=7500;
        const syncAsset=(axis,kind)=>'assets/joint/telefono-sincronizacion-eje-'+axis.toUpperCase()+'-tabla-madera-'+kind+'.svg?v=20261210-sync-loop-i18n-v2';
        let syncDemoSequence=0;
        // Las señales de diagnóstico permanecen fuera del estado exportado del ensayo.
        let syncWaveforms={},syncWaveCharts=[];
        function clearSyncWaveforms(){
            for(const chart of syncWaveCharts)chart.destroy();
            syncWaveCharts=[];syncWaveforms={};
            $('jointSyncWaveforms')?.replaceChildren();
        }
        function renderSyncWaveforms(){
            const root=$('jointSyncWaveforms');
            if(!root||s.role!=='host'||typeof Chart==='undefined')return;
            for(const chart of syncWaveCharts)chart.destroy();
            syncWaveCharts=[];root.replaceChildren();
            for(const axis of ['x','y','z']){
                const group=syncWaveforms[axis];if(!group)continue;
                for(const entry of group){
                    const box=document.createElement('section');
                    const heading=document.createElement('h4');
                    heading.textContent='Eje '+axis.toUpperCase()+(group.length>1?' · '+entry.name:'');
                    const note=document.createElement('p');note.className='joint-help';
                    const current=s.syncCalibration?.results?.[entry.peerId];
                    const final=!!current?.accepted&&Number.isFinite(current.correctionMs)&&s.syncCalibration?.phase==='accepted';
                    const correction=final?current.correctionMs:entry.lag;
                    note.textContent=entry.error?'Corrección no disponible: '+entry.error:
                        (final?'Corrección final aplicada: ':'Corrección provisional del eje: ')+correction.toFixed(1)+' ms; signo '+(entry.polarity<0?'invertido':'conservado')+'. Señales filtradas y sin tendencia.';
                    const wrap=document.createElement('div');wrap.className='joint-sync-waveform-plot';
                    const canvas=document.createElement('canvas');canvas.setAttribute('aria-label','Comparación de sincronización del eje '+axis.toUpperCase());
                    wrap.append(canvas);box.className='joint-sync-waveform';box.append(heading,note,wrap);root.append(box);
                    const series=(rows,shift=0,sign=1)=>rows.map(row=>({x:(row[0]-entry.start-shift)/1000,y:row[1]*sign}));
                    const datasets=[
                        {label:'Maestro',data:series(entry.master),borderColor:'#c83038',order:3},
                        {label:'Participante',data:series(entry.participant),borderColor:'#176bb0',order:2},
                    ];
                    if(!entry.error)datasets.push({label:'Participante corregido',data:series(entry.participant,correction,entry.polarity),borderColor:'#278060',borderDash:[6,3],order:1});
                    datasets.forEach(d=>Object.assign(d,{pointRadius:0,borderWidth:2,parsing:false,showLine:true}));
                    const points=datasets.flatMap(dataset=>dataset.data).filter(point=>finite(point.x)&&finite(point.y));
                    const xMin=Math.min(...points.map(point=>point.x)),xMax=Math.max(...points.map(point=>point.x));
                    const amplitude=Math.max(.05,...points.map(point=>Math.abs(point.y)));
                    // El rango vertical se centra en cero y deja un 20 % de margen
                    // respecto de la mayor amplitud mostrada.
                    const yLimit=amplitude*1.2,limits={x:{min:xMin,max:xMax},y:{min:-yLimit,max:yLimit}};
                    const reset=document.createElement('button');reset.type='button';reset.className='joint-secondary';reset.textContent='Restablecer zoom';box.append(reset);
                    const chart=new Chart(canvas.getContext('2d'),{type:'line',data:{datasets},options:{
                        responsive:true,maintainAspectRatio:false,animation:false,parsing:false,
                        interaction:{mode:'nearest',intersect:false},
                        plugins:{legend:{position:'top',reverse:false,labels:{sort:(a,b)=>a.datasetIndex-b.datasetIndex}},tooltip:{itemSort:(a,b)=>a.datasetIndex-b.datasetIndex},zoom:{limits,pan:{enabled:true,mode:'xy'},zoom:{wheel:{enabled:true},pinch:{enabled:true},mode:'xy'}}},
                        scales:{x:{type:'linear',min:xMin,max:xMax,title:{display:true,text:'Tiempo (s)'}},y:{min:-yLimit,max:yLimit,title:{display:true,text:'Aceleración (m/s²)'}}}
                    }});
                    syncWaveCharts.push(chart);reset.onclick=()=>chart.resetZoom?.();
                }
            }
        }
        const syncTextCache=new WeakMap();
        // Observe translated markup without reinserting Spanish text on each refresh.
        const syncSummaryMarkupCache=new WeakMap();
        function stableSyncText(element,value) {
            // TextContent replaces the text node even when the displayed text
            // has not changed. The i18n observer can translate that node, so
            // cache the authored value rather than comparing translated text.
            if(syncTextCache.get(element)===value)return;
            syncTextCache.set(element,value);
            element.textContent=value;
        }

        const CAL_REST='assets/calibration/telefono-ejes-reposo.svg';
        const cycleSrc=axis=>'assets/calibration/telefono-eje-'+axis+'-un-ciclo.svg?v=20261113-speed3';
        const svgPromises=new Map();
        let playback=null,playNumber=0,calGuideNumber=0,lastPlaybackKey=null;
        function cachedSvg(axis) {
            if(!svgPromises.has(axis))svgPromises.set(axis,
                fetch(cycleSrc(axis)).then(res=>res.ok?res.text():null).catch(()=>null));
            return svgPromises.get(axis);
        }
        function playCalibrationSvg(axis,kind,key) {
            const image=$('jointCalibrationImage');
            if(playback?.url)URL.revokeObjectURL(playback.url);
            const item={key,kind,number:++playNumber,calibration:s.calibration,url:null};
            playback=item;
            lastPlaybackKey=key;
            image.onload=null;image.onerror=null;
            const finish=()=>{
                if(playback!==item)return;
                playback=null;
                image.onload=null;image.onerror=null;
                image.setAttribute('src',CAL_REST);
                image.alt='Teléfono quieto en el origen';
                if(item.url)URL.revokeObjectURL(item.url);
                if(kind==='demo'&&s.calibration===item.calibration&&s.calibration.guidePhase==='demo'){
                    s.calibration.guidePhase='ready';
                    renderCalibration();
                }
            };
            cachedSvg(axis).then(svg=>{
                if(playback!==item)return;
                // Fresh blob URL = fresh animation timeline on Chrome/Pixel.
                // Original SVG artwork and its 2-second transform stay untouched.
                const uri=svg?URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'})):
                    cycleSrc(axis)+'&play='+Date.now()+'-'+item.number;
                if(svg)item.url=uri;
                image.onload=()=>{
                    if(playback!==item)return;
                    setTimeout(finish,CAL_CYCLE_MS);
                };
                image.onerror=()=>{
                    if(playback!==item)return;
                    tell('No se pudo reproducir el vídeo del eje '+axis.toUpperCase()+'.',true);
                    finish();
                };
                image.setAttribute('src',uri);
                image.alt='Ida y vuelta por el eje '+axis.toUpperCase();
                // Do not leave the tutorial blocked by a missing Android image-load event.
                setTimeout(()=>{if(playback===item)finish();},CAL_CYCLE_MS+1800);
            }).catch(()=>{if(playback===item)finish();});
        }
        function updateCalibrationIllustration() {
            const c=s.calibration,active=c.active,t=now();
            let key=null,kind=null,axis=null;
            if(active&&t>=active.start&&t<active.end){
                axis=active.axis;kind='gesture';key='gesture:'+axis+':'+active.start;
            }else if(!active&&c.guidePhase==='demo'){
                axis='x';kind='demo';key='demo:'+calGuideNumber;
            }
            if(key&&key!==lastPlaybackKey&&playback?.key!==key)
                playCalibrationSvg(axis,kind,key);
            if(!key&&!playback){
                const image=$('jointCalibrationImage');
                if(image.getAttribute('src')!==CAL_REST)image.setAttribute('src',CAL_REST);
                image.alt='Teléfono quieto en el origen';
            }
        }
        function beginCalibrationGuide() {
            const c=s.calibration;
            if(!s.sensorEnabled)throw Error('Activa antes el acelerómetro.');
            if(c.complete||c.active||(c.guidePhase&&c.guidePhase!=='idle'))return;
            calGuideNumber++;
            for(const axis of ['x','y','z'])cachedSvg(axis);
            c.guidePhase='message';c.feedback=null;renderCalibration();
            revealActionTarget('jointCalibrationAnimation','start');
            setTimeout(()=>{
                if(s.calibration!==c||c.guidePhase!=='message'||c.complete||c.manualChoosing)return;
                c.guidePhase='observe';renderCalibration();
                setTimeout(()=>{
                    if(s.calibration!==c||c.guidePhase!=='observe'||c.complete||c.manualChoosing)return;
                    // Wait for the actual image load + complete playback, not just a timer.
                    c.guidePhase='demo';renderCalibration();
                },CAL_OBSERVE_MS);
            },CAL_INTRO_MS);
        }
        function beginSyncGuide(state) {
            if(s.syncCalibration!==state||state.phase!=='gesture-ready')return;
            // Ejes calibrados: al terminar los mensajes de reloj, ambos
            // dispositivos pueden iniciar los gestos sin repetir 13.6 s
            // de tutorial obligatorio ni anclar la pantalla a la imagen.
            state.guidePhase='ready';
            state.lastFeedback='';
            renderSyncCalibration();
        }
        function receiveSyncGuide(id) {
            if(s.role!=='guest'||typeof id!=='string'||!id)return;
            s.syncCalibration={id,phase:'gesture-ready',accepted:false,gesture:null,results:{},models:{},correctionMs:0};
            beginSyncGuide(s.syncCalibration);
        }


    function renderSyncCalibration() {
        const state=s.syncCalibration,button=$('jointSyncStart');
        if(!button)return;
        const peers=[...s.peers.values()].filter(p=>p.channel?.readyState==='open');
        const badge=$('jointSyncState'),section=$('jointPhysicalSync');
        // A single phone needs axis calibration, not inter-device synchronization.
        // Count only open data channels, not invitations or disconnected devices.
        const hasOtherPhone=peers.length>0;
        section.hidden=!hasOtherPhone;
        badge.hidden=!hasOtherPhone;
        if(!hasOtherPhone)return;
        const burst=$('jointSyncBurst'),exampleBox=$('jointSyncExample');
        const gestureActions=$('jointSyncGestureActions'),image=$('jointSyncImage'),countdown=$('jointSyncCountdown');
        const axesReady=s.calibration.complete&&peers.every(p=>p.status?.calibrated);
        const phase=state.phase,guide=state.guidePhase||'idle';
        button.hidden=s.role!=='host'||!['idle','failed'].includes(phase);
        button.disabled=s.role!=='host'||!axesReady;
        const skipButton=$('jointSyncSkip'),skipHelp=$('jointSyncSkipHelp');
        // Omitting PHYSICAL sync never bypasses sensor axis calibration.
        const canSkip=s.role==='host'&&!['accepted','skipping','applying'].includes(phase);
        if(skipButton){skipButton.hidden=!canSkip;skipButton.disabled=!axesReady||!localStatus().sensor;}
        if(skipHelp)skipHelp.hidden=!canSkip;
        const names={idle:'Pendiente',network:'Preparando relojes','gesture-ready':guide==='ready'?'Elige un eje':'Ejemplo',gesture:'Gesto en curso',processing:'Procesando',skipping:'Confirmando omisión',applying:'Ajustando signos',accepted:state.physicalSkipped?'Omitida':'Validada',failed:'Repetir prueba'};
        stableSyncText(badge,names[phase]||'Pendiente');badge.classList.toggle('done',phase==='accepted');
        burst.hidden=phase!=='network';
        if(phase==='network'){
            const counts=peers.map(p=>p.samples.filter(row=>row.runId===state.id&&row.phase==='precal').length);
            const count=counts.length?Math.min(...counts):0;
            $('jointSyncBurstProgress').value=Math.min(200,count);
            stableSyncText($('jointSyncBurstCount'),Math.min(200,count)+' / 200 comprobaciones completadas');
        }
        const gesture=state.gesture;
        const masterNow=gesture?(s.role==='host'?now():toMaster(now(),gesture.model||s.syncModel)):null;
        const active=phase==='gesture'&&!!gesture;
        const capturing=active&&gesture.phase!=='finished'&&finite(masterNow)&&masterNow>=gesture.start&&masterNow<gesture.end;
        const demo=phase==='gesture-ready'&&guide==='demo';
        const ready=phase==='gesture-ready'&&guide==='ready';
        const axis=gesture?.axis||['x','y','z'].find(key=>!state.results?.[s.id]?.axes?.[key])||'x';
        const src=demo?syncAsset('x','7_5s')+'&demo='+state.guideNumber:
            capturing?syncAsset(axis,'medida-6s')+'&gesture='+Math.round(gesture.start):
            syncAsset(axis,'reposo');
        if(image.getAttribute('src')!==src){
            image.onload=demo?()=>{
                if(s.syncCalibration!==state||state.guidePhase!=='demo'||state.demoLoaded)return;
                state.demoLoaded=true;
                setTimeout(()=>{
                    if(s.syncCalibration!==state||state.phase!=='gesture-ready'||state.guidePhase!=='demo')return;
                    state.guidePhase='ready';renderSyncCalibration();
                },SYNC_DEMO_MS);
            }:null;
            image.onerror=demo?()=>{
                if(s.syncCalibration!==state||state.guidePhase!=='demo')return;
                state.guidePhase='ready';
                tell('No se pudo mostrar el ejemplo de sincronización. Puedes continuar.',true);
                renderSyncCalibration();
            }:null;
            image.setAttribute('src',src);
        }
        image.alt=demo?'Ejemplo de dos móviles recorriendo el eje X':
            capturing?'Dos móviles realizando el movimiento sobre el eje '+axis.toUpperCase():
            'Dos móviles quietos sobre una tabla';
        if(!gesture||!finite(gesture.start)||!finite(gesture.end)||!finite(masterNow)||masterNow>=gesture.end){
            countdown.hidden=true;countdown.classList.remove('go');
        }else{
            const d=masterNow-gesture.start;
            countdown.hidden=false;
            if(d<0){countdown.classList.remove('go');stableSyncText(countdown,'QUIETO · '+Math.max(1,Math.ceil(-d/1000)));}
            else{countdown.classList.add('go');stableSyncText(countdown,d<650?'¡AHORA!':'MIDE · '+Math.max(0,(gesture.end-masterNow)/1000).toFixed(1)+' s');}
        }
        exampleBox.hidden=phase!=='gesture-ready'||!['message','observe'].includes(guide);
        stableSyncText(exampleBox,guide==='observe'?'OBSERVA':'EJEMPLO: mueve los dos móviles unidos sobre una tabla rígida en CADA EJE, sin girarlos.');
        exampleBox.classList.toggle('observe',guide==='observe');
        const instruction=$('jointSyncInstruction');
        const instructionText=demo?'EJEMPLO · X: observa cómo se desplaza el conjunto.':
            guide==='observe'&&phase==='gesture-ready'?'OBSERVA: comenzará la demostración del eje X.':
            guide==='message'&&phase==='gesture-ready'?'Lee el ejemplo. Después verás el movimiento.':
            ready?(state.lastFeedback|| (s.role==='host'?'Pulsa «Gesto X», «Gesto Y» o «Gesto Z».':'Preparado. El maestro seleccionará un eje.')):
            active?(gesture.phase==='finished'?'Gesto capturado. Esperando el resultado…':
                masterNow<gesture.start?'Móviles quietos hasta «¡AHORA!».':
                'Mueve el conjunto en '+axis.toUpperCase()+' durante 30 segundos.'):
            phase==='processing'?'Analizando el movimiento de los móviles.':
            phase==='applying'?'Actualizando los signos de los participantes y esperando confirmación.':
            phase==='accepted'?(state.physicalSkipped?'Sincronización física omitida. No se aplica desfase físico (0 ms).':'Sincronización física completada.'):
            phase==='skipping'?'Esperando confirmación de los participantes para omitir la sincronización física.':
            phase==='network'?'Midiendo y ajustando los relojes.':
            'Calibra primero los relojes.';
        stableSyncText(instruction,instructionText);
        gestureActions.hidden=!ready;
        for(const key of ['x','y','z']){
            const control=$('jointSyncGesture'+key.toUpperCase()),done=!!state.results?.[s.id]?.axes?.[key];
            control.hidden=s.role!=='host';control.disabled=s.role!=='host'||!ready||done;
            control.classList.toggle('done',done);
        }
        const localRows=[],own=state.results?.[s.id];
        // El maestro es la referencia temporal: su desfase y correlación consigo
        // mismo son siempre triviales, así que no se muestran como resultado.
        if(!peers.length)localRows.push('<p class="joint-help">Sincronización no necesaria: se mide únicamente con el maestro.</p>');
        for(const p of peers){
            const result=state.results?.[p.id],model=state.models?.[p.id]||p.startModel;
            const clock=finite(model?.offset)?'Offset inicial: '+model.offset.toFixed(2)+' ms · RTT mín.: '+(finite(model.rtt)?model.rtt.toFixed(2):'—')+' ms':'Modelo de reloj pendiente';
            localRows.push('<article class="joint-sync-card"><strong>'+escape(p.name)+'</strong><p>'+(result?.axes?axisResultMarkup(result.axes):phase==='network'?'Midiendo RTT y offset…':phase==='gesture'?'Esperando gesto común…':'Pendiente')+'</p><small>'+clock+'<br>'+(result?.accepted?(phase==='applying'?'Corrección preparada: ':'Corrección aplicada: ')+result.correctionMs.toFixed(2)+' ms':result?.error?escape(result.error):'Se correlacionarán X–X, Y–Y y Z–Z.')+
                (result?.calibrationSigns?'<br>Signos X/Y/Z: '+['x','y','z'].map(axis=>(result.calibrationSigns[axis]>0?'+1':'−1')).join(' / '):'')+'</small></article>');
        }
        const summary=$('jointSyncSummary'),markup=localRows.length?localRows.join(''):'<p class="joint-help">Activa y calibra todos los acelerómetros antes de validar la sincronización.</p>';
        if(syncSummaryMarkupCache.get(summary)!==markup){
            syncSummaryMarkupCache.set(summary,markup);
            summary.innerHTML=markup;
        }
        const hasAxes=Object.keys(state.results?.[s.id]?.axes||{}).length>0;
        summary.hidden=!hasAxes||!['gesture-ready','applying','accepted'].includes(phase);
        if(phase==='accepted')stableSyncText($('jointSyncHelp'),state.physicalSkipped?
            'Sincronización física omitida. Desfase físico aplicado: 0 ms. Se conserva el ajuste de relojes de red disponible; no se ha verificado la coincidencia física de las señales.':
            'Sincronización validada. Puedes pasar a Medir.');
        else if(phase==='skipping')stableSyncText($('jointSyncHelp'),'Confirmando la omisión de la sincronización física con todos los participantes.');
        else if(phase==='applying')stableSyncText($('jointSyncHelp'),'Confirmando que todos los móviles han aplicado los signos del maestro.');
        else if(phase==='gesture-ready')stableSyncText($('jointSyncHelp'),ready?
            (s.role==='host'?'Elige un eje. Tras 3 s quieto, mueve el conjunto durante 30 s. Si falla, repite ese eje.':'Espera a que el maestro inicie cada gesto.'):
            guide==='demo'?'Observa el ejemplo; después comenzarán los gestos.':
            'Lee las instrucciones y observa el movimiento antes de empezar.');
        else if(phase==='failed')stableSyncText($('jointSyncHelp'),'La prueba no se ha validado. Pulsa «Preparar sincronización» para repetir.');
        else if(!axesReady)stableSyncText($('jointSyncHelp'),'Calibra los tres ejes en todos los móviles antes de empezar.');
    }
    function axisResultMarkup(axes) {return ['x','y','z'].map(axis=>{const a=axes[axis];return a?.error?`${axis.toUpperCase()}: ${escape(a.error)}`:a&&finite(a.lag)?`${axis.toUpperCase()}: ${a.lag.toFixed(2)} ms · r ${a.correlation.toFixed(3)}${a.polarity===-1?' · signo invertido (−1)':''}`:`${axis.toUpperCase()}: —`;}).join('<br>');}
    function showCalibration() {
        $('jointCalibration').hidden=false;$('jointCalibrationOverride').hidden=false;renderCalibration();
    }
    function calibrationAxisName(axis) {return axis==='x'?'X · longitudinal':axis==='y'?'Y · transversal':'Z · vertical';}
    function renderCalibration() {
        const c=s.calibration,active=c.active,done=c.complete;
        const guide=c.guidePhase||'idle',ready=guide==='ready'||done;
        $('jointCalibration').classList.toggle('complete',done);
        const begin=$('jointBeginCalibration');
        $('jointCalibrationControls').hidden=done||!!c.manualChoosing;
        begin.hidden=done||guide!=='idle'||!!c.manualChoosing;
        begin.disabled=!!active||!s.sensorEnabled;
        const hint=$('jointCalibrationExample');
        hint.hidden=done||(guide!=='message'&&guide!=='observe');
        hint.textContent=guide==='observe'?'OBSERVA':'EJEMPLO: haz un SOLO movimiento de ida y vuelta con el móvil en CADA EJE.';
        hint.classList.toggle('observe',guide==='observe');
        updateCalibrationIllustration();
        $('jointCalibrationAnimation').classList.toggle('complete',done);
        const axis=active?.axis||['x','y','z'].find(key=>!c.map[key])||'x';
        $('jointCalibrationInstruction').textContent=done?'Teléfono quieto en el origen.':
            active?'Eje '+axis.toUpperCase()+' · una sola ida y vuelta.':
            guide==='demo'?'EJEMPLO · X: una sola ida y vuelta.':
            guide==='observe'?'OBSERVA: comenzará la demostración del eje X.':
            ready?'Teléfono quieto. Elige X, Y o Z para realizar el gesto.':
            'Pulsa «Calibrar ejes» para ver cómo se realiza el movimiento.';
        for(const key of ['x','y','z']) {
            const calibration=c.map[key],button=$('jointCalibrate'+key.toUpperCase()),factor=$('jointFactor'+key.toUpperCase()),card=factor.closest('.joint-factor');
            button.disabled=!ready||!!active||!s.sensorEnabled||!s.sensor||!!calibration;
            button.classList.toggle('done',!!calibration);
            factor.textContent=calibration?'× '+(calibration.sign>0?'+1':'−1'):'Pendiente';
            card.classList.toggle('ready',!!calibration);
        }
        const override=$('jointCalibrationOverride'),manual=$('jointManualCalibration'),skip=$('jointSkipCalibration');
        override.hidden=done||!c.manualChoosing;
        manual.hidden=done||!c.manualChoosing;
        skip.hidden=done||!!c.manualChoosing;
        skip.disabled=!!active||!s.sensorEnabled;
        $('jointCalibrationHelp').textContent=active?'Quieto durante la cuenta atrás. Al aparecer «¡AHORA!», haz una sola ida y vuelta.':
            guide==='message'?'Lee el ejemplo. Después aparecerá «OBSERVA» antes del movimiento.':
            guide==='observe'?'Observa cómo el teléfono se desplaza por el eje X y regresa al origen.':
            guide==='demo'?'Eje X: una ida y vuelta de 2 segundos, regreso al origen.':
            c.manualChoosing?'Elige el signo que se aplicará por igual a X, Y y Z.':
            c.feedback||(done?'✓ Factores de signo guardados para este móvil. Puedes preparar la medida.':
            ready?'Pulsa «Gesto X», «Gesto Y» o «Gesto Z». Cada prueba registra 2,5 s y corrige solo el signo del eje seleccionado.':
            'Te mostraremos una ida y vuelta en X. Después realiza un gesto por cada eje.');
        renderCalibrationCountdown();
    }
    function renderCalibrationCountdown() {
        const box=$('jointCalibrationCountdown'),active=s.calibration.active;
        if(!active){box.hidden=true;box.classList.remove('go');updateCalibrationIllustration();return;}
        const t=now();
        updateCalibrationIllustration();
        if(t<active.start) {
            box.hidden=false;box.classList.remove('go');
            box.textContent='QUIETO · '+Math.max(1,Math.ceil((active.start-t)/1000));
        } else if(t<active.start+650) {
            box.hidden=false;box.classList.add('go');box.textContent='¡AHORA!';
        } else if(t<active.end) {
            box.hidden=false;box.classList.add('go');box.textContent='MIDE · '+Math.max(0,(active.end-t)/1000).toFixed(1)+' s';
        } else {
            box.hidden=true;box.classList.remove('go');
        }
    }
    function startCalibration(axis) {
        if(!['x','y','z'].includes(axis))throw Error('Eje de calibración no válido.');
        if(!s.sensorEnabled||!s.sensor)throw Error('Activa primero el acelerómetro y espera datos.');
        if(s.calibration.guidePhase!=='ready')throw Error('Pulsa primero «Calibrar ejes» y observa el ejemplo.');
        if(s.calibration.active||s.calibration.map[axis])return;
        // Three seconds of baseline including gravity; one 2s SVG cycle and .5s margin.
        const start=now()+3000;
        s.calibration.feedback=null;
        s.calibration.active={axis,start,end:start+CAL_GESTURE_MS,baseline:[],samples:[]};
        renderCalibration();
        revealActionTarget('jointCalibrationAnimation','start');
        tell('Eje '+axis.toUpperCase()+': quieto 3, 2, 1. Después haz una sola ida y vuelta.');
    }
    function chooseManualCalibration() {
        if(!s.sensorEnabled||!s.sensor)throw Error('Activa primero el acelerómetro y espera datos.');
        if(s.calibration.active||s.calibration.complete)return;
        s.calibration.manualChoosing=true;
        s.calibration.guidePhase='idle'; // Cancela una demostración pendiente.
        renderCalibration();
        revealActionTarget('jointManualCalibration','start');
        tell('Elige si quieres conservar los tres ejes o invertir los tres ejes.');
    }
    function setManualCalibration(sign) {
        if(sign!==1&&sign!==-1)throw Error('Factor manual no válido.');
        if(s.calibration.active||!s.calibration.manualChoosing)return;
        for(const [axis,raw] of Object.entries({x:0,y:1,z:2}))s.calibration.map[axis]={raw,sign,manual:true,method:'manual'};
        s.calibration.manualChoosing=false;s.calibration.complete=true;s.calibration.guidePhase='ready';
        tell('Calibración omitida: se aplica × '+(sign>0?'+1':'−1')+' a X, Y y Z.');renderCalibration();renderDevices();
    }
    function finishCalibration() {
        const active=s.calibration.active;if(!active)return;
        s.calibration.active=null;
        const axis=active.axis,raw={x:0,y:1,z:2}[axis],rows=active.samples;
        const fail=message=>{
            s.calibration.feedback=message;tell(message,true);renderCalibration();
        };
        if(rows.length<20){
            fail('Eje '+axis.toUpperCase()+': solo llegaron '+rows.length+' muestras durante el gesto. Mantén Safari visible y revisa el permiso del acelerómetro.');return;
        }
        const quiet=active.baseline.map(row=>row[raw]).filter(finite);
        if(quiet.length<12){
            fail('Eje '+axis.toUpperCase()+': faltan muestras de reposo. Mantén el teléfono quieto durante los 3 s de cuenta atrás.');return;
        }
        // Eliminar gravedad/continua, tendencia y ruido sin intercambiar los canales.
        const base=median(quiet),noise=1.4826*median(quiet.map(value=>Math.abs(value-base)));
        const filtered=lowPassCalibration(linearDetrend(rows.map(row=>row[raw]-base)),10);
        const peak=Math.max(...filtered.map(value=>Math.abs(value)));
        const minimum=Math.max(.14,noise*5),threshold=Math.max(.08,noise*3.5,peak*.16);
        if(peak<minimum){
            fail('Eje '+axis.toUpperCase()+': movimiento insuficiente (pico '+peak.toFixed(2)+' m/s²; mínimo '+minimum.toFixed(2)+'). Desplázalo algo más rápido sin girarlo.');return;
        }
        const rate=Math.max(20,Math.min(150,sampleRate()||60));
        const lobes=calibrationLobes(filtered,threshold,rate)
            .filter(lobe=>lobe.peak>=minimum*.65&&lobe.end-lobe.start+1>=Math.max(2,Math.round(.045*rate)));
        // Se comprueba la secuencia temporal + - + / - + -, no solo los tres
        // lóbulos de mayor amplitud (que pueden pertenecer a otros ciclos).
        let sequence=null;
        for(let i=0;i+2<lobes.length;i++){
            const [first,second,third]=lobes.slice(i,i+3);
            if(first.sign===third.sign&&first.sign!==second.sign&&
                first.peak>=minimum&&second.peak>=minimum*.65&&third.peak>=minimum*.65){
                sequence=[first,second,third];break;
            }
        }
        if(!sequence){
            const observed=lobes.map(lobe=>lobe.sign>0?'+':'−').join(' ');
            fail('Eje '+axis.toUpperCase()+': '+rows.length+' muestras, pico '+peak.toFixed(2)+' m/s², pero faltó el patrón de ida y vuelta ('+(observed||'sin fases claras')+'). Repite sin rotar el teléfono.');return;
        }
        const sign=sequence[0].sign;
        s.calibration.map[axis]={raw,sign,peak,noise,threshold,samples:rows.length,baseline:base,cutoffHz:10,pattern:'ida-vuelta'};
        s.calibration.complete=['x','y','z'].every(key=>s.calibration.map[key]);
        const factor='× '+(sign>0?'+1':'−1');
        s.calibration.feedback='Eje '+axis.toUpperCase()+' reconocido ('+rows.length+' muestras, pico '+peak.toFixed(2)+' m/s²). Factor '+factor+'.'+(s.calibration.complete?' Calibración completa.':' Continúa con el siguiente eje.');
        tell(s.calibration.feedback);renderCalibration();renderDevices();
    }
    function armSyncGesture(payload,model=s.syncModel) {
        s.syncCalibration.phase='gesture';s.syncCalibration.gesture={id:payload.id,axis:payload.axis,start:payload.start,end:payload.end,model:structuredClone(model),samples:[],sent:false};
        // La orden WebRTC al participante no debe alterar su scroll.
        tab('Sync');renderSyncCalibration();
    }
    async function startSyncCalibration() {
        requireHostEdit();
        if(!localStatus().sensor||!s.calibration.complete)throw Error('Activa y calibra los ejes del maestro antes de iniciar.');
        const peers=[...s.peers.values()].filter(p=>p.channel?.readyState==='open');
        if(!peers.length)throw Error('Conecta al menos un participante.');
        for(const p of peers)if(!p.status?.sensor||!p.status?.calibrated||!p.status?.visible)throw Error(p.name+' debe tener el acelerómetro visible y los tres ejes calibrados.');
        // El estado se exporta con el ensayo: guarda IDs, nunca objetos RTCPeerConnection.
        clearSyncWaveforms();
        const id=uid();s.syncCalibration={phase:'network',accepted:false,gesture:null,results:{},models:{},correctionMs:0,id,peerIds:peers.map(p=>p.id)};tab('Sync');renderSyncCalibration();
        // Tell each participant immediately, before the clock-exchange burst,
        // to open the physical-sync section rather than staying in another tab.
        broadcast({type:'SYNC_UI_BEGIN',id});
        tell('Midiendo 1.000 intercambios de reloj por participante (objetivo 1.000 Hz)…');
        try {
            await Promise.all(peers.map(p=>startSync(p,1000,1,'precal',id)));
            await pause(500);
            if(s.syncCalibration.id!==id)return; // A skip may have superseded the clock/gesture workflow.
            for(const p of peers){
                const rows=p.samples.filter(row=>row.runId===id&&row.phase==='precal');
                if(rows.length<185)throw Error('Solo se completaron '+rows.length+' de 1.000 intercambios con '+p.name+'. Repite la calibración.');
                const model=clockFit(rows);
                if(!model)throw Error('No se pudo ajustar el reloj de '+p.name+'.');
                p.model=model;p.startModel=structuredClone(model);
                s.syncCalibration.models[p.id]=structuredClone(model);
                send(p,{type:'CLOCK_MODEL',model});
            }
        }catch(error){
            if(s.syncCalibration.id!==id)return; // A skip superseded this attempt.
            s.syncCalibration.phase='failed';
            renderSyncCalibration();
            throw error;
        }
        if(s.syncCalibration.id!==id)return;
        s.syncCalibration.phase='gesture-ready';s.syncCalibration.results[s.id]={axes:{},accepted:true,correctionMs:0};
        broadcast({type:'SYNC_GUIDE_BEGIN',id});
        tell('Relojes listos. Sigue las instrucciones y observa el ejemplo.');
        beginSyncGuide(s.syncCalibration);
    }
    // Skip the physical acceleration comparison without inventing a delay or
    // changing any sensor-axis signs. The existing network-clock model remains
    // available, but its offset is not a measured physical sensor correction.
    function skipSyncCalibration(){
        requireHostEdit();
        if(s.syncCalibration?.accepted||s.syncCalibration?.phase==='skipping')return;
        if(s.syncCalibration?.phase==='applying')throw Error('Espera a que termine la confirmación de los signos.');
        if(!localStatus().sensor||!s.calibration.complete)
            throw Error('Activa y calibra los ejes del maestro antes de continuar.');
        const peers=[...s.peers.values()].filter(p=>p.channel?.readyState==='open');
        if(!peers.length)throw Error('Conecta al menos un participante.');
        for(const p of peers)if(!p.status?.sensor||!p.status?.calibrated||!p.status?.visible)
            throw Error(p.name+' debe tener el acelerómetro visible y los tres ejes calibrados.');
        clearSyncWaveforms();
        const state={
            id:uid(),peerIds:peers.map(p=>p.id),phase:'skipping',accepted:false,
            physicalSkipped:true,correctionMs:0,gesture:null,results:{},models:{},
            pendingSkipAcks:peers.map(p=>p.id),
            lastFeedback:'Confirmando la omisión con los participantes.'
        };
        s.syncCalibration=state;
        tab('Sync');renderSyncCalibration();
        for(const p of peers)send(p,{type:'SYNC_SKIP_PHYSICAL',id:state.id});
        tell('Omitiendo sincronización física. El desfase físico aplicado será 0 ms.');
        setTimeout(()=>{
            if(s.syncCalibration!==state||state.phase!=='skipping'||!state.pendingSkipAcks.length)return;
            state.phase='failed';
            state.lastFeedback='No todos los participantes confirmaron la omisión. Vuelve a intentarlo.';
            tell(state.lastFeedback,true);renderSyncCalibration();
        },7000);
    }
    function confirmSyncSkipped(peerId,id){
        const state=s.syncCalibration;
        if(s.role!=='host'||state?.id!==id||state.phase!=='skipping'||
           !state.pendingSkipAcks?.includes(peerId))return false;
        state.pendingSkipAcks=state.pendingSkipAcks.filter(peer=>peer!==peerId);
        const peer=s.peers.get(peerId);
        if(peer)peer.syncCalibration={accepted:true,physicalSkipped:true,correctionMs:0};
        if(!state.pendingSkipAcks.length){
            state.phase='accepted';state.accepted=true;
            state.lastFeedback='Sincronización física omitida. Desfase físico: 0 ms.';
            tell('Sincronización física omitida en todos los móviles. Desfase físico aplicado: 0 ms.');
            renderSyncCalibration();renderDevices();onSyncAccepted();
        }else renderSyncCalibration();
        return true;
    }

    function startSyncGesture(axis) {
        requireHostEdit();const state=s.syncCalibration;
        if(state.phase!=='gesture-ready'||!['x','y','z'].includes(axis)||state.results?.[s.id]?.axes?.[axis])return;
        const start=now()+SYNC_READY_MS,end=start+SYNC_GESTURE_MS,payload={type:'SYNC_GESTURE_ARM',id:state.id,axis,start,end};
        state.demo=null;state.lastFeedback='';
        armSyncGesture(payload,{offset:0,drift:0,reference:0,count:0,rtt:0});broadcast(payload);
        revealActionTarget('jointSyncAnimation','start');
        tell('Gesto '+axis.toUpperCase()+' preparado: quietos durante la cuenta atrás.');
        // 3 s de cuenta atrás + 30 s de gesto + 4 s para que todos envíen su ventana.
        setTimeout(()=>finalizeSyncGesture(state.id,axis),SYNC_READY_MS+SYNC_GESTURE_MS+4000);
    }
    function finalizeSyncGesture(id,axis) {
        const state=s.syncCalibration,g=state.gesture;if(s.role!=='host'||state.id!==id||!g||g.id!==id||['accepted','failed','applying'].includes(state.phase))return;
        state.phase='processing';const masterSamples=g.samples,masterCalibration=s.calibration;
        syncWaveforms[axis]=[];
        const masterSeries=filteredGestureSeries(masterSamples,axis,masterCalibration);
        state.results[s.id]??={axes:{},accepted:true,correctionMs:0};
        let missing=[];
        const peers=(state.peerIds||[]).map(peerId=>s.peers.get(peerId)).filter(Boolean);
        for(const peerId of state.peerIds||[])if(!s.peers.has(peerId))missing.push('un participante desconectado');
        for(const p of peers){const result=state.results[p.id];if(!result?.windows?.[axis]){missing.push(p.name);continue;}
            result.axes??={};result.axes[axis]=estimateGestureAxis(masterSamples,result.windows[axis],axis,masterCalibration,result.calibration,g.start,g.end);
            const estimate=result.axes[axis];
            syncWaveforms[axis].push({peerId:p.id,name:p.name,start:g.start,
                master:masterSeries,participant:filteredGestureSeries(result.windows[axis],axis,result.calibration),
                lag:Number.isFinite(estimate.lag)?estimate.lag:0,polarity:estimate.polarity||1,error:estimate.error||null});
        }
        renderSyncWaveforms();
        if(missing.length){
            state.phase='gesture-ready';state.gesture=null;
            state.lastFeedback='No llegaron todos los datos de '+axis.toUpperCase()+'. Repite ese eje.';
            for(const p of peers)send(p,{type:'SYNC_AXIS_RETRY',id,axis});
            tell('No llegó la ventana de '+axis.toUpperCase()+' de '+missing.join(', ')+'. Repite solo ese gesto.',true);
            renderSyncCalibration();return;
        }
        const failedAxis=peers.filter(p=>state.results[p.id]?.axes?.[axis]?.error);
        if(failedAxis.length){
            const details=failedAxis.map(p=>{
                const result=state.results[p.id],error=result.axes[axis].error;
                return p.name+': '+error+' (maestro '+masterSamples.length+' muestras, participante '+(result.windows[axis]?.length||0)+')';
            }).join('; ');
            state.phase='gesture-ready';state.gesture=null;
            state.lastFeedback='No se validó el eje '+axis.toUpperCase()+'. Repite ese gesto.';
            for(const p of peers)send(p,{type:'SYNC_AXIS_RETRY',id,axis});
            tell('No se validó el gesto '+axis.toUpperCase()+': '+details+'. Repite solo este eje.',true);
            renderSyncCalibration();return;
        }
        state.results[s.id].axes[axis]={axis,lag:0,correlation:1};
        state.lastFeedback='✓ Eje '+axis.toUpperCase()+' sincronizado. Puedes continuar.';
        for(const p of peers)send(p,{type:'SYNC_AXIS_PROGRESS',id,axis,lag:state.results[p.id].axes[axis].lag,correlation:state.results[p.id].axes[axis].correlation});
        const allAxes=['x','y','z'].every(key=>peers.every(p=>state.results[p.id]?.axes?.[key]&&!state.results[p.id].axes[key].error));
        if(!allAxes){state.phase='gesture-ready';state.gesture=null;tell('Gesto '+axis.toUpperCase()+' procesado. Continúa con el siguiente eje.');renderSyncCalibration();return;}
        for(const p of peers){const result=state.results[p.id],lags=['x','y','z'].map(key=>result.axes[key].lag),spread=Math.max(...lags)-Math.min(...lags);result.correctionMs=median(lags);result.accepted=spread<=8;if(!result.accepted)result.error='Los retardos X, Y y Z no son coherentes.';}
        const rejected=peers.filter(p=>!state.results[p.id]?.accepted);
        if(rejected.length){
            const disagreement={x:0,y:0,z:0};
            for(const p of rejected){const axes=state.results[p.id].axes,centre=median(['x','y','z'].map(key=>axes[key].lag));for(const key of ['x','y','z'])disagreement[key]+=Math.abs(axes[key].lag-centre);}
            const retry=['x','y','z'].sort((a,b)=>disagreement[b]-disagreement[a])[0];
            for(const p of peers){delete state.results[p.id].axes[retry];delete state.results[p.id].windows?.[retry];state.results[p.id].accepted=false;delete state.results[p.id].error;}
            delete state.results[s.id].axes[retry];state.phase='gesture-ready';state.gesture=null;
            state.lastFeedback='El eje '+retry.toUpperCase()+' debe repetirse para validar la sincronización.';
            for(const p of peers)send(p,{type:'SYNC_AXIS_RETRY',id,axis:retry});
            tell('El gesto '+retry.toUpperCase()+' es el menos coherente entre móviles. Repite solo ese eje.',true);renderSyncCalibration();return;
        }
        // A correlation with negative polarity is still a valid time match.
        // Compute absolute X/Y/Z calibration signs relative to the master.
        // Never touch the participant's raw samples or the master's signs.
        const plans=new Map();
        try{
            for(const p of peers){
                const result=state.results[p.id];
                const signs=math.alignedSigns(result.calibration,result.axes);
                plans.set(p.id,{
                    signs,
                    calibration:math.applyAlignedSigns(result.calibration,signs),
                    inversions:['x','y','z'].filter(key=>result.axes[key].polarity===-1)
                });
            }
        }catch(error){
            state.phase='failed';state.accepted=false;
            state.lastFeedback=String(error?.message||error);
            tell('No se pudieron alinear los factores de calibración: '+state.lastFeedback,true);
            renderSyncCalibration();return;
        }
        state.phase='applying';state.accepted=false;state.gesture=null;
        state.pendingSignAcks=peers.map(p=>p.id);
        state.lastFeedback='Esperando confirmación de los signos X/Y/Z en los participantes.';
        for(const p of peers){
            const result=state.results[p.id],plan=plans.get(p.id);
            result.calibration=plan.calibration;
            result.calibrationSigns=plan.signs;
            result.signInversions=plan.inversions;
            send(p,{type:'SYNC_GESTURE_APPLY',id,correctionMs:result.correctionMs,
                axes:result.axes,calibrationSigns:plan.signs,signInversions:plan.inversions});
        }
        // The host must not enable acquisition until each participant ACKs
        // that the calibration factors were actually stored locally.
        setTimeout(()=>{
            if(s.syncCalibration!==state||state.phase!=='applying'||!state.pendingSignAcks?.length)return;
            state.phase='failed';state.lastFeedback='No se confirmó la corrección de signos en '+state.pendingSignAcks.length+' participante(s).';
            tell(state.lastFeedback+' Comprueba que ambos móviles tengan esta versión y repite la sincronización.',true);
            renderSyncCalibration();
        },7000);
        renderSyncCalibration();renderDevices();
    }
    function confirmSyncApplied(peerId,id,signs){
        const state=s.syncCalibration;
        if(s.role!=='host'||state?.id!==id||state.phase!=='applying'||
           !state.pendingSignAcks?.includes(peerId))return false;
        const expected=state.results?.[peerId]?.calibrationSigns;
        if(!expected||!['x','y','z'].every(axis=>signs?.[axis]===expected[axis])){
            state.phase='failed';state.accepted=false;
            state.lastFeedback='El participante confirmó factores distintos de los del maestro.';
            tell(state.lastFeedback,true);renderSyncCalibration();return false;
        }
        const peer=s.peers.get(peerId);
        if(peer)peer.syncCalibration=structuredClone(state.results[peerId]);
        state.pendingSignAcks=state.pendingSignAcks.filter(key=>key!==peerId);
        if(!state.pendingSignAcks.length){
            state.phase='accepted';state.accepted=true;
            renderSyncWaveforms();
            state.lastFeedback='✓ Sincronización completa. Signos coherentes con el maestro.';
            tell('Sincronización física validada: todos los signos confirmados. Revisa los setups antes de medir.');
            renderSyncCalibration();renderDevices();onSyncAccepted();
        }else{
            renderSyncCalibration();
        }
        return true;
    }

        return Object.freeze({renderSyncCalibration, axisResultMarkup, showCalibration, calibrationAxisName, renderCalibration, renderCalibrationCountdown, beginCalibrationGuide, receiveSyncGuide, startCalibration, chooseManualCalibration, setManualCalibration, finishCalibration, correctedVector, armSyncGesture, startSyncCalibration, skipSyncCalibration, confirmSyncSkipped, startSyncGesture, finalizeSyncGesture, confirmSyncApplied});
    }
    const api=Object.freeze({createController});
    if(typeof module==='object'&&module.exports) module.exports=api;
    else root.VWOMACalibration=api;
})(globalThis);
