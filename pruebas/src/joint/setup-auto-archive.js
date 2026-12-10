/* VWOMA | Automatic verified setup completion and local archive.
 * Never complete a setup before all assigned device records are present,
 * have the matching run identifier, and have been durably saved.
 * Browser download initiation is best effort; IndexedDB is authoritative.
 */
(function registerSetupAutoArchive(root) {
  'use strict';
  function createController({s,buildSessionExport,saveCampaignSetup,storedCampaignSetups,
      confirmMeasured,download,advance,tell,onStateChange=()=>{}}) {
    let task=null;
    const finished=new Set();
    function ready() {
      const plan=s.setupPlan,run=s.run;
      if(s.role!=='host'||!plan||!run||!run.finished||run.finishing||
         run.state!=='finished'||s.transferError||plan.activeIndex===null)return null;
      const setup=plan.setups[plan.activeIndex];
      if(!setup||setup.measuredRunId!==run.id||run.setup?.index!==setup.index||
         setup.completedRunId===run.id)return null;
      const expected=[...new Set(run.plan.points
        .filter(p=>(p.kind||'sensor')==='sensor'&&p.device).map(p=>p.device))];
      if(!expected.length||!expected.includes(s.id))return null;
      // Do not mistake a record from an older setup for the current one.
      for(const deviceId of expected) {
        const record=s.results.get(deviceId);
        if(!record||record.id!==run.id||record.device?.id!==deviceId||
           !Array.isArray(record.samples)||record.samples.length===0)return null;
      }
      return {plan,setup,run,expected};
    }
    function renderState(runId,mode,error=null){
      s.autoSetupArchive={runId,mode,error};
      onStateChange();
    }
    async function archive(force=false) {
      if(task)return task;
      const state=ready();
      if(!state||finished.has(state.run.id))return false;
      if(!force&&s.autoSetupArchive?.runId===state.run.id&&
         s.autoSetupArchive.mode==='error')return false;
      const job=(async()=>{
        renderState(state.run.id,'saving');
        try {
          const snapshot=buildSessionExport();
          const ids=new Set(snapshot.records?.map(r=>r.device?.id));
          if(!snapshot.complete||!snapshot.records?.length||
             !state.expected.every(id=>ids.has(id))||
             snapshot.records.some(r=>!r.samples?.length))
            throw Error('Faltan registros completos para guardar el setup.');
          snapshot.savedAt=new Date().toISOString();
          await saveCampaignSetup(snapshot);
          if(s.run!==state.run||s.setupPlan!==state.plan)
            throw Error('La sesión ha cambiado durante el guardado.');
          // The confirmed state and green cards must follow the durable write.
          confirmMeasured();
          finished.add(state.run.id);
          renderState(state.run.id,'saved');
          try {
            download('setup_'+state.setup.index+'_'+state.run.id+'.json',snapshot);
          } catch(error) {
            tell('Setup guardado, pero la descarga automática no pudo iniciarse: '+
              String(error?.message||error)+'. La copia local sigue disponible.',true);
          }
          // Releasing the previous run must never start acquisition or activate
          // the next setup. The host chooses when to activate and start it.
          try {
            advance(snapshot);
          } catch(error) {
            // The archive is already committed and must never be reported as
            // unconfirmed if subsequent UI/navigation work happens to fail.
            tell('Setup guardado y completado. La navegación automática falló: '+
              String(error?.message||error)+'. Puedes seleccionar el siguiente setup manualmente.',true);
          }
          tell('Setup '+state.setup.index+
            ' guardado y completado. Descarga JSON solicitada; siguiente setup seleccionado.');
          if(state.plan.setups.every(item=>item.completedRunId&&
             item.completedRunId===item.measuredRunId)){
            try {
              const available=await storedCampaignSetups();
              const selected=state.plan.setups.map(item=>available.find(entry=>
                entry.session===s.session&&entry.runId===item.completedRunId));
              if(!selected.every(Boolean))throw Error('Falta un setup archivado.');
              download('campana_oma_'+s.session+'.json',{
                schema:'vwoma-oma-campaign-v1',session:s.session,
                created:new Date().toISOString(),setups:selected
              });
              tell('Campaña completa: descarga conjunta solicitada.');
            }catch(error) {
              tell('Campaña completa guardada localmente, pero no se pudo preparar la descarga conjunta: '+
                String(error?.message||error),true);
            }
          }
          return true;
        }catch(error) {
          // A failure leaves the run and its received records available for
          // retry; it is never marked completed before the archive succeeds.
          renderState(state.run.id,'error',String(error?.message||error));
          tell('No se pudo completar el guardado automático del setup: '+
            String(error?.message||error)+'. Conserva esta página abierta y reintenta.',true);
          return false;
        }
      })();
      task=job;
      try{return await job;}finally{if(task===job)task=null;}
    }
    return Object.freeze({ready,archive});
  }
  const api=Object.freeze({createController});
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.VWOMASetupAutoArchive=api;
})(globalThis);
