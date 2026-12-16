import test from "node:test";
import assert from "node:assert/strict";
import {historyTools} from "../src/web-history.mjs";

const packet=data=>({format:"Siri-LLM-Anywhere/settings/1",iv:"iv",tag:"tag",data});
function fixture() {
  const archive=historyTools(), id="fixture", store=new Map();
  const storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
  const read=()=>archive.read(storage,id);
  const inspect=data=>read().map(box=>({box,info:{ok:true,same:box.data===data}}));
  const write=(data,history=inspect(data))=>archive.commit(storage,id,history,packet(data));
  return {store,storage,read,inspect,write,clear:()=>archive.remove(storage,id)};
}

test("retain three distinct versions and promote an older copy on restore",()=>{
  const f=fixture();
  for(const data of ["a","b","c","d","d"]) f.write(data);
  assert.deepEqual(f.read().map(b=>b.data),["d","c","b"]);
  f.write("b");
  assert.deepEqual(f.read().map(b=>b.data),["b","d","c"]);
  f.clear();
  assert.deepEqual(f.read(),[]);
});
test("upgrade a beta.3 packet without copying extra fields",()=>{
  const f=fixture();
  f.store.set("siri-llm.backup.1.fixture",JSON.stringify({...packet("old"),extra:"private"}));
  f.write("new");
  assert.deepEqual(f.read().map(b=>b.data),["new","old"]);
  assert(!JSON.stringify([...f.store.values()]).includes("private"));
});
test("unverified copies, concurrent rotation and quota failures preserve the last snapshot",()=>{
  const f=fixture();
  f.write("a");
  const stale=f.inspect("c");
  f.write("b");
  const before=[...f.store];
  assert.throws(()=>f.write("c",stale),/changed/);
  const bad=f.inspect("c");bad[1].info.ok=false;
  assert.throws(()=>f.write("c",bad),/Unverified/);
  f.storage.setItem=()=>{throw Error("quota");};
  assert.throws(()=>f.write("c"),/quota/);
  assert.deepEqual([...f.store],before);
});
test("malformed history is never overwritten",()=>{
  const f=fixture(), key="siri-llm.backup.1.fixture";
  for(const raw of ["{","[]","null","{}",JSON.stringify(Array(4).fill(packet("x")))]) {
    f.store.set(key,raw);
    assert.throws(()=>f.write("b",[]));
    assert.equal(f.store.get(key),raw);
  }
});
