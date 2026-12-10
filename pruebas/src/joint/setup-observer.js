/* VWOMA | Read-only participant view of the host's setup decisions.
 * Only planning metadata crosses WebRTC: no samples, clock logs or run JSON.
 * Participants cannot generate, edit or activate setups.
 */
(function registerSetupObserver(root) {
  'use strict';
  const symbols=typeof module==='object'&&module.exports?
    require('./setup-symbols.js'):root.VWOMASetupSymbols;
  const isText=(v,max=80)=>typeof v==='string'&&v.length>0&&v.length<=max;
  const finite=Number.isFinite;
  function snapshot(s,revision=0,valid=true,measureOpen=false){
    if(s.role!=='host')return null;
    const plan=s.setupPlan;
    const devices=[{id:s.id,name:s.name||'Maestro',code:'M'},
      ...[...s.peers.values()].map((p,i)=>({
        id:p.id,name:p.name||'Participante',code:'P'+(i+1)
      }))];
    return {
      revision,
      masterId:s.id,
      valid:!!valid,
      masterPointId:plan?.masterPointId||s.setupMasterChoice||null,
      selectedIndex:Number.isInteger(plan?.selectedIndex)?plan.selectedIndex:null,
      activeIndex:Number.isInteger(plan?.activeIndex)?plan.activeIndex:null,
      measureOpen:!!measureOpen,
      setups:(plan?.setups||[]).map((setup,i)=>({
        index:i+1,
        assignments:setup.assignments.map(a=>({deviceId:a.deviceId,pointId:a.pointId})),
        recorded:!!setup.measuredRunId,
        completed:!!(setup.completedRunId&&setup.completedRunId===setup.measuredRunId)
      })),
      devices,
      geometry:{
        length:s.plan.length,width:s.plan.width,
        points:s.plan.points.map(p=>({
          id:p.id,name:p.name||p.id,x:p.x,y:p.y,
          kind:p.kind||'sensor',axis:p.axis,angle:p.angle
        }))
      }
    };
  }
  function validSnapshot(v){
    if(!v||typeof v!=='object'||!Number.isSafeInteger(v.revision)||v.revision<0||
       !isText(v.masterId)||typeof v.valid!=='boolean'||!Array.isArray(v.setups)||
       v.setups.length>64||typeof v.measureOpen!=='boolean'||
       !Array.isArray(v.devices)||!v.devices.length||
       v.devices.length>9||!v.geometry||!finite(v.geometry.length)||
       !finite(v.geometry.width)||v.geometry.length<=0||v.geometry.width<=0||
       v.geometry.length>10000||v.geometry.width>10000||
       !Array.isArray(v.geometry.points)||v.geometry.points.length>64)return false;
    const pointIds=new Set(),deviceIds=new Set();
    for(const p of v.geometry.points){
      if(!p||!isText(p.id)||!isText(p.name,80)||!finite(p.x)||!finite(p.y)||
         p.x<0||p.y<0||p.x>v.geometry.length||p.y>v.geometry.width||
         !finite(p.angle)||!['sensor','support','interpolation'].includes(p.kind)||
         !['x','y','z'].includes(p.axis)||pointIds.has(p.id))return false;
      pointIds.add(p.id);
    }
    for(const d of v.devices){
      if(!d||!isText(d.id)||!isText(d.name,40)||!isText(d.code,5)||
         deviceIds.has(d.id))return false;
      deviceIds.add(d.id);
    }
    if(!deviceIds.has(v.masterId))return false;
    if(v.masterPointId!==null&&(!isText(v.masterPointId)||!pointIds.has(v.masterPointId)))return false;
    const validIndex=i=>i===null||(Number.isInteger(i)&&i>=0&&i<v.setups.length);
    if(!validIndex(v.activeIndex)||!validIndex(v.selectedIndex))return false;
    for(let i=0;i<v.setups.length;i++){
      const setup=v.setups[i];
      if(!setup||setup.index!==i+1||!Array.isArray(setup.assignments)||
         setup.assignments.length>9||typeof setup.recorded!=='boolean'||
         typeof setup.completed!=='boolean')return false;
      const usedPoints=new Set(),usedDevices=new Set();
      for(const a of setup.assignments){
        if(!a||!isText(a.pointId)||!isText(a.deviceId)||
           !pointIds.has(a.pointId)||!deviceIds.has(a.deviceId)||
           usedPoints.has(a.pointId)||usedDevices.has(a.deviceId))return false;
        usedPoints.add(a.pointId);usedDevices.add(a.deviceId);
      }
    }
    return true;
  }
  function createController({s,$,escape,onActivated=()=>{},onMeasureOpened=()=>{}}) {
    function receive(state){
      if(s.role!=='guest'||!validSnapshot(state))return false;
      const current=s.remoteSetups;
      if(current&&state.revision<=current.revision)return false;
      // Only a new activation (not a selection, recording status or repeated
      // snapshot) moves the participant toward the selected setup.
      const activated=state.valid&&Number.isInteger(state.activeIndex)&&
        (!current||current.activeIndex!==state.activeIndex);
      const measureOpened=state.valid&&state.measureOpen&&
        Number.isInteger(state.activeIndex)&&
        state.setups[state.activeIndex].assignments.some(a=>a.deviceId===s.id)&&
        (!current||!current.measureOpen||current.activeIndex!==state.activeIndex);
      // The WebRTC payload is a fresh, validated JSON object.
      s.remoteSetups=state;
      render();
      if(activated)onActivated(state.activeIndex);
      if(measureOpened)onMeasureOpened(state.activeIndex);
      return true;
    }
    function render() {
      if(s.role!=='guest')return;
      const box=$('jointGuestSetupView');
      if(!box)return;
      const remote=s.remoteSetups;
      const viewKey=(s.session||'')+':'+(remote?.revision??'pending');
      if(s.remoteSetupsViewKey===viewKey)return;
      s.remoteSetupsViewKey=viewKey;
      box.hidden=false;
      const count=remote?.setups.length||0;
      const complete=remote?.setups.filter(x=>x.completed).length||0;
      $('jointGuestSetupTotal').textContent=String(count);
      $('jointGuestSetupComplete').textContent=String(complete);
      const setText=(id,text)=>{$(id).textContent=text;};
      const setHtml=(id,html)=>{$(id).innerHTML=html;};
      const selected=remote?.selectedIndex;
      const active=remote?.activeIndex;
      const focused=Number.isInteger(selected)?selected:Number.isInteger(active)?active:0;
      const live=Number.isInteger(active)?remote.setups[active]:null;
      const myActive=live?.assignments.find(a=>a.deviceId===s.id);
      if(!remote||!count){
        setText('jointGuestSetupStatus','Esperando a que el maestro genere los setups.');
        setText('jointGuestSetupMyPoint','—');
        setHtml('jointGuestSetupList','');
        $('jointGuestSetupDetail').hidden=true;
        return;
      }
      const status=!remote.valid?'La planificación ha cambiado. Espera a que el maestro la regenere.':
        live&&myActive?'El maestro ha activado un setup. Coloca tu móvil en el punto indicado.':
        live?'Este móvil no participa en el setup activo. Espera instrucciones del maestro.':
        'El maestro ha generado la planificación. Espera a que active un setup.';
      setText('jointGuestSetupStatus',status);
      setText('jointGuestSetupMyPoint',myActive?.pointId||'—');
      const devices=new Map(remote.devices.map(d=>[d.id,d]));
      const pointById=new Map(remote.geometry.points.map(point=>[point.id,point]));
      const states=remote.setups.map((setup,i)=>{
        if(setup.completed)return 'Completado';
        if(setup.recorded)return 'Registrado';
        if(i===active)return 'Activo';
        if(i===selected)return 'Seleccionado';
        return 'Pendiente';
      });
      const cards=remote.setups.map((setup,i)=>{
        const local=setup.assignments.find(a=>a.deviceId===s.id);
        const summary=setup.assignments.map(a=>{
          const device=devices.get(a.deviceId);
          return '<span>'+escape(device?.code||'?')+' · '+escape(a.pointId)+'</span>';
        }).join('');
        return '<article class="joint-guest-setup-card'+(i===focused?' is-current':'')+
          (i===active?' is-active':'')+(setup.completed?' is-completed':'')+
          '"'+(i===focused?' aria-current="true"':'')+'>'+
          '<div class="joint-guest-setup-card-head"><strong>Setup '+(i+1)+'</strong><span>'+
          escape(states[i])+'</span></div>'+
          '<p><span>Tu punto:</span> <strong>'+escape(local?.pointId||'En espera')+'</strong></p>'+
          '<div class="joint-guest-setup-card-assignments">'+summary+'</div></article>';
      }).join('');
      setHtml('jointGuestSetupList',cards);
      const focus=remote.setups[focused];
      $('jointGuestSetupDetail').hidden=!focus;
      $('jointGuestSetupDetail').classList?.toggle('is-completed',Boolean(focus?.completed));
      if(!focus)return;
      setText('jointGuestSetupFocus','Setup '+(focused+1));
      setText('jointGuestSetupFocusStatus',states[focused]);
      const own=focus.assignments.find(a=>a.deviceId===s.id);
      setText('jointGuestSetupFocusPoint',own?.pointId||'En espera');
      const measured=new Set();
      for(const setup of remote.setups)if(setup.completed)
        for(const a of setup.assignments)measured.add(a.pointId);
      setHtml('jointGuestSetupMap',symbols.planSvg({
        plan:remote.geometry,assignments:focus.assignments,
        masterId:remote.masterId,measured,escapeText:escape,
        deviceCodes:new Map(remote.devices.map(d=>[d.id,d.code]))
      }));
      setHtml('jointGuestSetupLegend',symbols.legendMarkup({complete:true}));
      setHtml('jointGuestSetupAssignments',focus.assignments.map(a=>{
        const d=devices.get(a.deviceId);
        return '<div class="joint-guest-setup-device">'+
          '<strong>'+escape(d?.code||'?')+' · '+escape(d?.name||'Participante')+'</strong>'+
          '<span class="joint-setup-assignment-point">'+
            symbols.assignmentPointIcon({point:pointById.get(a.pointId),
              status:a.deviceId===remote.masterId?'master':'slave'})+
            '<span>'+escape(a.pointId)+'</span></span></div>';
      }).join('') || '<p>Sin móviles asignados.</p>');
    }
    return Object.freeze({receive,render});
  }
  const api=Object.freeze({snapshot,validSnapshot,createController});
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.VWOMASetupObserver=api;
})(globalThis);
