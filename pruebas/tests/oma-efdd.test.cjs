'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const EFDD=require('../src/oma/efdd-core.js');
const S=require('../src/signal/spectra.js');

test('descomposición hermítica compleja preserva los signos y fase modal',()=>{
  const v=[{re:0.6,im:0},{re:.4,im:.5},{re:-.3,im:.1}];
  const ar=[],ai=[];
  for(let i=0;i<v.length;i++)for(let j=0;j<v.length;j++){
    ar.push(v[i].re*v[j].re+v[i].im*v[j].im);
    ai.push(v[i].im*v[j].re-v[i].re*v[j].im);
  }
  const result=EFDD.eigen(ar,ai,v.length,3);
  assert.ok(result.values[0]>.6);
  assert.ok(result.values[1]<1e-8);
  assert.ok(EFDD.mac(v,result.vectors[0])>.999999);
});

function scenario(){
  const fs=60,n=4800,dt=1000/fs;
  const plan={length:30,width:3,points:[
    {id:'P1',name:'P1',x:3,y:1,axis:'z'},
    {id:'P2',name:'P2',x:12,y:1,axis:'z'},
    {id:'P3',name:'P3',x:23,y:1,axis:'z'}
  ]};
  let seed=77459;
  const random=()=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/2**32-.5;};
  function oscillator(f,z){
    const r=Math.exp(-2*Math.PI*f*z/fs),a=2*r*Math.cos(2*Math.PI*f/fs),b=-r*r;
    const values=[],state=[0,0];
    for(let i=0;i<n;i++){
      const next=a*state[0]+b*state[1]+random()*.3;
      values.push(next);state[1]=state[0];state[0]=next;
    }
    return values;
  }
  const modes=[oscillator(2.38,.022),oscillator(5.31,.03)];
  const record=(id,point,weights,processed=false)=>({
    device:{id,role:id==='host'?'host':'guest',name:id,point,
      calibration:{map:{z:{raw:2,sign:1}}}},
    samples:Array.from({length:n},(_,i)=>{
      const t=i*dt,z=weights[0]*modes[0][i]+weights[1]*modes[1][i];
      return processed?{masterTimeMs:t,z}:{
        masterTimeMs:t,raw:[i,t,t,0,0,z,dt,t,t]
      };
    })
  });
  const a=record('host',plan.points[0],[1,.2]),b=record('B',plan.points[1],[-.6,1]),
    c=record('C',plan.points[2],[.8,-.4]),processed=record('host',plan.points[0],[1,.2],true);
  const make=(records,reference=null)=>({
    schema:'pasarelas-upm-joint-export-v1',session:'sample-test',plan,
    setup:{index:1,masterPointId:reference},
    windowMasterMs:{start:0,end:(n-1)*dt},records
  });
  return {make,a,b,c,processed};
}
test('FDD simultáneo identifica frecuencias y forma modal (incluido signo relativo)',()=>{
  const x=scenario();
  const fdd=EFDD.compute([x.make([x.a,x.b,x.c])],{axis:'z',windows:5,overlapPct:50,windowType:'hann',maxHz:9});
  assert.equal(fdd.kind,'simultaneous');
  assert.equal(fdd.rank,3);
  assert.equal(fdd.segments[0],5);
  assert.equal(fdd.nfft,1600); // 4800 samples, five 50%-overlapping windows
  assert.equal(fdd.zeroPadding,false);
  assert.equal(fdd.windowType,'hann');
  assert.ok(Math.abs(fdd.df-fdd.fs/fdd.nfft)<1e-12);
  const first=EFDD.estimate(fdd,2.38,0,{macThreshold:.8});
  assert.ok(Math.abs(first.frequencyHz-2.38)<.1);
  assert.ok(first.shape.realness>.9);
  assert.equal(first.shape.points.length,3);
  assert.ok(first.shape.points[0].re>0);
  assert.ok(first.shape.points[1].re<0);
  assert.ok(first.shape.points[2].re>0);
  assert.ok(first.dampingPct>0&&first.dampingPct<8);
  assert.ok(first.r2>.65);
  const second=EFDD.estimate(fdd,5.31,0,{macThreshold:.8});
  assert.ok(Math.abs(second.frequencyHz-5.31)<.15);
  assert.ok(second.bandHz[1]>second.bandHz[0]);
});
test('Welch permite Hann y rectangular, con solapamiento real y sin zero-padding',()=>{
  const x=scenario(),input=x.make([x.a,x.b]);
  const rectangular=EFDD.compute([input],{
    axis:'z',maxHz:9,windows:5,overlapPct:50,windowType:'rectangular'
  });
  const hann=EFDD.compute([input],{
    axis:'z',maxHz:9,windows:5,overlapPct:50,windowType:'hann'
  });
  assert.equal(rectangular.nfft,1600);
  assert.equal(rectangular.zeroPadding,false);
  assert.equal(rectangular.windowType,'rectangular');
  assert.equal(rectangular.windows,5);
  assert.equal(rectangular.segments[0],5);
  assert.ok(Math.abs(rectangular.effectiveOverlapPct-50)<.1);
  assert.ok(Math.abs(rectangular.df-rectangular.fs/1600)<1e-10);
  assert.ok(Math.abs(rectangular.windowSeconds[0]-1600/rectangular.fs)<1e-10);
  assert.equal(hann.nfft,rectangular.nfft);
  assert.equal(hann.windowType,'hann');
  // The chosen taper must change the actual spectrum, not just its label.
  const k=Math.round(2.38/rectangular.df);
  assert.ok(Math.abs(rectangular.data[k].values[0]-hann.data[k].values[0])>1e-3);
});
test('Welch sin solapamiento obtiene segmentos exactos y rechaza opciones inválidas',()=>{
  const x=scenario(),input=x.make([x.a]);
  const result=EFDD.compute([input],{
    axis:'z',maxHz:12,windows:5,overlapPct:0,windowType:'rectangular'
  });
  assert.equal(result.nfft,960);
  assert.equal(result.segments[0],5);
  assert.equal(result.effectiveOverlapPct,0);
  assert.ok(Math.abs(result.df-result.fs/result.nfft)<1e-12);
  for(const options of [
    {windows:0},{windows:31},{windows:3.5},{overlapPct:-1},
    {overlapPct:96},{windowType:'unknown'}
  ])assert.throws(()=>EFDD.compute([input],options));
});
test('FFT sin relleno conserva la potencia de una senoide en un periodo exacto',()=>{
  const fs=50,N=600,f=6,point={id:'P1',name:'P1',x:1,y:0};
  const data={plan:{length:5,width:2,points:[point]},
    windowMasterMs:{start:0,end:(N-1)*1000/fs},
    records:[{device:{id:'A',point},
      samples:Array.from({length:N},(_,i)=>({masterTimeMs:i*1000/fs,z:Math.sin(2*Math.PI*f*i/fs)}))}]};
  const result=EFDD.compute([data],{axis:'z',maxHz:15,windows:1,overlapPct:0,windowType:'rectangular'});
  assert.equal(result.nfft,N);
  assert.equal(result.segments[0],1);
  assert.equal(result.zeroPadding,false);
  assert.ok(Math.abs(result.df-fs/N)<1e-10);
  // Linear detrending changes a sine wave's energy slightly.
  assert.ok(Math.abs(result.data[72].values[0]-N/(2*fs))<.003);
  assert.ok(result.data[70].values[0]<1e-5);
  assert.ok(result.data[74].values[0]<1e-5);
});
test('EFDD con referencia fija une varios setups mediante relaciones espectrales',()=>{
  const x=scenario();
  const fdd=EFDD.compute([x.make([x.a,x.b],'P1'),x.make([x.a,x.c],'P1')],{
    axis:'z',maxHz:8
  });
  assert.equal(fdd.kind,'reference');assert.equal(fdd.reference,'P1');
  const result=EFDD.estimate(fdd,2.38,0);
  assert.equal(result.shape.points.length,3);
  assert.ok(result.shape.points[1].re<0);
  assert.ok(result.shape.points[2].re>0);
  assert.match(fdd.warnings.join(' '),/aproximada/);
});
test('un acelerómetro itinerante nunca presenta formas espaciales sin referencia',()=>{
  const x=scenario();
  const fdd=EFDD.compute([x.make([x.a]),x.make([x.b]),x.make([x.c])],{axis:'z',maxHz:8});
  assert.equal(fdd.kind,'independent');
  const modal=EFDD.estimate(fdd,2.38,0);
  assert.equal(modal.shape,null);
  assert.match(fdd.warnings.join(' '),/No se estiman fases ni formas modales/);
  const solo=EFDD.compute([x.make([x.a])],{axis:'z',maxHz:8});
  assert.equal(solo.kind,'single');
  assert.equal(EFDD.estimate(solo,2.38,0).shape,null);
});
test('se aceptan archivos JSON procesados además de registros brutos',()=>{
  const x=scenario(),fdd=EFDD.compute([x.make([x.processed])],{axis:'z',maxHz:9});
  assert.equal(fdd.kind,'single');
  assert.ok(Math.abs(EFDD.estimate(fdd,2.38,0).frequencyHz-2.38)<.12);
});
test('los argumentos físicos inválidos y archivos incoherentes se rechazan',()=>{
  const x=scenario();
  assert.throws(()=>EFDD.compute([]),/Selecciona/);
  assert.throws(()=>EFDD.compute([x.make([x.a,x.a])]),/duplicados/);
  const fdd=EFDD.compute([x.make([x.a,x.b])],{axis:'z'});
  assert.throws(()=>EFDD.estimate(fdd,0,0),/Elige un pico/);
  assert.throws(()=>EFDD.estimate(fdd,2.3,0,{bandMin:5,bandMax:1}),/Banda manual/);
});
test('OMA muestra tres tarjetas independientes sin contenedor blanco exterior',()=>{
  const root=path.resolve(__dirname,'..');
  const read=p=>fs.readFileSync(path.join(root,p),'utf8');
  const html=read('index.html'),style=read('style.css');
  const nav=read('src/joint/tab-navigation.js');
  assert.match(html,/<h4>1\. Seleccionar datos<\/h4>/);
  assert.match(html,/<h4>2\. Calcular FDD<\/h4>/);
  assert.match(nav,/classList\.toggle\('joint-oma-active',name==='OMA'\)/);
  assert.match(style,/#jointApp\.joint-oma-active\s*\{/);
  assert.match(style,/#jointApp\.joint-oma-active\s*>\s*#jointWorkspace\s*\{/);
  assert.match(style,/#jointApp\.joint-oma-active\s*>\s*#jointWorkspace\s*>\s*#jointPanelOMA\s*\{/);
  assert.match(style,/background:\s*transparent\s*!important/);
  assert.match(style,/#jointApp\.joint-oma-active\s+\.joint-oma-file\s*,/);
  assert.match(html,/style\.css\?v=20261210-json-css-language-v5/);
  assert.match(html,/tab-navigation\.js\?v=20261210-oma-explicit-state-v2/);
});

test('Set Up Data y OMA comparten el mismo selector JSON y etiquetas traducibles',()=>{
  const root=path.resolve(__dirname,'..'),read=p=>fs.readFileSync(path.join(root,p),'utf8');
  const html=read('index.html'),style=read('style.css');
  const localisations=read('vwoma-i18n.js');
  const picker=read('src/ui/json-file-picker.js');
  for(const id of ['jointImportSession','jointOmaFiles']){
    assert.match(html,new RegExp('id="'+id+'" class="joint-json-upload-input" data-vwoma-json-upload'));
    assert.match(html,new RegExp('for="'+id+'">Abrir JSON'));
    assert.match(html,new RegExp('for="'+id+'">Seleccionar archivo'));
    assert.match(html,new RegExp('id="'+id+'Name" class="joint-json-upload-name"'));
  }
  assert.equal((html.match(/class="joint-json-upload-empty" data-no-i18n="true">/g)||[]).length,2);
  for(const [language,label] of Object.entries({
    es:'Ningún archivo seleccionado',en:'No file selected',
    fr:'Aucun fichier sélectionné',it:'Nessun file selezionato',
    de:'Keine Datei ausgewählt',pt:'Nenhum ficheiro selecionado'
  })) {
    assert.equal(html.split('<span lang="'+language+'">'+label+'</span>').length-1,2);
    assert.match(style,new RegExp('html:lang\\('+language+'\\) #jointApp \\.joint-json-upload-empty'));
  }
  assert.match(localisations,/'Ningún archivo seleccionado': \['No file selected'/);
  assert.match(style,/#jointApp \.joint-json-upload-trigger \{/);
  assert.match(style,/#jointApp input\.joint-json-upload-input\[type="file"\]/);
  assert.match(picker,/input\[data-vwoma-json-upload\]/);
  assert.match(picker,/input\.addEventListener\('change',update\)/);
  assert.doesNotMatch(picker,/\.textContent\s*=\s*label/);
  assert.doesNotMatch(picker,/\.textContent\s*=\s*emptyLabels/);
  assert.match(style,/#jointApp \.joint-json-upload-empty > span\[lang\]/);
  assert.match(html,/json-file-picker\.js\?v=20261210-css-language-v3/);
  assert.match(html,/src\/ui\/json-file-picker\.js\?v=/);
});

test('la pestaña OMA mantiene el cálculo y la selección de modos con interfaz simplificada',()=>{
  const root=path.resolve(__dirname,'..'),html=fs.readFileSync(path.join(root,'index.html'),'utf8');
  const nav=fs.readFileSync(path.join(root,'src/joint/tab-navigation.js'),'utf8');
  const app=fs.readFileSync(path.join(root,'src/joint/joint-app.js'),'utf8');
  const ui=fs.readFileSync(path.join(root,'src/joint/ui-events.js'),'utf8');
  for(const id of ['jointTabOMA','jointPanelOMA','jointOmaTitle','jointOmaFiles',
    'jointOmaAxis','jointOmaMaximum','jointOmaWindows','jointOmaOverlap',
    'jointOmaWindowType','jointOmaMetrics','jointOmaWindowSeconds','jointOmaResolutionValue','jointOmaAnalyze',
    'jointOmaWarnings','jointOmaPeakInstruction','jointOmaScale','jointOmaReset',
    'jointOmaSingular','jointOmaChoosePeak','jointOmaModeDetail',
    'jointOmaDecay','jointOmaShapeMap','jointOmaModalTables','jointOmaExportJSON','jointOmaExportCSV'])
    assert.match(html,new RegExp('id="'+id+'"'));
  for(const id of ['jointOmaCurrent','jointOmaLoadCampaign','jointOmaDemo','jointOmaClear','jointOmaSource'])
    assert.doesNotMatch(html,new RegExp('id="'+id+'"'));
  assert.match(html,/class="joint-oma-section joint-oma-intro"/);
  assert.match(html,/Operational Modal Analysis<\/h3>/);
  assert.match(html,/Enhanced Frequency Domain Decomposition<\/h4>/);
  assert.match(html,/joint-oma-spectrum-icon/);
  assert.doesNotMatch(html,/Welch con cinco ventanas de Hann/);
  assert.doesNotMatch(html,/No hay archivos cargados/);
  const coreIndex=html.indexOf('src/oma/efdd-core.js?'),
    uiIndex=html.indexOf('src/oma/efdd-ui.js?'),appIndex=html.indexOf('src/joint/joint-app.js?');
  assert.ok(coreIndex>0&&coreIndex<uiIndex&&uiIndex<appIndex);
  assert.match(nav,/'OMA'/);
  assert.match(ui,/bindOmaEvents\(guard\)/);
  assert.match(app,/VWOMAEFDDUI\.createController/);
});

test('OMA limita los dos ejes según la escala y mantiene el orden de los controles',()=>{
  const {spectrumLimits}=require('../src/oma/efdd-ui.js');
  const data=[{data:[{y:2},{y:10}]},{data:[{y:1},{y:5}]}];
  assert.deepEqual(spectrumLimits(data,'linear',25),{x:{min:0,max:25},y:{min:0,max:11}});
  assert.deepEqual(spectrumLimits(data,'logarithmic',25),{x:{min:0,max:25},y:{min:.95,max:11}});
  assert.ok(spectrumLimits([{data:[{y:0}]}],'logarithmic',25).y.min>0);
  const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
  const order=['jointOmaMetrics','jointOmaWarnings','jointOmaPeakInstruction','jointOmaScale','jointOmaSingular','jointOmaChoosePeak','jointOmaReset'];
  assert.ok(order.every((id,i)=>i===0||html.indexOf('id="'+id+'"')>html.indexOf('id="'+order[i-1]+'"')));
  assert.doesNotMatch(html,/id="jointOmaPickHelp"/);
  assert.match(html,/<option value="linear" selected>Lineal<\/option>/);
  assert.match(html,/<option value="logarithmic">Logarítmica<\/option>/);
  const style=fs.readFileSync(path.join(__dirname,'../style.css'),'utf8');
  assert.match(style,/\.joint-oma-pick-action\s*\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  const ui=fs.readFileSync(path.join(__dirname,'../src/oma/efdd-ui.js'),'utf8');
  assert.doesNotMatch(ui,/jointOmaPickHelp/);
  assert.match(ui,/limits:\{x:\{\.\.\.bounds\.x\},y:\{\.\.\.bounds\.y\}\}/);
});

test('la banda visual usa exactamente los bins de EFDD y responde a sus parámetros',()=>{
  const {macBand}=require('../src/oma/efdd-ui.js');
  const v=[{re:1,im:0},{re:0,im:0}],w=[{re:0,im:0},{re:1,im:0}];
  const a=[{re:Math.sqrt(.85),im:0},{re:Math.sqrt(.15),im:0}];
  const row=(vec,power)=>({values:[power],vectors:[vec]});
  const result={df:1,rank:1,frequency:[0,1,2,3,4,5,6],fmax:6,nfft:16,fs:16,
    kind:'reference',reference:'P1',channels:[{id:'P1'},{id:'P2'}],
    data:[row(w,1),row(w,1),row(a,4),row(v,10),row(v,2),row(w,1),row(w,1)]};
  const get=(opts)=>macBand(result,3,0,EFDD.spectralSelection,opts);
  assert.deepEqual([get({macThreshold:.9}).low,get({macThreshold:.9}).high],[2.5,4.5]);
  assert.equal(get({macThreshold:.8}).low,1.5);
  assert.equal(get({macThreshold:.8,levelThreshold:.3}).high,3.5);
  assert.equal(get({macThreshold:.8,bandMin:2.5}).low,2.5);
  assert.equal(get({bandMin:4}),null);
  const opts={macThreshold:.8,bandMin:2.5,exactPeak:true};
  const mode=EFDD.estimate(result,3,0,opts);
  assert.deepEqual(mode.bandHz,[3,4]);
  const excluded=EFDD.estimate(result,3,0,{bandMin:4,exactPeak:true});
  assert.equal(excluded.dampingPct,null);
  assert.deepEqual(excluded.bandHz,[null,null]);
  assert.match(excluded.warnings.join(' '),/fuera de la banda manual/);
});

test('los cuatro parámetros EFDD controlan la campana sin límites automáticos ocultos',()=>{
  const {macBand}=require('../src/oma/efdd-ui.js');
  const frequency=Array.from({length:15},(_,i)=>i),v=[{re:1,im:0},{re:0,im:0}];
  const a=[{re:Math.sqrt(.6),im:0},{re:Math.sqrt(.4),im:0}];
  const result={df:1,rank:1,frequency,fmax:14,nfft:32,fs:32,kind:'reference',reference:'P1',
    channels:[{id:'P1'},{id:'P2'}],data:frequency.map(k=>({values:[k===7?10:k===4||k===10?.005:1],vectors:[k===3||k===11?a:v]}))};
  const get=opts=>EFDD.spectralSelection(result,7,0,opts);
  const options={macThreshold:.4,levelThreshold:.0001,bandMin:2,bandMax:12};
  assert.deepEqual([get(options).low,get(options).high],[2,12]);
  assert.deepEqual([get({...options,macThreshold:.9}).low,get({...options,macThreshold:.9}).high],[4,10]);
  assert.deepEqual([get({...options,levelThreshold:.001}).low,get({...options,levelThreshold:.001}).high],[5,9]);
  assert.deepEqual([get({...options,bandMin:5}).low,get({...options,bandMin:5}).high],[5,12]);
  assert.deepEqual([get({...options,bandMax:9}).low,get({...options,bandMax:9}).high],[2,9]);
  assert.equal(get({macThreshold:.4,levelThreshold:0}).macThreshold,.4);
  assert.equal(get({macThreshold:.4,levelThreshold:0}).levelThreshold,0);
  assert.throws(()=>get({macThreshold:.000001}),/entre 0,4 y 0,99/);
  assert.throws(()=>get({macThreshold:1.1}),/entre 0,4 y 0,99/);
  const band=macBand(result,7,0,EFDD.spectralSelection,options);
  assert.deepEqual([band.low,band.high],[2,12]);
  const mode=EFDD.estimate(result,7,0,{...options,exactPeak:true});
  assert.deepEqual(mode.bandHz,[2,12]);
});

test('los resultados EFDD se muestran en cinco recuadros traducibles',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
  const ui=fs.readFileSync(path.join(__dirname,'../src/oma/efdd-ui.js'),'utf8');
  const block=html.match(/<dl id="jointOmaModeInfo"[\s\S]*?<\/dl>/)[0];
  assert.equal((block.match(/<dt>/g)||[]).length,5);
  for(const id of ['jointOmaPeakHz','jointOmaNaturalHz','jointOmaDampingPct','jointOmaFitR2','jointOmaBandHz']){
    assert.ok(block.includes('id="'+id+'"'));
    assert.ok(ui.includes("text('"+id+"'"));
  }
  assert.match(ui,/visibleWarnings=mode\.warnings\.filter/);
});

test('la gráfica EFDD marca máximos ajustados y mínimos reales sin cambiar el ajuste',()=>{
  const {decayPeakMarkers}=require('../src/oma/efdd-ui.js');
  const mode={correlation:[1,-.8,.7,-.5,.4,-.3].map((r,t)=>({t,r,envelope:Math.exp(-t/8)})),peaks:[{t:2,a:.7},{t:4,a:.4}]};
  assert.deepEqual(decayPeakMarkers(mode),{positive:[{x:2,y:.7},{x:4,y:.4}],negative:[{x:1,y:-.8},{x:3,y:-.5}]});
  assert.deepEqual(decayPeakMarkers({...mode,correlation:mode.correlation.map(p=>({...p,envelope:null}))}),{positive:[],negative:[]});
});

test('la forma modal conserva la escala unitaria común y las tres proyecciones ortogonales exactas',()=>{
  const {modalComponentPoints,modalProjection}=require('../src/oma/efdd-ui.js');
  const points=[{id:'A',x:1,y:2,re:.5,im:-.1},{id:'B',x:3,y:4,re:-.25,im:.2}];
  assert.deepEqual(modalComponentPoints(points,'re').map(p=>p.z),[.5,-.25]);
  assert.deepEqual(modalComponentPoints(points,'im').map(p=>p.z),[-.1,.2]);
  assert.deepEqual(modalComponentPoints(points.map(p=>({...p,im:0})),'im').map(p=>p.z),[0,0]);
  assert.equal(points[0].re,.5);
  const p={x:2,y:3,z:.5};
  for(const [preset,az,el,ignored] of [['plan',0,Math.PI/2,'z'],['elevation',0,0,'y'],['profile',-Math.PI/2,0,'x']]){
    const view={preset,az,el,zoom:1};
    const a=modalProjection(p,10,5,view),b=modalProjection({...p,[ignored]:p[ignored]+.1},10,5,view);
    assert.deepEqual([a.x,a.y],[b.x,b.y]);
    const c=modalProjection(p,10,5,{...view,zoom:2});
    assert.ok(Math.abs((c.x-480)-2*(a.x-480))<1e-9);
    assert.ok(Math.abs((c.y-270)-2*(a.y-270))<1e-9);
  }
  const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
  assert.doesNotMatch(html,/id="jointOmaShape"/);
  assert.match(html,/id="jointOmaModalTables"/);
});

test('la cámara gira suavemente por el arco corto hasta una vista exacta',()=>{
  const {modalCameraStep}=require('../src/oma/efdd-ui.js');
  const from={az:Math.PI*2-.2,el:.8},to={az:0,el:Math.PI/2,preset:'plan'};
  const initial=modalCameraStep(from,to,0),middle=modalCameraStep(from,to,.5),end=modalCameraStep(from,to,1);
  assert.deepEqual(initial,{...from,preset:null});
  assert.ok(Math.abs(middle.az-(Math.PI*2-.1))<1e-10);
  assert.ok(Math.abs(middle.el-(from.el+to.el)/2)<1e-10);
  assert.equal(middle.preset,null);
  assert.deepEqual(end,to);
  const ui=fs.readFileSync(path.join(__dirname,'../src/oma/efdd-ui.js'),'utf8');
  assert.match(ui,/button\.onclick=\(\)=>animateCamera\(\{preset:key,az,el\}\)/);
  assert.match(ui,/requestAnimationFrame\(frame\)/);
  assert.doesNotMatch(ui,/makeButton\(['"]Perspectiva['"]/);
});

test('la cámara encuadra el volumen unitario sin amplificar componentes pequeñas',()=>{
  const {modalProjection}=require('../src/oma/efdd-ui.js');
  const view={az:0,el:0,zoom:1,preset:'elevation'};
  const at=z=>modalProjection({x:5,y:2,z},10,4,view);
  assert.ok(Math.abs((at(0).y-at(.2).y)/(at(0).y-at(1).y)-.2)<1e-12);
  for(const [L,W] of [[50,10],[10,10],[2,20],[100,1]]){
    for(let az=-Math.PI;az<=Math.PI;az+=.15)for(let el=0;el<=Math.PI/2;el+=.1){
      for(const x of [0,L])for(const y of [0,W])for(const z of [-1,1]){
        const p=modalProjection({x,y,z},L,W,{az,el,zoom:1,preset:null});
        assert.ok(p.x>=48-1e-8&&p.x<=912+1e-8&&p.y>=48-1e-8&&p.y<=492+1e-8);
      }
    }
  }
});
