import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {randomBytes} from "node:crypto";
import {runtime,origin,aesGCM} from "./runtime.mjs";
import {siriBody,visionBody,composeBody,AGENTS,joinDeltas,parseFrames,fakePng} from "./helpers.mjs";

const root="https://prod-yabuli.qianwen.com/v1/sessions/";
const panel=origin+"/siri-llm/";
const relay={Provider:"relay",RelayURL:"https://demo.example/v1",RelayModel:"fixture",RelayKey:"example-dummy-only"};
const answer=content=>({data:{choices:[{message:{role:"assistant",content}}]}});
const user=text=>[{type:"text",text}];
async function ask(app,body=siriBody(user("苹果")),feature="chat",path="responses") {
  const r=await app.send(root+path,"POST",body,{"user-agent":AGENTS[feature],Authorization:"private-test",Cookie:"private-test"});
  if (!r) return;
  assert.equal(r.status,200);
  assert.match(r.headers["Content-Type"],/^text\/event-stream/);
  const frames=parseFrames(r.body);
  assert.equal(frames.at(-1).event,"session.response.done");
  return {frames, ...joinDeltas(frames).json};
}

test("identical standalone and embedded rules",()=>{
  const mod=readFileSync("Siri-LLM.amod","utf8");
  assert.ok(mod.startsWith("[Module]\n"));
  assert.equal(mod.split("[MITM]\n")[1],readFileSync("Siri-LLM.amrs","utf8"));
  assert.equal(runtime().scripts.length,4);
  assert.equal(runtime().defaults.RelayKey,"");
});

for (const ext of ["amrs","amod"]) {
  test(ext+" · chat, privacy and follow-up",async()=>{
    const app=runtime(ext,relay,()=>answer("第一句"));
    const first=await ask(app);
    assert.equal(first.content,"第一句");
    const id=first.frames[0].data["session.created"].id;
    const next=await ask(app,siriBody(user("继续")),"chat",id+"/responses?x=1");
    assert.equal(next.frames[0].event,"session.response.created");
    const call=app.calls[1];
    assert.equal(call.url,relay.RelayURL+"/chat/completions");
    // A millisecond spent preparing the call rounds the remaining budget down.
    assert([29000,30000].includes(call.timeout));
    assert.equal(call.redirect,"manual");
    assert.equal(Object.fromEntries(call.headers).Authorization,"Bearer "+relay.RelayKey);
    assert(!JSON.stringify(call).includes("private-test"));
    assert.deepEqual(JSON.parse(call.body).messages.slice(1).map(m=>m.content),["苹果","第一句","继续"]);
    assert(!app.disk.size);
  });

  test(ext+" · panel encryption, save, model test, reboot, Siri and reset",async()=>{
    const native={};
    const app=runtime(ext,native,()=>answer("联通"));
    const redir=await app.send(origin+"/gateway/oauth/banned?foo=1");
    assert.equal(redir.headers.Location,panel);
    assert.equal((await app.send(panel,"GET","",{"sec-fetch-dest":"empty"})).status,403);
    const html=await app.send(panel);
    assert.equal(html.status,200);
    const key=Buffer.from(html.body.match(/"token":"([a-f0-9]{64})"/)[1],"hex");
    let expected;
    async function api(action,data={}) {
      data={expected,...data};
      const nonce=randomBytes(12),iv=nonce.toString("hex");
      const box=aesGCM.encrypt({key,nonce,plaintext:Buffer.from(JSON.stringify(data)),aad:Buffer.from(action)});
      const request={iv,data:Buffer.concat([box.ciphertext,box.tag]).toString("base64")};
      const send=origin=>app.send(panel+"api/"+action,"POST",request,{origin});
      assert.equal((await send("https://other.example")).status,403);
      const r=await send(origin);
      assert.equal(r.status,200);
      assert.equal((await send(origin)).status,401);
      const out=JSON.parse(r.body);
      const raw=aesGCM.decrypt({key,nonce:Buffer.from(out.iv,"hex"),ciphertext:Buffer.from(out.data,"base64"),tag:Buffer.from(out.tag,"base64"),aad:Buffer.from("reply:"+iv)}).toString();
      assert(!raw.includes(relay.RelayKey));
      if(native.RecoveryKey)assert(!raw.includes(native.RecoveryKey));
      const result=JSON.parse(raw);
      if(result.settingsVersion)expected=result.settingsVersion;
      return result;
    }
    assert.equal((await api("state")).config.ok,false);
    const invalid=await api("save",{set:{RelayURL:"http://demo.example/v1"}});
    assert.equal(invalid.ok,false);
    assert.equal(app.disk.size,0);
    assert((await api("save",{set:relay})).config.ok);
    const draft={RelayURL:"https://draft.example/v1",RelayKey:"dummy-draft"};
    assert((await api("test",{values:draft})).ok);
    assert.equal((await api("state")).status.testOk,null);
    assert.equal((await api("state")).host,"demo.example");
    const exported=(await api("export")).data;
    assert.equal(exported.values.RelayKey,undefined);
    assert.equal(exported.values.RelayModel,"fixture");
    const imported=await api("import",{data:{version:1,values:{...exported.values,RelayKey:"do-not-import",AutoBackup:"1",RelayModel:"other"}}});
    assert(imported.ok,imported.error);
    assert.equal(imported.values.RelayKey,undefined);
    assert.equal(imported.values.AutoBackup,undefined);
    assert.equal(imported.values.RelayModel,"other");
    assert.equal((await api("state")).config.model,"fixture");
    assert.deepEqual((await api("profile",{op:"save",name:"常用"})).profiles,["常用"]);
    assert.equal((await api("profile",{op:"load",name:"常用"})).values.RelayModel,"fixture");
    assert.deepEqual((await api("profile",{op:"delete",name:"常用"})).profiles,[]);
    assert(!(await api("save",{set:{ModelPrompts:"[]"}})).ok);
    assert((await api("test")).ok);
    assert.equal((await api("test",{values:{RelayURL:"https://changed.example/v1"}})).ok,false);
    assert.equal(app.calls.length,2);
    assert.equal((await api("state")).status.testOk,true);
    assert.equal((await ask(app)).content,"联通");
    assert.equal((await api("state")).stats.ok,1);
    assert.equal(app.disk.size,1);
    const me=origin+"/gateway/oauth2/me";
    assert.equal(await app.send(me), undefined);
    assert.equal((await api("state")).status.accountRequest.outcome, "disabled");
    const enabled=await api("save",{set:{EnableAccount:"1",AccountText:"助手 · {model} · {balance}"}});
    assert.equal(enabled.status.accountRequest,null);
    assert.equal(enabled.status.accountName,"助手 · fixture");
    assert.equal(enabled.values.EnableAccount,"1");
    for(const [method,suffix,body] of [["GET","", ""],["GET","/?q=1",""],["POST","", ""],["POST","/",{}]]){
      const reply=await app.send(me+suffix,method,body);
      assert.equal(reply.status,200);
      assert.match(reply.headers["Cache-Control"],/no-store/);
      assert.equal(JSON.parse(reply.body).name, enabled.status.accountName);
      const hit=(await api("state")).status.accountRequest;
      assert.deepEqual(Object.keys(hit).sort(),["method","outcome","t"]);
      assert.equal(hit.method,method);
      assert.equal(hit.outcome,"replied");
    }
    assert.equal(await app.send(me,"POST",{name:"unchanged"}),undefined);
    assert.equal((await api("state")).status.accountRequest.outcome,"passthrough");
    assert.equal((await api("clear-stats")).status.accountRequest,null);
    assert.equal((await api("save",{set:{EnableAccount:"0"}})).values.EnableAccount,"0");
    assert.equal(await app.send(me),undefined);
    const current=app.disk.get("SiriLLMSettings");
    assert.equal((await api("backup")).ok,false);
    native.RecoveryKey=randomBytes(32).toString("hex");
    await api("state");
    const {box}=await api("backup");
    assert(box);
    assert(!JSON.stringify(box).includes(relay.RelayURL));
    app.disk.set("SiriLLMSettings","{broken");
    assert.equal((await api("state")).ok,false);
    assert.equal((await api("save",{set:{Provider:"openai"}})).ok,false);
    assert.equal(app.disk.get("SiriLLMSettings"),"{broken");
    app.disk.clear();
    assert.equal((await api("save",{set:{Provider:"openai"}})).ok,false);
    assert.equal(app.disk.size,0);
    const empty=await api("state");
    assert.equal(empty.saved.length,0);
    assert.equal(empty.recovery.mode,"on");
    assert.equal((await api("backup")).ok,false);
    const original=native.RecoveryKey;
    native.RecoveryKey=randomBytes(32).toString("hex");
    await api("state");
    assert.equal((await api("recover",{box,apply:true})).ok,false);
    native.RecoveryKey=original;
    await api("state");
    const bad={...box,data:(box.data[0]==="A"?"B":"A")+box.data.slice(1)};
    assert.equal((await api("recover",{box:bad,apply:true})).ok,false);
    const preview=await api("recover",{box});
    assert(preview.ok);
    assert.equal(preview.same,false);
    assert.equal(preview.host,"demo.example");
    assert.equal(preview.model,"fixture");
    assert.equal(app.disk.size,0);
    const restored=await api("recover",{box,apply:true});
    assert(restored.ok,restored.error);
    assert.equal((await api("recover",{box})).same,true);
    assert.deepEqual(JSON.parse(app.disk.get("SiriLLMSettings")),JSON.parse(current));
    assert.equal(restored.values.RelayModel,"fixture");
    assert.equal(restored.values.EnableAccount,"0");
    assert.equal(restored.values.AccountText,"助手 · {model} · {balance}");
    assert.equal((await ask(app)).content,"联通");
    assert.equal(Object.fromEntries(app.calls.at(-1).headers).Authorization,"Bearer "+relay.RelayKey);
    const backup=app.disk.get("SiriLLMSettings");
    assert((await api("clear",{target:"chats"})).ok);
    assert((await api("clear",{target:"image"})).ok);
    assert.equal((await api("save",{set:{RelayModel:"different"}})).status.testOk,null);
    const c=await api("save",{set:{CustomIds:"abc",Custom_abc_Name:"Demo",Custom_abc_URL:"https://fixture.example/v1",Custom_abc_Headers:"Authorization: Bearer "+relay.RelayKey}});
    assert(c.ok,c.error);
    assert(!Object.hasOwn(c.values,"Custom_abc_Headers"));
    assert(!Object.hasOwn((await api("export")).data.values,"Custom_abc_Headers"));
    assert.equal((await api("save",{set:{Custom_abc_URL:"https://another.example/v1"}})).ok,false);
    assert((await api("save",{set:{Custom_abc_Headers:"",Custom_abc_Body:'{"foo":"private"}'}})).ok);
    assert.equal((await api("test",{values:{Custom_abc_URL:"https://new.example/v1"}})).ok,false);
    assert((await api("save",{set:{CustomIds:""}})).ok);
    await api("reset");
    assert.equal(app.disk.size,0);
    Object.assign(native,relay);
    const calls=app.calls.length;
    assert.equal((await api("test")).ok,false);
    assert.equal((await api("profile",{op:"save",name:"stale"})).ok,false);
    assert.equal((await api("export")).ok,false);
    assert.equal(app.disk.size,0);
    assert.equal(app.calls.length,calls);
    assert((await api("state")).native.ready);
    const linked=await api("save",{set:{RelayKey:relay.RelayKey,EnableAccount:"1"}});
    assert.equal(linked.native.same,true);
    assert.equal(JSON.parse(app.disk.get("SiriLLMSettings")).RelayURL,relay.RelayURL);
    native.RelayURL="https://new.example/v1";
    assert.equal((await api("preferNative")).ok,false);
    assert.equal((await api("state")).native.same,false);
    assert.equal((await api("preferNative")).ok,false);
    await ask(app);
    assert(app.calls.at(-1).url.startsWith(relay.RelayURL+"/"));
    native.RelayURL=relay.RelayURL;
    await api("state");
    const moved=await api("preferNative");
    assert(moved.ok,moved.error);
    assert.equal(moved.native.currentKey,"原生");
    assert.deepEqual(JSON.parse(app.disk.get("SiriLLMSettings")),{EnableAccount:"1"});
    app.disk.set("SiriLLMSettings",backup);
    app.mem.clear();
    assert.equal((await ask(app)).content,"联通");
    assert.equal((await app.send(panel+"api/state","POST",{},{origin})).status,401);
  });
}

test("other requests and disabled features pass through",async()=>{
  const app=runtime("amrs",relay);
  assert.equal(await ask(app,{}),undefined);
  assert.equal(await ask(app,composeBody(user("写")),"compose"),undefined);
  assert.equal(await app.send(origin+"/gateway/oauth2/me"),undefined);
  assert.equal(await app.send(root+"responses","GET"),undefined);
  assert.equal(await app.send(root+"responses/other","POST"),undefined);
  assert.equal(app.calls.length,0);
});
test("HTTP errors stay local without echoing secrets",async()=>{
  const app=runtime("amrs",relay,()=>({status:401,data:{error:{message:relay.RelayKey}}}));
  const result=await ask(app);
  assert.match(result.content,/401/);
  assert(!JSON.stringify([result,app.logs,...app.mem.values()]).includes(relay.RelayKey));
  assert.equal((await ask(runtime("amrs",{...relay,RelayURL:"http://demo.example"}))).content.includes("HTTPS"),true);
});
test("compose, vision, account and no photo retention",async()=>{
  const app=runtime("amod",{...relay,EnableVision:"1",EnableCompose:"1",EnableAccount:"1"},()=>answer("测试文本"));
  const compose=await ask(app,composeBody(user("写一封信")),"compose");
  assert.equal(compose.body,"测试文本");
  const vision=await ask(app,visionBody([{type:"image_url",image_url:{url:"data:image/jpeg;base64,QUJDRA=="}}]),"vision");
  assert.equal(vision.content,"测试文本");
  assert(app.calls[1].body.includes("QUJDRA=="));
  assert(!JSON.stringify([...app.mem.values()]).includes("QUJDRA=="));
  assert.match((await app.send(origin+"/gateway/oauth2/me")).body,/fixture/);
});
test("tool call, drawing and local image retrieval",async()=>{
  const png=Buffer.from(fakePng(128,128));
  const app=runtime("amod",{...relay,ImageProvider:"relay",ImageModel:"tiny"},r=>
    r.url.endsWith("generations")?{data:{data:[{b64_json:png.toString("base64")}]}}:
    {data:{choices:[{message:{tool_calls:[{id:"t",type:"function",function:{name:"generate_image",arguments:JSON.stringify({prompt:"cat",caption:"猫"})}}]}}]}}
  );
  const result=await ask(app,siriBody(user("画猫")));
  const frame=result.frames.find(f=>f.event.endsWith("images[].added"));
  assert.ok(frame,result.content);
  const r=await app.send(frame.data[frame.event].image.url);
  assert.deepEqual(Buffer.from(r.body),png);
  assert.equal(app.calls.length,2);
});
for (const [format,path,data] of [
  ["responses","responses",{output_text:"成功",output:[{type:"message",content:[{type:"output_text",text:"成功"}]}]}],
  ["anthropic","messages",{content:[{type:"text",text:"成功"}]}]
]) test("relay "+format,async()=>{
  const app=runtime("amrs",{...relay,RelayFormat:format},()=>({data}));
  assert.equal((await ask(app)).content,"成功");
  assert.equal(app.calls[0].url,relay.RelayURL+"/"+path);
});

for (const [Provider,arg,host] of [
  ["openai","OpenAI","api.openai.com"],["grok","Grok","api.x.ai"],
  ["claude","Claude","api.anthropic.com"],["gemini","Gemini","generativelanguage.googleapis.com"],
  ["deepseek","DeepSeek","api.deepseek.com"]
]) test("provider adapter · "+Provider,async()=>{
  const app=runtime("amod",{Provider,[arg+"Key"]:"only-for-tests",[arg+"Model"]:"test-model"},
    ()=>Provider==="claude"?{data:{content:[{type:"text",text:"ok"}]}}:answer("ok"));
  assert.equal((await ask(app)).content,"ok");
  assert.equal(new URL(app.calls[0].url).host,host);
  assert.equal(JSON.parse(app.calls[0].body).model,"test-model");
  assert(JSON.stringify(app.calls[0].headers).includes("only-for-tests"));
});

test("switching endpoint, key or protocol cannot replay cached or inline history",async()=>{
  for (const changed of [{RelayURL:"https://two.example/v1"},{RelayKey:"test2"},{RelayFormat:"responses"}]){
    const settings={...relay};
    const app=runtime("amod",settings,()=>answer("previous-reply"));
    const first=await ask(app,siriBody(user("old-question")));
    Object.assign(settings,changed);
    const next=siriBody(user("new-question"));
    next.input.unshift({type:"message",message:{role:"assistant",content:user("old-message")}});
    await ask(app,next,"chat",first.frames[0].data["session.created"].id+"/responses");
    assert.match(app.calls[1].body,/new-question/);
    assert.doesNotMatch(app.calls[1].body,/old-question|previous-reply|old-message/);
  }
});
test("routes for writing, translation, thinking and voice",async()=>{
  const cfg={...relay,EnableCompose:"1",ComposeModel:"write",TranslateModel:"translate",ThinkModel:"reason",VoiceRoute:"1",OpenAIKey:"demo",OpenAIModel:"spoken"};
  const app=runtime("amod",cfg,()=>answer("收到"));
  await ask(app,composeBody(user("写信")),"compose");
  await ask(app,siriBody(user("请翻译这句话")));
  await ask(app,siriBody(user("深度思考，怎么学物理")));
  await ask(app,siriBody(user("用 GPT 讲个故事")));
  assert.deepEqual(app.calls.map(x=>JSON.parse(x.body).model),["write","translate","reason","spoken"]);
  assert.equal(JSON.parse(app.calls[3].body).messages.at(-1).content,"讲个故事");
  const first=await ask(app,siriBody(user("切换到 GPT")));
  assert.equal(app.calls.length,4);
  await ask(app,siriBody(user("继续")),"chat",first.frames[0].data["session.created"].id+"/responses");
  assert.equal(JSON.parse(app.calls.at(-1).body).model,"spoken");
  const path=first.frames[0].data["session.created"].id+"/responses";
  await ask(app,siriBody(user("切换到默认")),"chat",path);
  await ask(app,siriBody(user("翻译这句话")),"chat",path);
  assert.equal(JSON.parse(app.calls.at(-1).body).model,"translate");
});
test("fallback requires explicit opt-in, only one retry and no replay",async()=>{
  for(const [status,allow,n] of [[429,"1",2],[503,"0",1],[503,"1",2],[401,"1",1]]){
    const app=runtime("amrs",{...relay,BackupRoute:"openai",OpenAIKey:"dummy",AutoBackup:allow},r=>r.url.includes("openai.com")?answer("fallback"):{status,data:{}});
    const out=await ask(app);
    assert.equal(app.calls.length,n);
    if(n===2)assert.equal(out.content,"fallback");
  }
});
test("usage aggregation and timeout classification",async()=>{
  const app=runtime("amod",{...relay,KeepDays:"1",PriceIn:"1",PriceOut:"2"},()=>({data:{...answer("ok").data,usage:{prompt_tokens:100,completion_tokens:50}}}));
  await ask(app);
  const d=Object.values(JSON.parse(app.disk.get("days"))).at(-1);
  assert.equal(d.tokens,150);
  assert.equal(d.cost,0.0002);
  assert.equal(d.count,1);
});

test("dedicated prompts are matched by provider and model",async()=>{
  const cfg={...relay,SystemPrompt:"common",ModelPrompts:JSON.stringify({[JSON.stringify(["relay","fixture"])]:"dedicated"})};
  const app=runtime("amod",cfg,()=>answer("ok"));
  await ask(app);
  cfg.RelayModel="different";
  await ask(app);
  assert.deepEqual(app.calls.map(c=>JSON.parse(c.body).messages[0].content.split("\n")[0]),["dedicated","common"]);
});
test("unsupported tools retry once without echoing upstream errors",async()=>{
  const app=runtime("amod",{...relay,ImageProvider:"relay",ImageModel:"tiny"},r=>JSON.parse(r.body).tools?
    {status:400,data:{error:{message:"tools unsupported "+relay.RelayKey}}}:answer("普通对话"));
  const out=await ask(app);
  assert.equal(app.calls.length,2);
  assert.equal(out.content,"普通对话");
  assert(!JSON.stringify([out,app.logs,...app.mem.values()]).includes(relay.RelayKey));
});
test("timeout retry opt-in and no previous turns on backup",async()=>{
  for(const mode of ["0","1"]){
    const app=runtime("amrs",{...relay,OpenAIKey:"fixture",BackupRoute:"openai",AutoBackup:"1",RetryTimeout:mode},r=>{
      if(r.url.includes("openai.com"))return answer("备用回答");
      if(r.body.includes("new-question"))throw Error("request timed out");
      return answer("old-reply");
    });
    const first=await ask(app,siriBody(user("old-question")));
    const out=await ask(app,siriBody(user("new-question")),"chat",first.frames[0].data["session.created"].id+"/responses");
    assert.equal(app.calls.length,mode==="1"?3:2);
    if(mode==="1"){
      assert.equal(out.content,"备用回答");
      assert.doesNotMatch(app.calls.at(-1).body,/old-question|old-reply/);
    }
  }
});
test("panel disabled ignores saved overrides and refuses panel calls",async()=>{
  const app=runtime("amod",{...relay,EnablePanel:"0"},()=>answer("ok"));
  app.disk.set("SiriLLMSettings",JSON.stringify({RelayURL:"https://different.example/v1"}));
  assert.equal((await app.send(panel)).status,403);
  assert.equal((await ask(app)).content,"ok");
  assert.equal(app.calls[0].url,relay.RelayURL+"/chat/completions");
});

for (const ext of ["amod", "amrs"]) {
  test(ext + " · v0.1.0 settings survive when the original rule set is retained", async () => {
    const rules = readFileSync("Siri-LLM." + ext, "utf8").split("[MITM]\n").at(-1);
    assert.match(rules, /^name = Siri-LLM$/m);
    const app = runtime(ext, {}, () => answer("OK"));
    const previous = [
      "Provider", "RelayURL", "RelayFormat", "EnableChat", "EnableCompose",
      "EnableVision", "EnableAccount", "SystemPrompt", "ComposePrompt", "VisionPrompt",
      "MaxTokens", "Timeout", "ImageProvider", "ImageModel", "ImageHost", "AccountText",
      ...["Relay", "Grok", "Claude", "OpenAI", "Gemini", "DeepSeek"].flatMap(p => [p + "Key", p + "Model"])
    ];
    for (const name of previous) assert(Object.hasOwn(app.defaults, name), name);
    const persisted = JSON.stringify({...relay, SystemPrompt: "migration-test"});
    app.disk.set("SiriLLMSettings", persisted);
    assert.equal((await ask(app)).content, "OK");
    const request = app.calls[0];
    assert.equal(request.url, relay.RelayURL + "/chat/completions");
    assert.equal(Object.fromEntries(request.headers).Authorization, "Bearer " + relay.RelayKey);
    assert.equal(JSON.parse(request.body).model, relay.RelayModel);
    assert.match(request.body, /migration-test/);
    assert.equal(app.disk.get("SiriLLMSettings"), persisted);
  });
}

test("account display stays scoped and does not query balance for static names",async()=>{
  const app=runtime("amod",{Provider:"deepseek",DeepSeekKey:"mock-only",EnableAccount:"1",AccountText:"我的助手"});
  const me=origin+"/gateway/oauth2/me";
  for(const method of ["OPTIONS","PUT","DELETE","PATCH","HEAD"])assert.equal(await app.send(me,method),undefined);
  for(const path of [me+"x",me+"/other",me+"//",me.replace("qianwen.com","qianwen.com.example")])assert.equal(await app.send(path),undefined);
  assert.equal(JSON.parse((await app.send(me.replace(".com/",".com:443/")+"?v=1")).body).name,"我的助手");
  assert.equal(app.calls.length,0);
  assert.equal(app.disk.size,0);
  assert(!JSON.stringify([...app.mem.values()]).includes("我的助手"));
});

for(const ext of ["amod","amrs"]) {
  test(ext+" · native defaults survive total loss and avoid mixed relay credentials", async()=>{
    const base={...relay};
    const app=runtime(ext,base,()=>answer("OK"));
    app.disk.set("SiriLLMSettings", JSON.stringify({RelayURL:"https://changed.example/v1",RelayModel:"changed"}));
    await ask(app);
    assert.equal(Object.fromEntries(app.calls.at(-1).headers).Authorization,undefined);
    app.disk.set("SiriLLMSettings", JSON.stringify({RelayKey:"old-web-secret"}));
    await ask(app);
    assert.equal(app.calls.length,1);
    app.disk.clear(); app.mem.clear();
    await ask(app);
    assert.equal(app.calls.length,2);
    assert.equal(app.calls[1].url,relay.RelayURL+"/chat/completions");
    assert.equal(JSON.parse(app.calls[1].body).model,relay.RelayModel);
    assert.equal(Object.fromEntries(app.calls[1].headers).Authorization,"Bearer "+relay.RelayKey);
  });

  test(ext+" · corrupt storage requires opt-in for native text fallback and is never overwritten",async()=>{
    const base={...relay,EnableChat:"1",EnableCompose:"1",EnableVision:"1"};
    const app=runtime(ext,base,()=>answer("local-fallback"));
    app.disk.set("SiriLLMSettings","{broken");
    const send=(body,feature)=>app.send(root+"responses","POST",body,{"user-agent":AGENTS[feature]});
    assert.equal((await send(siriBody(user("普通提问")),"chat")).status,502);
    assert.equal(app.calls.length,0);
    base.FallbackOnError="1";
    assert.equal((await ask(app)).content,"local-fallback");
    assert.equal((await send(composeBody(user("写作")),"compose")).status,503);
    const photo={type:"image_url",image_url:{url:"data:image/jpeg;base64,QUJDRA=="}};
    assert.equal((await send(visionBody([photo]),"vision")).status,503);
    assert.equal((await send(siriBody([photo,...user("图片")]),"chat")).status,503);
    assert.equal(app.calls.length,1);
    assert.equal(app.disk.get("SiriLLMSettings"),"{broken");
  });
}


test("HTTP 200, malformed JSON and SSE errors never echo upstream error details",async()=>{
  for(const mock of [{data:{error:{message:relay.RelayKey}}},{raw:"<html>"+relay.RelayKey},
      {raw:"data: "+relay.RelayKey},{raw:"data: "+JSON.stringify({type:"response.failed",response:{error:relay.RelayKey}})}]){
    const app=runtime("amrs",relay,()=>mock);
    const result=await ask(app);
    assert(result.content);
    assert(!JSON.stringify([result,app.logs,...app.mem.values()]).includes(relay.RelayKey));
  }
});

test("HTTPS base URLs reject credentials, invalid ports and query parameters",async()=>{
  const {normalizeRelayURL,normalizeAzureURL}=await import("../src/urls.mjs");
  for(const url of ["https://user@host.example","https://host.example:70000","https://host.example/v1#foo","https://host.example/v1?key=demo"]){
    assert.equal(normalizeRelayURL(url),"");
    assert.equal(normalizeAzureURL(url),null);
  }
  assert.equal(normalizeAzureURL("https://host.example/openai?api-version=2024-10-21").apiVersion,"2024-10-21");
});
