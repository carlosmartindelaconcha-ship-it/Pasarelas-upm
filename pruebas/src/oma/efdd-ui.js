/* VWOMA — interactive OMA / EFDD view.
 * Manual selection on singular-value plot; preserves source files and mode
 * choices while switching tabs. This controller never changes acquisition.
 */
(function registerOmaUI(root){
'use strict';
function spectrumLimits(series,scaleType,fmax){
  let minimum=Infinity,maximum=0;
  for(const dataset of series)for(const point of dataset.data){
    const value=point.y;
    if(!Number.isFinite(value)||value<=0)continue;
    minimum=Math.min(minimum,value);maximum=Math.max(maximum,value);
  }
  if(!Number.isFinite(minimum))minimum=1e-22;
  if(!(maximum>0))maximum=minimum;
  return {x:{min:0,max:fmax},y:{min:scaleType==='linear'?0:.95*minimum,max:1.1*maximum}};
}
// Each retained Fourier bin occupies one cell of width df. Clip the
// visual cell edges to manual bounds and the plotted frequency range.
function macBand(result,hz,branch,select,opts={}){
  if(!result?.data?.length||!(result.df>0)||!Number.isFinite(hz))return null;
  const k=Math.round(hz/result.df);
  if(k<1||k>=result.data.length||!(result.data[k]?.values?.[branch]>0))return null;
  const selection=select(result,k,branch,opts);
  const bins=[...selection.indices].sort((a,b)=>a[0]-b[0]).map(([k,c])=>({k,branch:c.branch}));
  if(!bins.length)return null;
  const frequency=result.frequency,half=result.df/2;
  const lower=Math.max(0,opts.bandMin??0);
  const upper=Math.min(result.fmax??frequency.at(-1),opts.bandMax??Infinity);
  const edge=f=>Math.max(lower,Math.min(upper,f));
  const low=edge(frequency[bins[0].k]-half),high=edge(frequency[bins.at(-1).k]+half);
  if(high<=low)return null;
  const runs=[];
  let left=low,current=bins[0].branch;
  for(let i=1;i<bins.length;i++){
    if(bins[i].branch===current)continue;
    const boundary=edge((frequency[bins[i-1].k]+frequency[bins[i].k])/2);
    runs.push({branch:current,low:left,high:boundary});
    left=boundary;current=bins[i].branch;
  }
  runs.push({branch:current,low:left,high});
  return {low,high,runs:runs.filter(run=>run.high>run.low)};
}
function decayPeakMarkers(mode){
  const samples=mode.correlation||[];
  if(!samples.some(p=>Number.isFinite(p.envelope)))return {positive:[],negative:[]};
  const peaks=(mode.peaks||[]).filter(p=>Number.isFinite(p.t)&&Number.isFinite(p.a)&&p.a>0).slice().sort((a,b)=>a.t-b.t);
  const end=samples.at(-1)?.t??0;
  const positive=peaks.filter(p=>p.t<=end).map(p=>({x:p.t,y:p.a}));
  const negative=[];
  let previous=0;
  for(const peak of peaks){
    // Only positive maxima enter the regression. Orange dots mark real
    // intervening negative minima, not additional fitted observations.
    let minimum=null;
    for(let i=1;i<samples.length-1;i++){
      const p=samples[i];
      if(p.t<=previous||p.t>=peak.t||!Number.isFinite(p.r)||p.r>=0)continue;
      if(p.r<=samples[i-1].r&&p.r<=samples[i+1].r&&(!minimum||p.r<minimum.r))minimum=p;
    }
    if(minimum)negative.push({x:minimum.t,y:minimum.r});
    previous=peak.t;
    if(peak.t>end)break;
  }
  return {positive,negative};
}
function modalComponentPoints(points,component){
  const key=component==='im'?'im':'re';
  const valid=points.filter(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)&&Number.isFinite(p[key]));
  // EFDD already normalizes the complex mode by its largest modulus.
  // Keep the original real and imaginary values on the same unit scale.
  return valid.map(p=>({x:p.x,y:p.y,z:p[key],id:p.id,name:p.name}));
}
function modalProjection(p,L,W,view){
  const {az,el,zoom,preset}=view;
  // Common in-plane scale preserves the physical deck aspect ratio.
  const norm=1.7/Math.max(L,W);
  const x=(p.x-L/2)*norm,y=(p.y-W/2)*norm,z=p.z*.65;
  // Exact orthogonal projections, without numerical leakage from the omitted axis.
  let a,b,depth;
  if(preset==='plan'){a=x;b=y;depth=z;}
  else if(preset==='elevation'){a=x;b=-z;depth=y;}
  else if(preset==='profile'){a=y;b=-z;depth=-x;}
  else{
    a=x*Math.cos(az)-y*Math.sin(az);
    const transverse=x*Math.sin(az)+y*Math.cos(az);
    b=transverse*Math.sin(el)-z*Math.cos(el);
    depth=transverse*Math.cos(el)+z*Math.sin(el);
  }
  // Fit the common reference volume (deck X/Y, modal Z in [-1,1])
  // to the canvas, not the extrema of either selected component.
  // Use as much space as possible while leaving a safety margin.
  const ca=Math.abs(Math.cos(az)),sa=Math.abs(Math.sin(az));
  const halfWidth=norm*(ca*L+sa*W)/2;
  const halfDepth=norm*(sa*L+ca*W)/2;
  const halfHeight=halfDepth*Math.abs(Math.sin(el))+.65*Math.abs(Math.cos(el));
  const scale=Math.min(432/Math.max(halfWidth,1e-12),222/Math.max(halfHeight,1e-12));
  return {x:480+zoom*a*scale,y:270+zoom*b*scale,depth};
}
function modalCameraStep(from,to,progress){
  const t=Math.max(0,Math.min(1,progress)),eased=t*t*(3-2*t);
  const delta=Math.atan2(Math.sin(to.az-from.az),Math.cos(to.az-from.az));
  return t===1?{az:to.az,el:to.el,preset:to.preset}:
    {az:from.az+delta*eased,el:from.el+(to.el-from.el)*eased,preset:null};
}
function createController({s,$,Chart,efdd,demo,comparisonExport,download,storedRuns,storedChunks,storedCampaignSetups,escape,tell}){
  const state=()=>s.oma||(s.oma={files:[],analysis:null,modes:[],selected:-1,pick:null,charts:{},source:'',lastInput:null});
  const text=(id,value)=>{const el=$(id);if(el&&el.textContent!==value)el.textContent=value;};
  const number=(id,fallback=null)=>{const el=$(id),v=el?.value;return v===''||v==null?fallback:Number(v);};
  const options=()=>({
    axis:$('jointOmaAxis').value,
    maxHz:Number($('jointOmaMaximum').value),
    windows:Number($('jointOmaWindows').value),
    overlapPct:Number($('jointOmaOverlap').value),
    windowType:$('jointOmaWindowType').value
  });
  const efddOptions=()=>({
    macThreshold:number('jointOmaMac',.8),
    levelThreshold:number('jointOmaLevel',.01),
    bandMin:number('jointOmaBandMin',null),
    bandMax:number('jointOmaBandMax',null),
    exactPeak:true
  });
  let appliedEfddOptions={macThreshold:.8,levelThreshold:.01,bandMin:null,bandMax:null,exactPeak:true},efddInputTimer=null;
  const activeEfddOptions=()=>appliedEfddOptions;
  const canUseCurrent=()=>{
    try{const record=comparisonExport();return record?.records?.some(r=>r.samples?.length)?record:null;}
    catch{return null;}
  };
  const fmt=(v,d=3)=>Number.isFinite(v)?Number(v).toFixed(d):'—';
  const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
  const getNames=()=>state().files.map(x=>x.name);
  function invalidate(){
    const st=state();st.analysis=null;st.modes=[];st.selected=-1;st.pick=null;st.lastInput=null;
    destroyCharts();clearResults();
  }
  function destroyCharts(){
    const st=state();
    for(const chart of Object.values(st.charts||{})){
      chart?.$omaDispose?.();chart?.destroy?.();
    }
    st.charts={};
  }
  function clearResults(){
    $('jointOmaModeList').replaceChildren();
    $('jointOmaMetrics').hidden=true;
    $('jointOmaPeakInstruction').hidden=true;
    $('jointOmaChoosePeak').disabled=true;
    text('jointOmaWindowSeconds','');
    text('jointOmaResolutionValue','');
    $('jointOmaWarnings').textContent='';
    $('jointOmaModeDetail').hidden=true;
    $('jointOmaModalTables').textContent='';
    $('jointOmaExportJSON').disabled=true;
    $('jointOmaExportCSV').disabled=true;
  }
  function renderFileList(){
    const st=state();
    const sim=st.files.length===1?st.files[0].data.simulation:null;
    const demoInfo=$('jointOmaDemoInfo');
    demoInfo.hidden=!sim;
    if(sim){
      demoInfo.textContent='PRUEBA SINTÉTICA · '+sim.sensors+' acelerómetros simultáneos · 50 × 10,5 m · '+
        sim.durationSeconds+' s · '+sim.sampleRateHz+' Hz · '+sim.samplesPerSensor+
        ' muestras por sensor · ruido blanco gaussiano independiente σ = '+
        fmt(sim.whiteNoiseStdMps2,2)+' m/s² (PSD esperada uniforme). Modos: '+
        sim.modes.map(m=>m.name+' '+m.frequencyHz+' Hz').join(' · ')+
        '. Toca cada pico del FDD para recuperar su forma y compararla con la teórica.';
    }
    const filesList=$('jointOmaFilesList');
    if(filesList){
      filesList.hidden=!st.files.length;
      filesList.textContent=st.files.map((file,i)=>(i+1)+'. '+file.name).join(' · ');
    }
  }
  function normalize(data,name){
    if(!data||!data.plan||!data.windowMasterMs)
      throw Error(name+': falta el plano o la ventana temporal.');
    if(Array.isArray(data.records)&&data.records.length){
      return {name,data};
    }
    if(Array.isArray(data.samples)&&data.device?.id){
      const samples=data.samples.map(row=>Array.isArray(row)?{
        raw:row,masterTimeMs:Number.isFinite(row[8])?row[8]:Number.isFinite(row[7])?row[7]:NaN
      }:row);
      return {name,data:{session:data.session,plan:data.plan,setup:data.setup,
        windowMasterMs:data.windowMasterMs,records:[{device:data.device,samples}]}};
    }
    throw Error(name+': no contiene registros de aceleraciones.');
  }
  async function importFiles(fileList){
    const files=[...fileList];
    if(!files.length)return;
    if(files.length>64)throw Error('Importa como máximo 64 archivos.');
    if(files.reduce((sum,f)=>sum+f.size,0)>150000000)
      throw Error('Los archivos superan 150 MB en conjunto. Reduce el tamaño de la campaña.');
    const st=state(),next=[];let hasCampaign=false;
    for(const f of files){
      if(f.size>150000000)throw Error(f.name+': supera el máximo de 150 MB.');
      const raw=await f.text();
      let data;
      try{data=JSON.parse(raw);}catch{throw Error(f.name+': no es JSON válido.');}
      if(data?.schema==='vwoma-oma-campaign-v1'){
        if(!Array.isArray(data.setups)||!data.setups.length)throw Error(f.name+': la campaña no contiene setups.');
        hasCampaign=true;data.setups.forEach((entry,index)=>next.push(normalize(entry,f.name+' · Setup '+(entry.setup?.index??index+1))));
      }else next.push(normalize(data,f.name));
      if(next.length>64)throw Error('La campaña supera 64 setups.');
    }
    st.files=next;st.source='files';invalidate();renderFileList();
    text('jointOmaStatus',next.length+' setups preparados.');
    if(hasCampaign)await analyze();
  }
  function chooseCurrent(){
    const current=canUseCurrent();
    if(!current)throw Error('Todavía no hay un ensayo finalizado con muestras para analizar.');
    const st=state();st.files=[normalize(current,'Ensayo actual')];st.source='current';
    invalidate();renderFileList();
  }
  async function loadCampaign(){
    if(typeof storedCampaignSetups==='function'){
      const all=(await storedCampaignSetups()).filter(x=>x?.complete&&x?.session&&x?.setup&&x?.records?.length);
      if(all.length){
        const current=all.filter(x=>x.session===s.session),pool=current.length?current:all;
        const latest=pool.slice().sort((a,b)=>String(a.savedAt||'').localeCompare(String(b.savedAt||''))).at(-1);
        const bySetup=new Map();
        for(const entry of pool.filter(x=>x.session===latest.session).sort((a,b)=>String(a.savedAt||'').localeCompare(String(b.savedAt||''))))bySetup.set(entry.setup.index,entry);
        const selected=[...bySetup.values()].sort((a,b)=>a.setup.index-b.setup.index);
        if(selected.length>64)throw Error('La campaña supera 64 setups.');
        state().files=selected.map(entry=>normalize(entry,'Setup '+entry.setup.index));
        state().source='archive';invalidate();renderFileList();await analyze();return;
      }
    }
    if(typeof storedRuns!=='function'||typeof storedChunks!=='function')throw Error('No está disponible la recuperación de campaña.');
    const records=await storedRuns();
    const eligible=records.filter(row=>row.meta?.state==='finished'&&row.meta?.setup?.singleSensor&&row.meta?.device?.id&&row.meta?.plan);
    if(!eligible.length)throw Error('No hay setups completos guardados en este navegador.');
    const current=eligible.filter(row=>row.meta.session===s.session);
    const pool=(current.length?current:eligible).slice().sort((a,b)=>String(a.meta.created).localeCompare(String(b.meta.created)));
    const session=pool.at(-1).meta.session,bySetup=new Map();
    for(const row of pool.filter(row=>row.meta.session===session))bySetup.set(row.meta.setup.index,row);
    const selected=[...bySetup.values()].sort((a,b)=>a.meta.setup.index-b.meta.setup.index);
    if(selected.length>64)throw Error('La campaña supera 64 setups.');
    const files=[];
    for(const row of selected){const rows=(await storedChunks(row.key)).flatMap(chunk=>chunk.rows||[]);if(rows.length)files.push(normalize({...row.meta,samples:rows},'Setup '+row.meta.setup.index));}
    if(!files.length)throw Error('Los registros guardados no contienen muestras.');
    state().files=files;state().source='archive';invalidate();renderFileList();await analyze();
  }
  async function loadDemo(){
    if(!demo?.generate)throw Error('No se ha cargado el generador de prueba.');
    text('jointOmaStatus','Generando 180 s de señales con 14 acelerómetros y ruido blanco…');
    await new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)));
    const data=demo.generate();
    const st=state();st.files=[normalize(data,'Demo sintética · 14 acelerómetros · 3 minutos')];
    st.source='demo';
    invalidate();
    $('jointOmaAxis').value='z';
    $('jointOmaMaximum').value='25';
    $('jointOmaWindows').value='5';
    $('jointOmaOverlap').value='50';
    $('jointOmaWindowType').value='hann';
    renderFileList();
    await analyze();
  }
  function sampleSources(){
    const st=state();if(st.files.length)return st.files.map(f=>f.data);
    const current=canUseCurrent();
    if(!current)throw Error('Importa archivos JSON o termina primero un ensayo.');
    return [current];
  }
  function computeAsync(inputs,settings){
    if(typeof Worker!=='function')return Promise.resolve().then(()=>efdd.compute(inputs,settings));
    return new Promise((resolve,reject)=>{
      let worker;
      try{worker=new Worker('src/oma/efdd-worker.js?v=20261214-efdd-parameters-v3');}
      catch(_){resolve(efdd.compute(inputs,settings));return;}
      const id=Date.now();
      worker.onmessage=event=>{
        if(event.data?.id!==id)return;
        worker.terminate();
        if(event.data.success)resolve(event.data.result);
        else reject(Error(event.data.error||'Error de cálculo EFDD.'));
      };
      worker.onerror=event=>{
        worker.terminate();
        // A browser may block workers while still permitting ordinary JS.
        // Keep the feature usable in that case, albeit with UI-thread work.
        try{resolve(efdd.compute(inputs,settings));}
        catch(error){reject(error);}
      };
      try{worker.postMessage({id,action:'compute',inputs,options:settings});}
      catch(error){worker.terminate();reject(error);}
    });
  }
  async function analyze(){
    const st=state();
    if(!Chart)throw Error('No se ha cargado Chart.js. Recarga la página con conexión.');
    text('jointOmaStatus','Calculando matrices espectrales y descomposición FDD…');
    // Allow the status update to paint before CPU-heavy FFT and eigensolver.
    await new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)));
    const inputs=sampleSources();
    const answer=await computeAsync(inputs,options());
    destroyCharts();st.analysis=answer;st.modes=[];st.selected=-1;st.pick=null;st.lastInput=inputs;
    refreshEfdd();
    renderAnalysis();
    text('jointOmaStatus','');
  }
  function branchColors(i){return ['rgba(23,107,176,1)','rgba(211,84,64,.58)','rgba(35,128,105,.32)'][i%3];}
  // Cache only live picks/modes: panning and zooming need no new MAC computation.
  const bandCache=new WeakMap();
  function activeMacBands(){
    const st=state(),result=st.analysis;
    if(!result)return [];
    const opts=activeEfddOptions(),key=JSON.stringify(opts);
    const picks=st.modes.map(mode=>({item:mode,hz:mode.selectedHz??mode.frequencyHz,branch:mode.branch-1}));
    if(st.pick)picks.push({item:st.pick,hz:st.pick.hz,branch:st.pick.branch});
    return picks.map(({item,hz,branch})=>{
      let cached=bandCache.get(item);
      if(!cached||cached.result!==result||cached.hz!==hz||cached.branch!==branch||cached.key!==key){
        cached={result,hz,branch,key,band:macBand(result,hz,branch,efdd.spectralSelection,opts)};
        bandCache.set(item,cached);
      }
      return cached.band;
    }).filter(Boolean);
  }
  function bandRect(chart,low,high){
    const area=chart.chartArea,x=chart.scales.x;
    const a=Math.max(area.left,x.getPixelForValue(low)),b=Math.min(area.right,x.getPixelForValue(high));
    if(!Number.isFinite(a)||!Number.isFinite(b)||b<=a)return null;
    return [a,area.top,b-a,area.bottom-area.top];
  }
  function highlightMacCurves(chart,bands){
    const {ctx}=chart;
    for(let branch=0;branch<Math.min(state().analysis?.rank||0,3);branch++){
      if(!chart.isDatasetVisible(branch))continue;
      const rects=bands.flatMap(band=>band.runs.filter(run=>run.branch===branch)
        .map(run=>bandRect(chart,run.low,run.high)).filter(Boolean));
      if(!rects.length)continue;
      ctx.save();ctx.beginPath();
      for(const rect of rects)ctx.rect(...rect);
      ctx.clip();ctx.beginPath();
      // Trace the actual displayed line (including any spectrum decimation),
      // so the red segment sits precisely on the singular-value curve.
      let started=false;
      for(const point of chart.getDatasetMeta(branch).data){
        if(point.skip||!Number.isFinite(point.x)||!Number.isFinite(point.y)){started=false;continue;}
        if(!started){ctx.moveTo(point.x,point.y);started=true;}
        else ctx.lineTo(point.x,point.y);
      }
      ctx.strokeStyle='#d14c45';ctx.lineWidth=2.8;ctx.lineJoin='round';ctx.lineCap='round';
      ctx.setLineDash([]);ctx.stroke();ctx.restore();
    }
  }
  const selectedPeakGuide={
    id:'selectedPeakGuide',
    beforeDatasetsDraw(chart){
      if(!chart.chartArea)return;
      const rects=activeMacBands().map(band=>bandRect(chart,band.low,band.high)).filter(Boolean);
      if(!rects.length)return;
      const {ctx}=chart;
      ctx.save();ctx.beginPath();
      for(const rect of rects)ctx.rect(...rect);
      ctx.fillStyle='rgba(23,107,176,.16)';ctx.fill();ctx.restore();
    },
    afterDraw(chart){
      if(!chart.chartArea)return;
      highlightMacCurves(chart,activeMacBands());
      const area=chart.chartArea,ctx=chart.ctx;
      const points=[...state().modes.map(mode=>({hz:mode.selectedHz??mode.frequencyHz,psd:mode.selectedPsd??mode.peakPsd})),...(state().pick?[state().pick]:[])];
      ctx.save();
      ctx.beginPath();ctx.rect(area.left,area.top,area.right-area.left,area.bottom-area.top);ctx.clip();
      for(const pick of points){
        if(!Number.isFinite(pick.hz)||!Number.isFinite(pick.psd))continue;
        const x=chart.scales.x.getPixelForValue(pick.hz);
        const y=chart.scales.y.getPixelForValue(Math.max(pick.psd,1e-22));
        if(!Number.isFinite(x)||x<area.left||x>area.right)continue;
        ctx.strokeStyle='#c9413a';ctx.lineWidth=1.5;ctx.setLineDash([5,4]);
        ctx.beginPath();ctx.moveTo(x,area.top);ctx.lineTo(x,area.bottom);ctx.stroke();
        if(!Number.isFinite(y)||y<area.top||y>area.bottom)continue;
        ctx.setLineDash([]);ctx.beginPath();ctx.arc(x,y,8,0,Math.PI*2);
        ctx.fillStyle='#d14c45';ctx.fill();ctx.lineWidth=2.5;ctx.strokeStyle='#174a7c';ctx.stroke();
      }
      ctx.restore();
    }
  };
  function scientific(value){
    const n=Number(value);
    if(!Number.isFinite(n)||n===0)return '0';
    return n.toExponential(0).replace('e+','e').replace('e-','e−');
  }
  function nearestPeak(result,hz,branch){
    const values=result.data.map(row=>Math.max(row.values[branch]||0,1e-22));
    let at=0,best=Infinity;
    for(let i=1;i<result.frequency.length;i++){
      const distance=Math.abs(result.frequency[i]-hz);
      if(distance<best){best=distance;at=i;}
    }
    const radius=Math.max(3,Math.min(60,Math.round(.35/Math.max(result.df,1e-6))));
    let peak=at,peakValue=values[at];
    for(let i=Math.max(1,at-radius);i<=Math.min(values.length-2,at+radius);i++){
      if(values[i]>=values[i-1]&&values[i]>=values[i+1]&&values[i]>peakValue){peak=i;peakValue=values[i];}
    }
    return {hz:result.frequency[peak],branch};
  }
  function plotSpectra(){
    const st=state(),result=st.analysis;
    if(!result||!Chart)return;
    const stride=Math.max(1,Math.ceil(result.data.length/1600));
    const visibleRank=Math.min(result.rank,3);
    const scaleType=$('jointOmaScale').value==='linear'?'linear':'logarithmic';
    const previous=st.charts.singular;
    const hiddenBranches=previous?Array.from({length:visibleRank},(_,j)=>!previous.isDatasetVisible(j)):[];
    if(previous){previous.$omaDispose?.();previous.destroy();}
    const series=Array.from({length:visibleRank},(_,j)=>{
      const data=[];
      for(let k=1;k<result.data.length;k+=stride){
        const last=Math.min(result.data.length,k+stride),group=Array.from({length:last-k},(_,i)=>k+i);
        let best=group[0];for(const t of group)if(result.data[t].values[j]>result.data[best].values[j])best=t;
        data.push({x:result.frequency[best],y:Math.max(result.data[best].values[j]||0,1e-22)});
      }
      return {label:'SV'+(j+1),data,borderColor:branchColors(j),hidden:!!hiddenBranches[j],
        pointRadius:0,borderWidth:j===0?2.2:1.35,showLine:true,parsing:false,tension:0};
    });
    const bounds=spectrumLimits(series,scaleType,result.fmax);
    const confirmed={label:'',data:st.modes.map(mode=>({
      x:mode.selectedHz??mode.frequencyHz,y:Math.max(mode.selectedPsd??mode.peakPsd,1e-22)
    })),showLine:false,pointRadius:5.5,pointHoverRadius:6,
      pointBorderColor:'#174a7c',pointBackgroundColor:'#d14c45',
      pointBorderWidth:2,parsing:false};
    const candidate={label:'',data:st.pick?[{x:st.pick.hz,y:Math.max(st.pick.psd,1e-22)}]:[],showLine:false,pointRadius:8,pointHoverRadius:8,
      pointBorderColor:'#174a7c',pointBackgroundColor:'#d14c45',
      pointBorderWidth:2.5,parsing:false};
    series.push(confirmed,candidate);
    st.charts.singular=new Chart($('jointOmaSingular').getContext('2d'),{
      type:'line',data:{datasets:series},plugins:[selectedPeakGuide],options:{
        responsive:true,maintainAspectRatio:false,animation:false,parsing:false,
        interaction:{mode:'nearest',intersect:false},
        plugins:{
          legend:{display:true,position:'top',labels:{filter:item=>item.datasetIndex<visibleRank}},
          tooltip:{enabled:false},
          zoom:{
            pan:{enabled:true,mode:'xy'},
            zoom:{wheel:{enabled:true},pinch:{enabled:true},mode:'xy'},
            limits:{x:{...bounds.x},y:{...bounds.y}}
          },
          selectedPeakGuide:{}
        },
        scales:{
          x:{type:'linear',...bounds.x,title:{display:true,text:'Frecuencia (Hz)'}},
          y:{
            type:scaleType,...bounds.y,
            title:{display:true,text:'Densidad espectral / valor singular (m²/s⁴/Hz)'},
            ticks:{callback:value=>scientific(value)}
          }
        },
        onClick:(ev,elements,chart)=>{ const hit=elements.find(item=>item.datasetIndex<visibleRank); if(hit)activateTick(chart,hit); },
      }
    });
    st.charts.singular.$omaSelectedPick=st.pick||null;
    st.charts.singular.$omaConfirmedPicks=st.modes.map(mode=>({hz:mode.selectedHz??mode.frequencyHz,psd:mode.selectedPsd??mode.peakPsd}));
    // En iOS el primer toque puede actualizar solo el tooltip y no disparar onClick de Chart.js.
    // Pointer-up distingue un toque de un arrastre y selecciona el tick ya en el primer gesto.
    const chart=st.charts.singular,canvas=chart.canvas;
    const listeners=[];
    const listen=(event,handler)=>{
      canvas.addEventListener(event,handler,{passive:true});
      listeners.push([event,handler]);
    };
    chart.$omaDispose=()=>{for(const [event,handler] of listeners)canvas.removeEventListener(event,handler);};
    $('jointOmaChoosePeak').disabled=!st.pick;
    let touchStart=null,ignoreCanvasClickUntil=0;
    const activateTick=(chart,element)=>{
      if(!element)return;
      const branch=element.datasetIndex;
      if(branch>=visibleRank)return;
      const parsed=chart.getDatasetMeta(branch)?.controller?.getParsed(element.index);
      const hz=Number(parsed?.x),psd=Math.max(Number(parsed?.y)||0,1e-22);
      if(!Number.isFinite(hz)||hz<=0||hz>result.fmax)return;
      st.pick={hz,psd,branch};
      updateMarkers();
      $('jointOmaChoosePeak').disabled=false;
      text('jointOmaStatus','Punto activo: '+fmt(hz,3)+' Hz · SV'+(branch+1)+'. Pulsa «Seleccionar punto» para añadirlo como modo.');
    };
    const selectAt=(clientX,clientY)=>{
      const rect=canvas.getBoundingClientRect();
      // Chart.js trabaja en píxeles CSS, igual que clientX/clientY: no se reescala por el DPI del móvil.
      const x=clientX-rect.left,y=clientY-rect.top;
      const hit=st.charts.singular.getElementsAtEventForMode({type:'click',x,y,native:{type:'click',clientX,clientY,target:canvas}},'nearest',{intersect:false,axis:'xy'},false)
        .find(item=>item.datasetIndex<visibleRank);
      activateTick(st.charts.singular,hit);
    };
    listen('pointerdown',event=>{
      touchStart={x:event.clientX,y:event.clientY,moved:false,pointerId:event.pointerId};
    });
    listen('pointermove',event=>{
      if(touchStart&&event.pointerId===touchStart.pointerId
        &&Math.hypot(event.clientX-touchStart.x,event.clientY-touchStart.y)>10)touchStart.moved=true;
    });
    listen('pointerup',event=>{
      const start=touchStart;touchStart=null;
      if(!start||start.pointerId!==event.pointerId)return;
      if(start.moved||Math.hypot(event.clientX-start.x,event.clientY-start.y)>10){
        ignoreCanvasClickUntil=Date.now()+500;return;
      }
      selectAt(event.clientX,event.clientY);
      // Evita que el click sintético posterior de iOS duplique la selección.
      ignoreCanvasClickUntil=Date.now()+500;
    });
    // Respaldo para navegadores que entregan click sin eventos pointer completos.
    listen('click',event=>{
      if(Date.now()<ignoreCanvasClickUntil)return;
      selectAt(event.clientX,event.clientY);
    });
  }
  function showWarnings(){
    const result=state().analysis;
    const warning=$('jointOmaWarnings');
    const multiSetup=result?.kind==='reference';
    warning.classList.toggle('is-multisetup',multiSetup);
    warning.textContent=multiSetup?'OMA Multisetup: la matriz de espectros no es simultánea.':(result?.warnings?.join(' ')||'');
  }
  function renderAnalysis(){
    const st=state(),r=st.analysis;
    if(!r){clearResults();return;}
    text('jointOmaWindowSeconds',fmt(r.windowSeconds[0],2));
    text('jointOmaResolutionValue',fmt(r.df,3));
    $('jointOmaMetrics').hidden=false;
    $('jointOmaPeakInstruction').hidden=false;
    showWarnings();plotSpectra();renderModes();
    $('jointOmaExportJSON').disabled=false;
    $('jointOmaExportCSV').disabled=false;
  }
  function estimateSelectedMode(r,hz,branch,selectedPsd,opts){
    const mode=efdd.estimate(r,hz,Math.min(branch,Math.max(0,r.rank-1)),opts);
    mode.selectedHz=hz;
    mode.selectedPsd=selectedPsd;
    return mode;
  }
  function refreshEfdd(){
    clearTimeout(efddInputTimer);efddInputTimer=null;
    const st=state(),opts=efddOptions();
    const fields=['jointOmaMac','jointOmaLevel','jointOmaBandMin','jointOmaBandMax'];
    if(fields.some(id=>$(id).validity?.badInput))return;
    if(!Number.isFinite(opts.macThreshold)||opts.macThreshold<.4||opts.macThreshold>.99||
       !Number.isFinite(opts.levelThreshold)||opts.levelThreshold<0||opts.levelThreshold>1){
      text('jointOmaEfddStatus','El MAC mínimo debe estar entre 0,4 y 0,99 y la potencia relativa mínima entre 0 y 1.');
      return;
    }
    if((opts.bandMin!==null&&(!Number.isFinite(opts.bandMin)||opts.bandMin<0))||
       (opts.bandMax!==null&&(!Number.isFinite(opts.bandMax)||opts.bandMax<0))||
       (opts.bandMin!==null&&opts.bandMax!==null&&opts.bandMin>=opts.bandMax)){
      text('jointOmaEfddStatus','Banda manual incorrecta.');
      return;
    }
    text('jointOmaEfddStatus','');
    if(JSON.stringify(opts)===JSON.stringify(appliedEfddOptions))return;
    if(!st.analysis){appliedEfddOptions=opts;return;}
    const modes=st.modes.map(mode=>estimateSelectedMode(st.analysis,
      mode.selectedHz??mode.frequencyHz,mode.branch-1,mode.selectedPsd,opts));
    st.modes=modes;
    appliedEfddOptions=opts;
    updateMarkers();
    if(modes.length)renderModes();
    text('jointOmaStatus','');
  }
  function addPeak(hz,branch=0,selectedPsd=null){
    const st=state(),r=st.analysis;
    if(!r)throw Error('Calcula primero el FDD.');
    if(!Number.isFinite(hz))throw Error('Toca un pico del espectro.');
    if(st.modes.length>=16)throw Error('Máximo 16 picos. Elimina uno antes de añadir otro.');
    refreshEfdd();
    const mode=estimateSelectedMode(r,hz,branch,selectedPsd,activeEfddOptions());
    const duplicate=st.modes.findIndex(m=>m.branch===mode.branch&&Math.abs(m.frequencyHz-hz)<.5*r.df);
    if(duplicate>=0){
      st.modes[duplicate]=mode;st.selected=duplicate;
    }else{st.modes.push(mode);st.selected=st.modes.length-1;}
    st.modes.sort((a,b)=>a.frequencyHz-b.frequencyHz);
    st.selected=st.modes.indexOf(mode);
    text('jointOmaStatus','Modo '+(st.selected+1)+' añadido: '+fmt(mode.frequencyHz)+
      ' Hz · SV'+mode.branch+' · banda '+fmt(mode.bandHz[0])+'–'+fmt(mode.bandHz[1])+' Hz.');
    updateMarkers();renderModes();
  }
  function updateMarkers(){
    const st=state(),chart=st.charts.singular;
    if(!chart||!st.analysis)return;
    const index=Math.min(st.analysis.rank,3);
    chart.data.datasets[index].data=st.modes.map(mode=>({
      x:mode.selectedHz??mode.frequencyHz,y:Math.max(mode.selectedPsd??mode.peakPsd,1e-22)
    }));
    chart.data.datasets[index+1].data=st.pick?[{x:st.pick.hz,y:Math.max(st.pick.psd,1e-22)}]:[];
    // Estado propio de la gráfica: sobrevive a los redibujados internos de pan y zoom.
    chart.$omaSelectedPick=st.pick||null;
    chart.$omaConfirmedPicks=st.modes.map(mode=>({hz:mode.selectedHz??mode.frequencyHz,psd:mode.selectedPsd??mode.peakPsd}));
    $('jointOmaChoosePeak').disabled=!st.pick;
    chart.update('none'); // preserve the interactive zoom and pan
  }
  function choosePeak(){
    const pick=state().pick;
    if(!pick)throw Error('Toca primero un punto del espectro.');
    addPeak(pick.hz,pick.branch,pick.psd);
    state().pick=null;
    $('jointOmaChoosePeak').disabled=true;
    updateMarkers();
  }
  function renderModes(){
    const st=state(),holder=$('jointOmaModeList');
    holder.replaceChildren();
    if(!st.modes.length){
      text('jointOmaEmpty','Toca un punto del espectro y después pulsa «Seleccionar punto».');
      $('jointOmaEmpty').hidden=false;
      $('jointOmaModeDetail').hidden=true;
      return;
    }
    $('jointOmaEmpty').hidden=true;
    st.modes.forEach((mode,i)=>{
      const card=document.createElement('div');card.className='joint-oma-mode-card'+(i===st.selected?' is-selected':'');
      const label=document.createElement('button');label.type='button';label.className='joint-secondary';
      label.textContent='Modo '+(i+1)+' · '+fmt(mode.frequencyHz,3)+' Hz · ζ '+(mode.dampingPct===null?'no fiable':fmt(mode.dampingPct,2)+' %');
      label.setAttribute('aria-pressed',String(i===st.selected));
      label.onclick=()=>{st.selected=i;renderModes();};
      const remove=document.createElement('button');remove.className='joint-secondary';remove.type='button';remove.textContent='Eliminar';
      remove.setAttribute('aria-label','Eliminar pico '+(i+1));
      remove.onclick=()=>{
        st.modes.splice(i,1);st.selected=st.modes.length?Math.min(i,st.modes.length-1):-1;
        updateMarkers();renderModes();
      };
      card.append(label,remove);holder.append(card);
    });
    renderModeDetail(st.modes[st.selected]);
  }
  function destroyDetailCharts(){
    for(const key of ['decay','shape']){
      state().charts[key]?.destroy?.();delete state().charts[key];
    }
  }
  function renderShapeMap(points,result,view={component:'re',az:-.7,el:.8,zoom:1,showNames:false,preset:null}){
    const target=$('jointOmaShapeMap');target.replaceChildren();
    let stopCamera=()=>{};
    const componentLabel=document.createElement('label');
    componentLabel.className='joint-oma-shape-component';
    const componentTitle=document.createElement('span');componentTitle.textContent='Componente modal';
    const componentSelect=document.createElement('select');componentSelect.id='jointOmaShapeComponent';
    for(const [value,title] of [['re','Parte real'],['im','Parte imaginaria']]){
      const option=document.createElement('option');option.value=value;option.textContent=title;
      componentSelect.append(option);
    }
    componentSelect.value=view.component;
    componentSelect.onchange=()=>{stopCamera();view.component=componentSelect.value;renderShapeMap(points,result,view);};
    componentLabel.append(componentTitle,componentSelect);target.append(componentLabel);
    const help=document.createElement('p');help.className='joint-help';
    const plan=state().files[0]?.data?.plan||s.plan;
    const known=modalComponentPoints(points,view.component);
    for(const p of (plan?.points||[]))if(p.kind==='support'&&Number.isFinite(p.x)&&Number.isFinite(p.y))known.push({x:p.x,y:p.y,z:0,id:p.id,support:true});
    const unique=[];
    for(const p of known){const q=unique.find(v=>Math.hypot(v.x-p.x,v.y-p.y)<1e-8);if(q){if(Math.abs(q.z-p.z)>1e-8){help.textContent='Hay puntos coincidentes con valores modales distintos: no se puede interpolar.';target.append(help);return;}}else unique.push(p);}
    if(unique.length<3){help.textContent='Se necesitan al menos tres posiciones conocidas para representar la superficie modal.';target.append(help);return;}
    const kernel=r=>r<1e-12?0:r*r*(Math.log(r)-1);
    const n=unique.length,scale=Math.max(Number(result.planLength)||1,Number(result.planWidth)||1);
    const matrix=unique.map(p=>[...unique.map(q=>kernel(Math.hypot(p.x-q.x,p.y-q.y)/scale)),p.z]);
    for(let k=0;k<n;k++){let pivot=k;for(let j=k+1;j<n;j++)if(Math.abs(matrix[j][k])>Math.abs(matrix[pivot][k]))pivot=j;
      if(Math.abs(matrix[pivot][k])<1e-13){help.textContent='La geometría de los puntos no permite calcular una superficie biharmónica estable.';target.append(help);return;}
      [matrix[k],matrix[pivot]]=[matrix[pivot],matrix[k]];const d=matrix[k][k];for(let j=k;j<=n;j++)matrix[k][j]/=d;
      for(let row=0;row<n;row++)if(row!==k){const a=matrix[row][k];for(let j=k;j<=n;j++)matrix[row][j]-=a*matrix[k][j];}
    }
    const coefficients=matrix.map(row=>row[n]);
    const interpolate=(x,y)=>unique.reduce((v,p,j)=>v+coefficients[j]*kernel(Math.hypot(x-p.x,y-p.y)/scale),0);
    const L=Number(result.planLength)||Math.max(...unique.map(p=>p.x)),W=Number(result.planWidth)||Math.max(...unique.map(p=>p.y));
    if(!(L>0&&W>0)){help.textContent='Las dimensiones del plano no son válidas.';target.append(help);return;}
    const nx=36,ny=18,grid=[];
    // Limit only the displayed interpolated surface to the fixed unit range.
    // Measured complex modal coordinates and the results table are unchanged.
    for(let j=0;j<=ny;j++){const row=[];for(let k=0;k<=nx;k++){const x=L*k/nx,y=W*j/ny,z=clamp(interpolate(x,y),-1,1);row.push({x,y,z});}grid.push(row);}
    const canvas=document.createElement('canvas');canvas.width=960;canvas.height=540;
    canvas.style.cssText='display:block;width:100%;height:auto;touch-action:none;cursor:grab;background:#f7fafc;border-radius:10px';
    canvas.setAttribute('aria-label','Superficie modal 3D interactiva. Arrastra para girar.');
    target.append(canvas);
    const controls=document.createElement('div');controls.className='joint-oma-shape-controls';
    const views=document.createElement('div');views.className='joint-oma-shape-views';
    const makeButton=(label,holder=controls)=>{const b=document.createElement('button');b.type='button';b.className='joint-secondary';b.textContent=label;holder.append(b);return b;};
    const zoomOut=makeButton('−'),zoomIn=makeButton('+'),labels=makeButton(view.showNames?'Ocultar nombres':'Mostrar nombres');
    labels.setAttribute('aria-pressed',String(view.showNames));zoomOut.setAttribute('aria-label','Alejar');zoomIn.setAttribute('aria-label','Acercar');
    const presets=[['plan','Planta',0,Math.PI/2],['elevation','Alzado',0,0],['profile','Perfil',-Math.PI/2,0]];
    const viewButtons=presets.map(([key,label,az,el])=>{
      const button=makeButton(label,views);
      button.onclick=()=>animateCamera({preset:key,az,el});
      return {key,button};
    });
    const syncViewButtons=()=>{for(const {key,button} of viewButtons)button.setAttribute('aria-pressed',String(view.preset===key));};
    syncViewButtons();
    target.append(controls,views);help.textContent='Arrastra para girar · Pellizca para zoom · Azul: negativo · Blanco: cero · Rojo: positivo.';target.append(help);
    const ctx=canvas.getContext('2d');
    const project=p=>modalProjection(p,L,W,view);
    const color=z=>{let t=Math.max(-1,Math.min(1,z)),a=Math.abs(t);return t<0?'rgb('+Math.round(255-205*a)+','+Math.round(255-120*a)+',255)':'rgb(255,'+Math.round(255-190*a)+','+Math.round(255-190*a)+')';};
    const draw=()=>{ctx.clearRect(0,0,960,540);const faces=[];
      for(let j=0;j<ny;j++)for(let k=0;k<nx;k++){const p=[grid[j][k],grid[j][k+1],grid[j+1][k+1],grid[j+1][k]],v=p.map(project);faces.push({v,z:p.reduce((a,q)=>a+q.z,0)/4,d:v.reduce((a,q)=>a+q.depth,0)/4});}
      faces.sort((a,b)=>a.d-b.d);for(const f of faces){ctx.beginPath();f.v.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();ctx.fillStyle=color(f.z);ctx.fill();ctx.strokeStyle='rgba(110,125,140,.18)';ctx.lineWidth=.5;ctx.stroke();}
      const cssWidth=canvas.getBoundingClientRect().width||canvas.width;
      const labelSize=Math.max(10,12*view.zoom)*canvas.width/cssWidth;
      const labelOffset=Math.max(9,labelSize*.32);
      for(const p of unique){const v=project(p);ctx.beginPath();ctx.arc(v.x,v.y,p.support?5:6,0,2*Math.PI);ctx.fillStyle=color(p.z);ctx.fill();ctx.strokeStyle='#263b50';ctx.lineWidth=2;ctx.stroke();
        if(view.showNames&&p.id!=null){const label=String(p.name||p.id);ctx.font='bold '+labelSize+'px sans-serif';ctx.lineWidth=Math.max(3,labelSize*.15);ctx.strokeStyle='#fff';ctx.strokeText(label,v.x+labelOffset,v.y-labelOffset);ctx.fillStyle='#183b58';ctx.fillText(label,v.x+labelOffset,v.y-labelOffset);}}
    };
    let cameraFrame=null;
    stopCamera=()=>{
      if(cameraFrame!==null)cancelAnimationFrame(cameraFrame);
      cameraFrame=null;
    };
    function animateCamera(destination){
      stopCamera();
      const from={az:view.az,el:view.el};
      let started=null;
      const frame=now=>{
        cameraFrame=null;
        if(!canvas.isConnected)return;
        if(started===null)started=now;
        const progress=Math.min(1,(now-started)/420);
        Object.assign(view,modalCameraStep(from,destination,progress));
        syncViewButtons();draw();
        if(progress<1)cameraFrame=requestAnimationFrame(frame);
      };
      cameraFrame=requestAnimationFrame(frame);
    }
    const setZoom=value=>{view.zoom=Math.max(.35,Math.min(5,value));draw();};
    zoomIn.onclick=()=>setZoom(view.zoom*1.25);zoomOut.onclick=()=>setZoom(view.zoom/1.25);
    labels.onclick=()=>{view.showNames=!view.showNames;labels.textContent=view.showNames?'Ocultar nombres':'Mostrar nombres';labels.setAttribute('aria-pressed',String(view.showNames));draw();};
    canvas.addEventListener('wheel',e=>{e.preventDefault();setZoom(view.zoom*Math.exp(-e.deltaY*.001));},{passive:false});
    const pointers=new Map();let lastDistance=null;
    canvas.addEventListener('pointerdown',e=>{stopCamera();pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});lastDistance=null;canvas.setPointerCapture(e.pointerId);});
    canvas.addEventListener('pointermove',e=>{if(!pointers.has(e.pointerId))return;const previous=pointers.get(e.pointerId);pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
      if(pointers.size===1){
        const dx=e.clientX-previous.x,dy=e.clientY-previous.y;
        if(!dx&&!dy)return;
        view.preset=null;view.az+=dx*.01;view.el=Math.max(0,Math.min(Math.PI/2,view.el+dy*.01));syncViewButtons();draw();
      }
      else if(pointers.size===2){const [a,b]=[...pointers.values()];const distance=Math.hypot(a.x-b.x,a.y-b.y);if(lastDistance>0)setZoom(view.zoom*distance/lastDistance);lastDistance=distance;}
    });
    const release=e=>{pointers.delete(e.pointerId);lastDistance=null;};
    canvas.addEventListener('pointerup',release);canvas.addEventListener('pointercancel',release);canvas.addEventListener('lostpointercapture',release);draw();
  }
  function renderModeDetail(mode){
    destroyDetailCharts();
    const section=$('jointOmaModeDetail');
    section.hidden=!mode;if(!mode)return;
    text('jointOmaPeakHz',fmt(mode.frequencyHz,3));
    text('jointOmaNaturalHz',fmt(mode.naturalFrequencyHz,3));
    text('jointOmaDampingPct',fmt(mode.dampingPct,2));
    text('jointOmaFitR2',fmt(mode.r2,3));
    const band=mode.bandHz;
    text('jointOmaBandHz',band?.every(Number.isFinite)&&band.length===2?fmt(band[0],3)+' – '+fmt(band[1],3):'—');
    const visibleWarnings=mode.warnings.filter(w=>w!=='Campana espectral muy estrecha: amortiguamiento sensible a la resolución.'&&w!=='Forma compleja con componente imaginaria significativa: revisa sincronización y separación modal.');
    text('jointOmaModeWarning',visibleWarnings.join(' '));
    $('jointOmaModeWarning').hidden=!visibleWarnings.length;
    const lines=mode.correlation.map(x=>({x:x.t,y:x.r}));
    const upper=mode.correlation.filter(x=>x.envelope!=null).map(x=>({x:x.t,y:x.envelope}));
    const lower=mode.correlation.filter(x=>x.envelope!=null).map(x=>({x:x.t,y:-x.envelope}));
    const positiveColor='#d14c45',negativeColor='#e58a2b';
    const markers=decayPeakMarkers(mode);
    const decayPresentation={
      id:'omaDecayPresentation',
      beforeLayout(chart){
        const legend=chart.legend;
        if(!legend||legend.$omaExtraSpace)return;
        const fit=legend.fit;
        legend.fit=function(){fit.call(this);if(this.options.display)this.height+=14;};
        legend.$omaExtraSpace=true;
      },
      afterDatasetsDraw(chart){
        const {ctx,chartArea:area,scales}=chart;
        if(!area)return;
        ctx.save();ctx.beginPath();
        ctx.rect(area.left,area.top,area.right-area.left,area.bottom-area.top);ctx.clip();
        for(const [index,points,color] of [[1,markers.positive,positiveColor],[2,markers.negative,negativeColor]]){
          if(!chart.isDatasetVisible(index))continue;
          ctx.fillStyle=color;ctx.strokeStyle=color;ctx.lineWidth=1;
          for(const p of points){
            const x=scales.x.getPixelForValue(p.x),y=scales.y.getPixelForValue(p.y);
            if(!Number.isFinite(x)||!Number.isFinite(y))continue;
            ctx.beginPath();ctx.arc(x,y,3.8,0,Math.PI*2);ctx.fill();
          }
        }
        ctx.restore();
      }
    };
    if(Chart)state().charts.decay=new Chart($('jointOmaDecay').getContext('2d'),{
      type:'line',data:{datasets:[
        {label:'Correlación',data:lines,borderColor:'#176bb0',pointRadius:0,borderWidth:1.7,parsing:false},
        {label:'Env +',data:upper,borderColor:positiveColor,pointRadius:0,borderDash:[6,4],parsing:false},
        {label:'Env -',data:lower,borderColor:negativeColor,pointRadius:0,borderDash:[6,4],parsing:false}
      ]},plugins:[decayPresentation],options:{responsive:true,maintainAspectRatio:false,animation:false,parsing:false,
        plugins:{legend:{position:'top',labels:{boxWidth:16,boxHeight:10,padding:6,font:{size:11}}}},
        scales:{x:{type:'linear',title:{display:true,text:'Retardo (s)'}},
          y:{title:{display:true,text:'Autocorrelación normalizada'}}}}});
    const table=$('jointOmaModalTables');table.replaceChildren();
    const modeShape=mode.shape;
    $('jointOmaShapePanel').hidden=!modeShape;
    $('jointOmaShapeMap').replaceChildren();
    $('jointOmaDemoCompare').hidden=true;
    if(!modeShape)return;
    const demoModes=state().files.length===1?state().files[0].data.simulation?.modes:null;
    const expected=demoModes?.find(m=>Math.abs(m.frequencyHz-mode.frequencyHz)<.65)||null;
    const truth=new Map((expected?.signedShape||[]).map(p=>[p.id,p.value]));
    const dot=modeShape.points.reduce((sum,p)=>sum+(truth.get(p.id)||0)*p.re,0);
    const sign=dot>=0?1:-1;
    if(expected){
      const target=modeShape.points.map(p=>({re:truth.get(p.id)||0,im:0}));
      const measured=modeShape.points.map(p=>({re:p.re,im:p.im}));
      const m=efdd.mac(target,measured);
      $('jointOmaDemoCompare').hidden=false;
      text('jointOmaDemoCompare','VALIDACIÓN SINTÉTICA · '+expected.name+
        ' · frecuencia teórica '+fmt(expected.frequencyHz,2)+' Hz · frecuencia estimada '+
        fmt(mode.frequencyHz,3)+' Hz · MAC respecto a la forma teórica '+fmt(m,5)+
        ' (1 es coincidencia perfecta).');
    }
    renderShapeMap(modeShape.points,state().analysis);
    text('jointOmaShapeQuality','Componentes en fase: '+fmt(modeShape.realness*100,1)+
      ' %. Referencia de fase: amplitud dominante o punto maestro.');
    const points=modeShape.points;
    const tableEl=document.createElement('table');
    const head=document.createElement('thead');const tr=document.createElement('tr');
    const headers=['Punto','X (m)','Y (m)','Re φ','Im φ','|φ|'];
    if(expected)headers.push('φ teórica');
    for(const cell of headers){
      const th=document.createElement('th');th.textContent=cell;tr.append(th);
    }
    head.append(tr);tableEl.append(head);
    const body=document.createElement('tbody');
    for(const p of points){
      const row=document.createElement('tr');
      const values=[p.id,fmt(p.x,2),fmt(p.y,2),fmt(p.re,3),
        fmt(p.im,3),fmt(p.amplitude,3)];
      if(expected)values.push(fmt(sign*(truth.get(p.id)||0),3));
      for(const value of values){
        const td=document.createElement('td');td.textContent=value;row.append(td);
      }
      body.append(row);
    }
    tableEl.append(body);table.append(tableEl);
  }
  function exportJSON(){
    const st=state(),r=st.analysis;if(!r)throw Error('No hay análisis OMA que exportar.');
    download('VWOMA_EFDD_'+r.axis+'_'+Date.now()+'.json',{
      schema:'vwoma-oma-efdd-v1',
      method:(r.windowType==='hann'?'Hann':'Rectangular')+'-Welch CPSD (no zero-padding), FDD eigenvectors, MAC band, EFDD autocorrelation log decrement',
      created:new Date().toISOString(),
      axis:r.axis,kind:r.kind,sourceCount:r.sourceCount,fs:r.fs,df:r.df,
      nfft:r.nfft,windows:r.segments,windowSeconds:r.windowSeconds,
      windowType:r.windowType,requestedWindowCount:r.windows,
      overlapPct:r.overlapPct,effectiveOverlapPct:r.effectiveOverlapPct,zeroPadding:false,
      channels:r.channels,reference:r.reference,warnings:r.warnings,
      simulation:st.files.length===1?st.files[0].data.simulation||null:null,
      spectralData:r.frequency.map((frequency,i)=>({frequencyHz:frequency,singularValues:r.data[i].values})),
      selectedPeaks:st.modes
    });
  }
  function exportCSV(){
    const st=state(),r=st.analysis;if(!r)throw Error('No hay análisis que exportar.');
    const quote=value=>'"'+String(value??'').replace(/"/g,'""')+'"';
    const rows=[['mode','peak_hz','frequency_natural_hz','damping_pct','r_squared',
      'band_low_hz','band_high_hz','point','x_m','y_m','real_phi','imag_phi','abs_phi'].join(',')];
    st.modes.forEach((m,index)=>{
      const points=m.shape?.points?.length?m.shape.points:[null];
      points.forEach(p=>rows.push([
        index+1,m.frequencyHz,m.naturalFrequencyHz,m.dampingPct,m.r2,m.bandHz[0],m.bandHz[1],
        p?.id,p?.x,p?.y,p?.re,p?.im,p?.amplitude
      ].map(quote).join(',')));
    });
    download('VWOMA_EFDD_modos.csv','\uFEFF'+rows.join('\n'),'text/csv;charset=utf-8');
  }
  function resetZoom(){
    state().charts.singular?.resetZoom?.('none');
  }
  function renderOMA(){
    const st=state();renderFileList();
    if(st.analysis){
      if(!st.charts.singular)renderAnalysis();
      else{for(const chart of Object.values(st.charts))chart?.resize?.();}
    }else{
      text('jointOmaStatus','');
      $('jointOmaModeDetail').hidden=true;
    }
  }
  function bindEvents(guard){
    const localGuard=fn=>guard(async(...args)=>{
      try{return await fn(...args)}
      catch(e){text('jointOmaStatus',e?.message||String(e));throw e}
    });
    $('jointOmaFiles').onchange=localGuard(async e=>{
      await importFiles(e.target.files);e.target.value='';
    });
    $('jointOmaAnalyze').onclick=localGuard(analyze);
    $('jointOmaChoosePeak').onclick=localGuard(choosePeak);
    $('jointOmaReset').onclick=localGuard(resetZoom);
    $('jointOmaScale').onchange=localGuard(()=>{if(state().analysis)plotSpectra();});
    const refresh=localGuard(refreshEfdd);
    for(const id of ['jointOmaMac','jointOmaLevel','jointOmaBandMin','jointOmaBandMax']){
      const field=$(id);
      field.oninput=()=>{
        clearTimeout(efddInputTimer);
        efddInputTimer=setTimeout(refresh,150);
      };
      field.onchange=()=>{
        if(id==='jointOmaMac'&&field.value!==''&&!field.validity?.badInput&&Number.isFinite(Number(field.value)))
          field.value=String(clamp(Number(field.value),.4,.99));
        return refresh();
      };
    }
    $('jointOmaExportJSON').onclick=localGuard(exportJSON);
    $('jointOmaExportCSV').onclick=localGuard(exportCSV);
  }
  return Object.freeze({renderOMA,bindEvents,importFiles,chooseCurrent,loadCampaign,loadDemo,
    analyze,addPeak,exportJSON,exportCSV,normalize,renderModes});
}
const api=Object.freeze({createController,spectrumLimits,macBand,decayPeakMarkers,modalComponentPoints,modalProjection,modalCameraStep});
if(typeof module==='object'&&module.exports)module.exports=api;
else root.VWOMAEFDDUI=api;
})(globalThis);