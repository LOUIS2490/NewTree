// Transaction substitute for repository tests. Actual browser IndexedDB still
// needs browser acceptance testing; this verifies our adapter's request flow.
export class MemoryIDB {
  constructor() { this.tables = Object.fromEntries(['receipts','files','deliveries','plates'].map(name=>[name,new Map()])); this.failFileWrite=false; }
  close() {}
  transaction(names,mode) {
    const db=this, included=Array.isArray(names)?names:[names];
    const draft=Object.fromEntries(included.map(name=>[name,structuredClone(db.tables[name])]));
    const queue=[];let active=true,scheduled=false;
    const tx={error:null,objectStore:name=>{
      if(!included.includes(name))throw new Error('Store not in transaction');
      const request=fn=>{const r={};queue.push(()=>{r.result=structuredClone(fn());r.onsuccess?.({target:r});});schedule();return r;};
      const write=(value,addOnly)=>request(()=>{
        if(mode!=='readwrite')throw new Error('Readonly transaction');
        if(name==='files'&&db.failFileWrite)throw new DOMException('Quota','QuotaExceededError');
        if(addOnly&&draft[name].has(value.id))throw new DOMException('Duplicate','ConstraintError');
        const unique=name==='deliveries'?'number_key':name==='plates'?'plate_key':null;
        if(unique&&[...draft[name].values()].some(row=>row.id!==value.id&&row[unique]===value[unique]))throw new DOMException('Duplicate','ConstraintError');
        draft[name].set(value.id,structuredClone(value));return value.id;
      });
      return {get:id=>request(()=>draft[name].get(id)),getAll:()=>request(()=>[...draft[name].values()]),add:value=>write(value,true),put:value=>write(value,false),delete:id=>request(()=>{draft[name].delete(id);})};
    },abort:()=>{if(!active)return;active=false;queue.length=0;queueMicrotask(()=>tx.onabort?.());}};
    function schedule(){if(scheduled)return;scheduled=true;queueMicrotask(pump);}
    function pump(){scheduled=false;if(!active)return;try{queue.shift()?.();}catch(error){tx.error=error;tx.abort();return;}if(queue.length){schedule();return;}queueMicrotask(()=>{if(!active)return;if(queue.length){schedule();return;}active=false;if(mode==='readwrite')for(const name of included)db.tables[name]=draft[name];tx.oncomplete?.();});}
    return tx;
  }
}
