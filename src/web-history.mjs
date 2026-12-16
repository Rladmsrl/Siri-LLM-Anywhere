// Embedded into the panel alongside client(). Only encrypted packets are stored.
// Use a single atomic setItem so a failed rotation leaves all old versions intact.
export function historyTools() {
  const key = id => "siri-llm.backup.1." + id;
  function read(storage,id) {
    const raw=storage.getItem(key(id));
    if(raw===null)return [];
    const parsed=JSON.parse(raw);
    const boxes=Array.isArray(parsed)?parsed:[parsed]; // beta.3 single packet
    if (!boxes.length || boxes.length>3)throw Error("Invalid history");
    return boxes.map(box=>{
      if(box?.format!=="Siri-LLM-Anywhere/settings/1" || typeof box.data!=="string" ||
        box.data.length>1500000 || typeof box.iv!=="string" || typeof box.tag!=="string")
        throw Error("Invalid packet");
      const {format,data,iv,tag}=box;
      return {format,data,iv,tag};
    });
  }
  function commit(storage,id,history,box) {
    const current=read(storage,id);
    if (JSON.stringify(current)!==JSON.stringify(history.map(h=>h.box)))throw Error("History changed");
    if (history.some(h=>!h.info.ok))throw Error("Unverified packet");
    if (history[0]?.info.same)return;
    const next=[box,...history.filter(h=>!h.info.same).map(h=>h.box)].slice(0,3);
    const raw=JSON.stringify(next);
    storage.setItem(key(id),raw);
    if(storage.getItem(key(id))!==raw)throw Error("Backup verification failed");
  }
  return {read,commit,remove:(storage,id)=>storage.removeItem(key(id))};
}
