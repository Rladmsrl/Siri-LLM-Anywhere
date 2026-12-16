import {effectiveArgs} from "../src/native.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes, createHash} from "node:crypto";
import {aesGCM} from "./runtime.mjs";
import {readSettings,saveSettings,SettingsError,settingsVersion} from "../src/settings.mjs";
import {sealSettings,openSettings} from "../src/recovery.mjs";

function scope(t, params={}) {
  const disk = new Map(), mem=new Map();
  const binary=fmt=>({encode:b=>Buffer.from(b).toString(fmt),decode:s=>new Uint8Array(Buffer.from(s,fmt))});
  const store={
    getString:(k,p)=>(p?disk:mem).get(k),
    get:(k,p)=>{const s=(p?disk:mem).get(k);return s===undefined?undefined:new TextEncoder().encode(s);},
    keys:p=>Array.from((p?disk:mem).keys()),
    set:(k,v,p)=>(p?disk:mem).set(k,new TextDecoder().decode(v)),
    delete:(k,p)=>(p?disk:mem).delete(k)
  };
  globalThis.Anywhere={store,params:{get:k=>params[k]},
    crypto:{randomBytes,aesGCM,sha256:v=>createHash("sha256").update(v).digest()},
    codec:{hex:binary("hex"),base64:binary("base64"),utf8:{encode:s=>new TextEncoder().encode(s),decode:v=>new TextDecoder().decode(v)}}};
  t.after(()=>{delete globalThis.Anywhere;});
  return {disk,mem,store};
}
const KEY="SiriLLMSettings";
const sample={Provider:"relay",RelayKey:"dummy-only",RelayModel:"demo",RelayURL:"https://old.example/v1",EnableAccount:"1"};
test("fallback byte read preserves all settings when string API throws",t=>{
  const {disk,store}=scope(t);
  disk.set(KEY,JSON.stringify(sample));
  store.getString=()=>{throw Error("unavailable")};
  assert.deepEqual(readSettings(),sample);
});
test("failed reads and ambiguous missing values cannot become a fresh save",t=>{
  const {disk,store}=scope(t);
  disk.set(KEY,JSON.stringify(sample));
  store.getString=store.get=()=>undefined;
  assert.throws(()=>saveSettings({set:{RelayModel:"new"}}),SettingsError);
  assert.deepEqual(JSON.parse(disk.get(KEY)),sample);
  store.get=()=>{throw Error("failed")};
  assert.throws(readSettings,SettingsError);
});
test("silent failed writes fail verification",t=>{
  const {store}=scope(t);
  store.set=()=>{};
  assert.throws(()=>saveSettings({set:sample}),SettingsError);
});
test("encrypted recovery works after replacing both memory and disk scopes",t=>{
  const params={RecoveryKey:randomBytes(32).toString("hex")};
  scope(t,params);
  const config={...sample,CustomIds:"abc",Custom_abc_Headers:"X-Account: private-demo",Custom_abc_Key:"other-sample",Custom_abc_URL:"https://test.example/v1"};
  saveSettings({set:config});
  const before=settingsVersion(readSettings());
  const box=sealSettings(readSettings());
  assert.doesNotMatch(JSON.stringify(box),/private-demo|dummy-only|old.example|other-sample/);
  scope(t,params);
  assert.deepEqual(readSettings(),{});
  assert.notEqual(settingsVersion(readSettings()),before);
  saveSettings({set:openSettings(box).values});
  assert.deepEqual(readSettings(),config);
});
test("orphan relay keys never adopt a native endpoint",t=>{
  const params={RecoveryKey:randomBytes(32).toString("hex"),RelayURL:sample.RelayURL};
  scope(t,params);
  const box=sealSettings({RelayKey:sample.RelayKey});
  params.RelayURL="https://unrelated.example/v1";
  assert.equal(openSettings(box).values.RelayURL,"");
  assert.equal(effectiveArgs(params,openSettings(box).values).RelayKey,"");
});
test("backup preserves inherited and explicitly cleared credentials separately",t=>{
  const params={...sample,RecoveryKey:randomBytes(32).toString("hex")};
  scope(t,params);
  const restore=values=>openSettings(sealSettings(values)).values;
  const inherited=restore({RelayURL:sample.RelayURL});
  assert(!Object.hasOwn(inherited,"RelayKey"));
  assert.equal(effectiveArgs(params,inherited).RelayKey,sample.RelayKey);
  assert.equal(effectiveArgs({...params,RelayURL:"https://other.example/v1"},inherited).RelayKey,"");
  const cleared=effectiveArgs(params,restore({RelayKey:""}));
  assert.equal(cleared.RelayURL,sample.RelayURL);
  assert.equal(cleared.RelayKey,"");
});
