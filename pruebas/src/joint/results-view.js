/* VWOMA | UI controller for measurement results, synchronized clock plots
 * and comparison of multiple devices. Keeps Chart.js and DOM confined here.
 * Data processing/exports and record transfers use their own modules.
 */
(function registerResultsView(root) {
    'use strict';
    function createResultsView({s,$,escape,Chart,median,finite,running,
                                syncMetric,selectedForModel,enableLegendToggling,
                                comparisonExport,samplePeriodMs,structuralValue,
                                resampleAxis,clampTemporalXAxis,keepTemporalYAxisCentered,formatYAxisTick}) {
    const setupEntries=new Map();
    const currentChoice='current';
    let selectedSetup=currentChoice;
    let syncSource=null;
    const displayedSetup=()=>setupEntries.get(selectedSetup)?.data;
    const syncCardVisible=()=>!$('jointPanelResults').hidden;
    function populateSetupPicker() {
        const picker=$('jointSetupDataPicker');
        const entries=[...setupEntries.entries()];
        if(s.run?.finished&&s.run.state==='finished')entries.unshift([currentChoice,{
            data:{setup:s.run.setup},filename:null
        }]);
        picker.innerHTML=entries.length?entries.map(([key,{data,filename}])=>
            '<option value="'+escape(key)+'">'+(filename?
                'JSON · '+escape(filename):Number.isInteger(data.setup?.index)?
                'Setup '+data.setup.index:'Última medida')+'</option>').join(''):
            '<option value="">Sin medidas</option>';
        picker.disabled=!entries.length;
        if(!entries.some(([key])=>key===selectedSetup))selectSetup(entries.at(-1)?.[0]||currentChoice);
        picker.value=entries.length?selectedSetup:'';
    }
    function selectSetup(key) {
        selectedSetup=key;
        syncSource=null;
        s.syncView.focus={};
    }
    function showCurrentSetupData() {selectSetup(currentChoice);}
    function loadSetupData(data,filename=null) {
        const key=filename?'import':'setup-'+data.setup?.index;
        setupEntries.set(key,{data,filename});
        selectSetup(key);
    }
    function resetSetupData() {
        setupEntries.clear();
        selectSetup(currentChoice);
        clearSyncCharts();
        for(const chart of s.compareCharts||[])chart.destroy();
        s.compareCharts=[];s.compareRenderCache=null;
    }
    function renderResults(updateCharts=true) {
        const r=s.run;
        $('jointNewRun').hidden=!!s.setupPlan||!r?.finished;
        $('jointNewRun').disabled=!!running()||!!s.transfer||!!r?.finishing;
        $('jointSendData').hidden=s.role!=='guest';$('jointSendData').disabled=!r?.finished||!!s.transfer;
        if(!syncCardVisible())return;
        if(updateCharts)populateSetupPicker();
        const data=displayedSetup();
        if(data){
            $('jointResultsList').innerHTML=data.records.map(record=>
                '<article class="joint-device-card"><strong data-no-i18n>'+escape(record.device.name||record.device.id)+
                '</strong><p>'+record.samples.length+' <span>Muestras</span></p></article>').join('');
        }else if(!r){
            $('jointResultsList').textContent='Todavía no hay un ensayo registrado.';
        }else{
            let html='<p><strong>'+(r.state==='cancelled'?'Ensayo cancelado':r.finished?'Registro terminado':'Ensayo en curso')+
                '</strong> · <span data-no-i18n>'+escape(r.plan.name)+'</span></p>';
            const expected=[r.device,...(s.role==='host'?[...s.peers.values()]
                .filter(p=>r.plan.points.some(q=>q.device===p.id)).map(p=>({id:p.id,name:p.name})):[])];
            for(const d of expected) {
                const record=s.results.get(d.id),incoming=s.peers.get(d.id)?.incoming;
                const details=record?record.samples.length+' <span>Muestras</span> · '+record.incidents.length+' <span>Incidencias</span>':
                    d.id===s.id?r.samples.length+' <span>Muestras locales</span>':
                    incoming?'<span>Recibiendo registro</span> · '+Math.round(100*incoming.length/Math.max(1,incoming.size))+'%':
                    'Registro pendiente de recibir';
                html+='<article class="joint-device-card"><strong data-no-i18n>'+escape(d.name)+'</strong><p>'+details+'</p></article>';
            }
            if(s.transfer)html+='<p><span>Enviando al maestro</span> · '+s.transfer.percent+'%</p>';
            if(r.transferred)html+='<p>Registro confirmado por el maestro.</p>';
            if(s.transferError)html+=s.role==='host'
                ?'<p class="joint-warning"><strong>Registro rechazado</strong> · '+escape(s.transferError)+' <span>Solicita al participante que vuelva a enviar el registro.</span></p>'
                :'<p class="joint-warning"><strong>Problema en la transferencia</strong> · '+escape(s.transferError)+' <span>Vuelve a pulsar «Reenviar mi registro».</span></p>';
            if(s.storageFailed)html+='<p class="joint-warning">El guardado persistente ha fallado: descarga los datos antes de cerrar.</p>';
            $('jointResultsList').innerHTML=html;
        }
        if(updateCharts){
            renderComparison();
            renderSetupSynchronization();
        }
    }
    function showComparisonAxis() {
        const selected=$('jointCompareAxis').value;
        for(const axis of ['X','Y','Z'])$('jointCompareAxis'+axis).hidden=!s.compareCharts?.length||axis!==selected;
        s.compareCharts?.find(chart=>chart.canvas?.id==='jointCompareCanvas'+selected)?.resize?.();
    }
    function resetComparisonZoom(axis) {
        const chart=s.compareCharts?.find(item=>item.canvas?.id==='jointCompareCanvas'+axis);
        if(!chart)return;
        // The zoom plugin restores its internal state; explicitly restore the
        // initial axis bounds too, because pan callbacks also mutate scales.
        if(typeof chart.resetZoom==='function')chart.resetZoom('none');
        const limits=chart.options.plugins?.zoom?.limits;
        if(limits?.x&&limits?.y){
            chart.options.scales.x.min=limits.x.min;
            chart.options.scales.x.max=limits.x.max;
            chart.options.scales.y.min=limits.y.min;
            chart.options.scales.y.max=limits.y.max;
        }
        chart.update('none');
    }
    function bindSetupData(importFile) {
        $('jointSetupDataPicker').onchange=event=>{
            selectSetup(event.target.value);
            renderResults();
        };
        $('jointCompareAxis').onchange=showComparisonAxis;
        $('jointCompareComponent').onchange=renderComparison;
        $('jointCompareView').onchange=renderComparison;
        for(const axis of ['X','Y','Z']){
            const button=$('jointPanelResults').querySelector('[data-joint-compare-reset="'+axis+'"]');
            if(button)button.onclick=()=>resetComparisonZoom(axis);
        }
        $('jointSyncMetric').onchange=renderSetupSynchronization;
        $('jointSyncDevice').onchange=renderSetupSynchronization;
        $('jointImportSession').onchange=importFile;
    }
    function renderSetupSynchronization() {
        const data=displayedSetup(),run=s.run;
        if(data){
            const {start,end}=data.windowMasterMs;
            if(syncSource!==data){
                $('jointSyncDevice').value='';
                syncSource=data;
            }
            const groups=Object.entries(data.networkClockLog||{}).flatMap(([id,rows],index)=>{
                if(!Array.isArray(rows))return [];
                const record=data.records.find(item=>item.device.id===id);
                const model=data.syncModels?.[id]||record?.initialClock||record?.exportClock||null;
                const duringRows=rows.filter(row=>row?.phase==='during'&&(!data.runId||row.runId===data.runId));
                return [{key:'saved'+index,name:record?.device.name||id,duringRows,model}];
            });
            renderSyncResults({start,end},groups);
        }else{
            renderSyncResults(run);
        }
    }
    function clearSyncCharts(){for(const chart of s.syncCharts)chart?.destroy();s.syncCharts=[];}
    function jointTemporalOptions(duration,yTitle,tooltip,legend=true) {
        return {responsive:true,maintainAspectRatio:false,animation:false,normalized:true,interaction:{mode:'nearest',intersect:false},plugins:{legend:{display:legend,position:'top',labels:{boxWidth:22,font:{size:11}}},tooltip:{callbacks:{title:items=>items.length?'t = '+items[0].parsed.x.toFixed(3)+' s':'',label:tooltip}},zoom:{pan:{enabled:true,mode:'xy'},zoom:{wheel:{enabled:true},pinch:{enabled:true},mode:'xy'},limits:{x:{min:0,max:duration},y:{min:'original',max:'original'}}}},scales:{x:{type:'linear',min:0,max:duration,title:{display:true,text:'Tiempo desde el inicio del ensayo (s)'},grid:{color:'rgba(0,0,0,.08)'}},y:{title:{display:true,text:yTitle},grid:{color:'rgba(0,0,0,.08)'}}}};
    }
    function histogramBins(values,count) {
        let low=Math.min(...values),high=Math.max(...values);
        if(low===high){const pad=Math.max(.05,Math.abs(low)*.05);low-=pad;high+=pad;}
        const span=high-low, step=span/count, bins=Array.from({length:count},(_,index)=>({low:low+index*step,high:index===count-1?high:low+(index+1)*step,count:0}));
        for(const value of values){const index=Math.min(count-1,Math.max(0,Math.floor((value-low)/span*count)));bins[index].count++;}
        return bins;
    }
    function histogramMarkup(group,phase,metric,values) {
        const key=`${group.key}:${phase}:${metric}`,focus=s.syncView.focus[key],raw=values.filter(finite),data=focus?raw.filter(value=>value>=focus.low&&value<=focus.high):raw;
        const label=metric==='rtt'?'RTT':'Residuo de offset';
        if(!data.length)return '<figure class="joint-rtt-figure"><figcaption>Sin intercambios en este rango</figcaption></figure>';
        const suffix=focus?` · <span>Zoom</span> ${focus.low.toFixed(2)}–${focus.high.toFixed(2)} ms`:'';
        return `<figure class="joint-rtt-figure joint-sync-histogram"><figcaption><strong>${label}</strong> · <span>Histograma</span><br>${data.length} <span>Intercambios</span> · <span>Mínimo</span> ${Math.min(...data).toFixed(2)} ms · <span>Mediana</span> ${median(data).toFixed(2)} ms${suffix}</figcaption><div class="joint-histogram-controls"><label>Clases <select data-sync-bins><option value="8">8</option><option value="12">12</option><option value="20">20</option><option value="32">32</option><option value="48">48</option></select></label>${focus?`<button type="button" class="joint-secondary" data-sync-reset="${escape(key)}">Quitar zoom</button>`:'<span>Pulsa una barra para ampliar</span>'}</div><div class="joint-sync-canvas"><canvas id="syncHist-${escape(key)}" aria-label="Histograma"></canvas></div></figure>`;
    }
    function timelineMarkup(group,metric) {
        const label=metric==='rtt'?'RTT':'Residuo de offset';
        return `<figure class="joint-rtt-figure joint-sync-timeline"><figcaption><strong>${label}</strong> · <span>Durante el ensayo</span></figcaption><div class="joint-sync-canvas joint-sync-timeline-canvas"><canvas id="syncTimeline-${escape(group.key)}-${metric}" aria-label="Serie temporal de sincronización"></canvas></div><button type="button" class="joint-secondary" data-sync-chart-reset="${escape(group.key)}:${metric}">Restablecer zoom</button></figure>`;
    }
    function makeHistogramChart(canvas,values,key,redraw=()=>renderSyncResults(s.run)) {
        const focus=s.syncView.focus[key],data=(focus?values.filter(value=>value>=focus.low&&value<=focus.high):values).filter(finite);if(!canvas||!data.length)return;
        const bins=histogramBins(data,s.syncView.bins),labels=bins.map(bin=>`${bin.low.toFixed(2)}–${bin.high.toFixed(2)}`);
        const chart=new Chart(canvas.getContext('2d'),{type:'bar',data:{labels,datasets:[{label:'Intercambios',data:bins.map(bin=>bin.count),backgroundColor:'#087cc3',borderColor:'#056aa8',borderWidth:1,borderRadius:3}]},options:{responsive:true,maintainAspectRatio:false,animation:false,plugins:{legend:{display:false},tooltip:{callbacks:{title:items=>labels[items[0].dataIndex]+' ms',label:item=>item.raw+' '+(root.VWOMAi18n?.t('Intercambios')||'Intercambios')}}},scales:{x:{ticks:{maxRotation:0,autoSkip:true,maxTicksLimit:5,font:{size:10}},title:{display:true,text:'ms'}},y:{beginAtZero:true,ticks:{precision:0},title:{display:true,text:'Número de intercambios'}}},onClick:(event,elements)=>{if(!elements.length)return;const bin=bins[elements[0].index];s.syncView.focus[key]={low:bin.low,high:bin.high};redraw();}}});
        s.syncCharts.push(chart);
    }
    function makeTimelineChart(canvas,rows,run,metric,model) {
        if(!canvas||(metric==='offset'&&!model))return;const duration=Math.max(1,(run.end-run.start)/1000),points=rows.filter(row=>finite(syncMetric(row,metric,model))&&finite(row.t1)&&row.t1>=run.start&&row.t1<=run.end).map(row=>({x:(row.t1-run.start)/1000,y:syncMetric(row,metric,model),accepted:selectedForModel(row,model)})).sort((a,b)=>a.x-b.x);if(!points.length)return;
        const accepted=points.filter(point=>point.accepted),rejected=points.filter(point=>!point.accepted),label=metric==='rtt'?'RTT (ms)':'Residuo de offset (ms)',color=metric==='rtt'?'#087cc3':'#8e24aa';
        const datasets=[{label:'Intercambios aceptados',data:accepted,borderColor:color,backgroundColor:color,pointRadius:3,pointHoverRadius:5,borderWidth:1.6,tension:.12},{label:'RTT alto / descartados',data:rejected,borderColor:'#98a8b5',backgroundColor:'#98a8b5',pointRadius:3,pointHoverRadius:5,borderWidth:0,showLine:false}];
        if(metric==='offset')datasets.push({label:'Modelo aplicado (0 ms)',data:[{x:0,y:0},{x:duration,y:0}],borderColor:'#263746',borderDash:[6,4],borderWidth:1.4,pointRadius:0,pointHoverRadius:0});
        const options=jointTemporalOptions(duration,label,item=>item.dataset.label+': '+item.parsed.y.toFixed(3)+' ms',true);
        const chart=new Chart(canvas.getContext('2d'),{type:'line',data:{datasets},options});s.syncCharts.push(chart);enableLegendToggling(chart);
    }
    function renderSyncResults(run,importedGroups=null) {
        const target=$('jointRttHistograms'),groups=importedGroups||[];
        const picker=$('jointSyncDevice'),metric=$('jointSyncMetric').value==='offset'?'offset':'rtt';
        clearSyncCharts();
        if(run&&!importedGroups&&s.role==='host'){
            for(const p of s.peers.values()){
                if(!run.plan?.points?.some(point=>point.device===p.id))continue;
                const duringRows=(p.runExchanges||[]).filter(row=>row.runId===run.id&&row.phase==='during');
                groups.push({key:p.id,name:p.name||'Participante',duringRows,model:run.syncModels?.[p.id]||p.startModel||p.model});
            }
        }
        const available=groups.filter(group=>group.duringRows.length);
        const selected=available.find(group=>group.key===picker.value)||available[0];
        const options=available.map(group=>'<option value="'+escape(group.key)+'" data-no-i18n>'+escape(group.name)+'</option>').join('');
        if(picker.innerHTML!==options)picker.innerHTML=options;
        picker.value=selected?.key||'';
        $('jointSyncDeviceLabel').hidden=available.length<2;
        const status=$('jointSyncDataStatus');
        target.innerHTML='';
        if(!selected){
            status.textContent='No hay intercambios de sincronización durante esta medida.';
            return;
        }
        if(typeof Chart==='undefined'){
            status.textContent='No se ha cargado la librería de gráficas. Recarga la página con conexión.';
            return;
        }
        const {key,model,duringRows}=selected;
        const rows=duringRows.filter(row=>finite(row.t1)&&row.t1>=run.start&&row.t1<=run.end&&
            (metric==='rtt'||model)&&finite(syncMetric(row,metric,model)));
        if(!rows.length){
            status.textContent='No hay datos para la magnitud seleccionada.';
            return;
        }
        status.textContent='';
        const redraw=()=>renderSyncResults(run,importedGroups);
        const histKey=key+':during:'+metric,values=rows.map(row=>syncMetric(row,metric,model));
        target.innerHTML=timelineMarkup(selected,metric)+histogramMarkup(selected,'during',metric,values);
        const bins=target.querySelector('[data-sync-bins]');
        if(bins){
            bins.value=String(s.syncView.bins);
            bins.onchange=event=>{s.syncView.bins=Number(event.target.value);redraw();};
        }
        const resetHistogram=target.querySelector('[data-sync-reset]');
        if(resetHistogram)resetHistogram.onclick=()=>{delete s.syncView.focus[histKey];redraw();};
        target.querySelector('[data-sync-chart-reset]').onclick=()=>s.syncCharts[0]?.resetZoom?.();
        makeTimelineChart($('syncTimeline-'+key+'-'+metric),rows,run,metric,model);
        makeHistogramChart($('syncHist-'+histKey),values,histKey,redraw);
    }

    // A detrend of order 0 removes only the DC component (arithmetic mean).
    // Work on the full displayed interval before downsampling for rendering;
    // keep original records and processed exports unchanged.
    function removeDcOffset(points) {
        let sum=0,count=0;
        for(const point of points)if(finite(point.y)){sum+=point.y;count++;}
        if(!count)return points.map(point=>({...point}));
        const mean=sum/count;
        return points.map(point=>({...point,y:finite(point.y)?point.y-mean:point.y}));
    }
    // DISPLAY ONLY. Fourth-order 0.5 Hz Butterworth high-pass, implemented
    // as two stable second-order sections (SOS), then run forward and backward
    // filtfilt-style for zero phase. Does not modify stored/exported samples.
    function highPassForPlot(points,periodMs,cutoffHz=0.5) {
        if(points.length<16||!finite(periodMs)||periodMs<=0)return points;
        const fs=1000/periodMs,warp=Math.tan(Math.PI*cutoffHz/fs);
        if(!(warp>0&&cutoffHz<fs/2))return points;
        // The two Q values give the poles of a fourth-order Butterworth
        // prototype. Order 4 is for ONE pass (two passes square its response).
        const sections=[1/Math.sqrt(2+Math.SQRT2),1/Math.sqrt(2-Math.SQRT2)].map(q=>{
            const norm=1/(1+warp/q+warp*warp);
            return {b0:norm,b1:-2*norm,b2:norm,
                a1:2*(warp*warp-1)*norm,a2:(1-warp/q+warp*warp)*norm};
        });
        const pass=values=>{
            let result=values;
            for(const {b0,b1,b2,a1,a2} of sections){
                // High-pass steady-state initial conditions avoid a DC transient.
                let state1=-b0*result[0],state2=b2*result[0];
                const next=new Array(result.length);
                for(let i=0;i<result.length;i++){
                    const x=result[i],y=b0*x+state1;
                    state1=b1*x-a1*y+state2;
                    state2=b2*x-a2*y;
                    next[i]=y;
                }
                result=next;
            }
            return result;
        };
        // Clone display points. No mutation of records, imports or exports.
        const filtered=points.map(point=>({...point}));
        let segmentStart=0;
        while(segmentStart<points.length){
            while(segmentStart<points.length&&!finite(points[segmentStart].y))segmentStart++;
            if(segmentStart>=points.length)break;
            let segmentEnd=segmentStart+1;
            // Do not filter across missing samples or long capture gaps.
            while(segmentEnd<points.length&&finite(points[segmentEnd].y)&&
                  points[segmentEnd].x>points[segmentEnd-1].x&&
                  points[segmentEnd].x-points[segmentEnd-1].x<=5*periodMs/1000)segmentEnd++;
            if(segmentEnd-segmentStart>=16){
                const values=points.slice(segmentStart,segmentEnd).map(point=>point.y),n=values.length;
                // Odd reflection reduces end transients of forward/backward IIR.
                const pad=Math.min(n-1,Math.max(12,Math.ceil(2.5*fs/cutoffHz)));
                const extended=new Array(n+2*pad);
                for(let j=0;j<pad;j++)extended[j]=2*values[0]-values[pad-j];
                for(let j=0;j<n;j++)extended[pad+j]=values[j];
                for(let j=0;j<pad;j++)extended[pad+n+j]=2*values[n-1]-values[n-2-j];
                const forward=pass(extended);
                const backward=pass(forward.reverse()).reverse();
                for(let j=0;j<n;j++)filtered[segmentStart+j].y=backward[pad+j];
            }
            segmentStart=segmentEnd;
        }
        return filtered;
    }
    function renderComparison() {
        const status=$('jointCompareStatus'),view=$('jointCompareView').value,component=$('jointCompareComponent').value;
        const selected=displayedSetup();
        // Avoid remapping all samples and reconstructing heavy charts every time
        // someone changes tabs on Android. Rebuild when a run, file, view or
        // received record actually changes.
        const recordsNow=[...s.results.entries()].map(([id,r])=>[id,r,r.samples?.length||0]);
        const previous=s.compareRenderCache;
        const same=previous&&previous.run===s.run&&
            previous.imported===s.compareExport&&previous.selected===selected&&previous.view===view&&previous.component===component&&
            previous.records.length===recordsNow.length&&
            recordsNow.every(([id,r,n],i)=>previous.records[i][0]===id&&
                previous.records[i][1]===r&&previous.records[i][2]===n);
        if(same&&s.compareCharts?.length===3){
            for(const chart of s.compareCharts)chart.resize?.();
            return;
        }
        status.hidden=false;
        let data;
        try{data=selected||comparisonExport();}catch(_){data=null;}
        for(const chart of s.compareCharts||[])chart.destroy();s.compareCharts=[];
        if($('jointCompareAxis')?.value)showComparisonAxis();
        if(!data) {status.textContent='Termina un ensayo para visualizar las señales de los móviles que hayan medido.';return;}
        const records=data.records.filter(r=>r.samples?.length).sort((a,b)=>{
            const ap=data.plan.points?.find(p=>p.device===a.device.id),bp=data.plan.points?.find(p=>p.device===b.device.id);
            return (ap?.x??0)-(bp?.x??0);
        });
        if(!records.length) {status.textContent='El ensayo no contiene muestras para representar.';return;}
        if(typeof Chart==='undefined') {status.textContent='No se ha cargado la librería de gráficas. Recarga la página con conexión.';return;}
        const start=data.windowMasterMs.start,end=data.windowMasterMs.end,span=Math.max(1,end-start),axes=[['X',0,'#1565c0','jointCompareCanvasX'],['Y',1,'#c62828','jointCompareCanvasY'],['Z',2,'#2e7d32','jointCompareCanvasZ']],dashes=[[],[8,5],[3,4],[11,4,2,4]];
        const recordPeriods=records.map(r=>samplePeriodMs(r,start,end));
        const periods=recordPeriods.filter(finite),commonPeriod=periods.length?Math.max(...periods):null,grid=[];
        if(view==='common'&&!finite(commonPeriod)){status.textContent='No hay suficientes marcas temporales válidas para construir la rejilla común.';return;}
        if(view==='common'&&finite(commonPeriod))for(let t=start;t<=end+.1;t+=commonPeriod)grid.push(t);
        // Hide the informational comparison summary; retain status for errors.
        status.textContent='';
        status.hidden=true;
        for(const [axis,axisIndex,color,canvasId] of axes) {
            const datasets=[];
            records.forEach((record,deviceIndex)=>{
                const point=data.plan.points?.find(p=>p.device===record.device.id),name=(record.device.name||'Móvil')+(point?' · '+point.name:'');
                const getter=sample=>structuralValue(sample.raw,record,axisIndex);
                const valid=record.samples.filter(sample=>finite(sample.masterTimeMs)&&finite(getter(sample))&&sample.masterTimeMs>=start&&sample.masterTimeMs<=end).sort((a,b)=>a.masterTimeMs-b.masterTimeMs);
                let points=view==='common'?resampleAxis(record.samples,getter,grid).map(p=>({x:(p.x-start)/1000,y:p.y})):valid.map(sample=>({x:(sample.masterTimeMs-start)/1000,y:getter(sample)}));
                // AC: filter the plotted copy as before. DC: display original
                // calibrated acceleration including the mean/gravity component.
                // Neither view modifies recorded/exported samples.
                if(component==='ac'){
                    points=highPassForPlot(axis==='Z'?points:removeDcOffset(points),
                        view==='common'?commonPeriod:recordPeriods[deviceIndex]);
                }
                const stride=Math.max(1,Math.ceil(points.length/4500));
                datasets.push({label:name,data:points.filter((_,i)=>i%stride===0),borderColor:color,borderDash:dashes[deviceIndex%dashes.length],borderWidth:deviceIndex?1.35:2.15,pointRadius:0,tension:0,parsing:false});
            });
            const yTitle='Aceleración '+axis+(component==='dc'||axis==='Z'?' (m/s²)':' sin continua (m/s²)');
            const options=jointTemporalOptions(span/1000,yTitle,item=>item.dataset.label+': '+item.parsed.y.toFixed(4)+' m/s²',true);
            options.scales.x.title.text='Tiempo en el reloj maestro (s)';
            // AC keeps the existing zero-centred scale. DC displays the actual
            // baseline with 20% headroom, so gravity does not flatten a small
            // vibration against an unnecessarily symmetric vertical axis.
            let yMin=Infinity,yMax=-Infinity;
            for(const dataset of datasets)for(const point of dataset.data)
                if(finite(point.y)){
                    yMin=Math.min(yMin,point.y);
                    yMax=Math.max(yMax,point.y);
                }
            let lower,upper;
            if(component==='dc'){
                if(!finite(yMin)||!finite(yMax)){lower=-1;upper=1;}
                else{
                    const margin=Math.max((yMax-yMin)*.2,(yMax===yMin?Math.max(.05,Math.abs(yMax)*.02):.000001));
                    lower=yMin-margin;
                    upper=yMax+margin;
                }
            }else{
                const peak=Math.max(.000001,Math.abs(finite(yMin)?yMin:0),Math.abs(finite(yMax)?yMax:0));
                const expansion=peak*1.2,exponent=Math.pow(10,Math.floor(Math.log10(expansion))-1);
                const yLimit=Math.ceil(expansion/exponent)*exponent;
                lower=-yLimit;
                upper=yLimit;
            }
            options.scales.y.min=lower;
            options.scales.y.max=upper;
            options.plugins.zoom.limits.y={min:lower,max:upper};
            // Exact temporal navigation contract from Realizar ensayo.
            options.events=['wheel','mousedown','mousemove','mouseup','touchstart','touchmove','touchend','click'];
            options.plugins.zoom.pan.mode='x';
            options.plugins.zoom.pan.enabled=true;
            const constrain=({chart})=>{clampTemporalXAxis?.(chart);if(component==='ac')keepTemporalYAxisCentered?.(chart);};
            options.plugins.zoom.pan.onPan=constrain;
            options.plugins.zoom.pan.onPanComplete=constrain;
            options.plugins.zoom.zoom.onZoom=constrain;
            options.plugins.zoom.zoom.onZoomComplete=constrain;
            options.plugins.tooltip.events=[];
            options.onClick=(event,elements,chart)=>globalThis.VWOMAChartTooltips?.showClickedValue(event,elements,chart);
            if(formatYAxisTick)options.scales.y.ticks={callback:formatYAxisTick};
            const chart=new Chart($(canvasId).getContext('2d'),{type:'line',data:{datasets},options});
            s.compareCharts.push(chart);enableLegendToggling(chart);
        }
        s.compareRenderCache={run:s.run,imported:s.compareExport,selected,view,component,records:recordsNow};
        if($('jointCompareAxis')?.value)showComparisonAxis();
    }

        return Object.freeze({renderResults,bindSetupData,showCurrentSetupData,loadSetupData,resetSetupData,clearSyncCharts,jointTemporalOptions,histogramBins,histogramMarkup,timelineMarkup,makeHistogramChart,makeTimelineChart,renderSyncResults,renderComparison});
    }
    const api=Object.freeze({createResultsView});
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.VWOMAResultsView=api;
})(globalThis);
