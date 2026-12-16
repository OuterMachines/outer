export const programToolsSource = String.raw`
const __bridge = (path,input) => __invokeSerialized(__invokeRegisteredBridge,{path,input});
const __record = (value,fields,refusal) => {
  __assertPlainData(value,"Operation input");
  if(!value || typeof value !== "object" || Array.isArray(value) ||
    (fields && Object.keys(value).some(k=>!fields.includes(k)))) {
    throw new TypeError(refusal || "tool_refused: Unexpected operation input. Check the signature with tools.search.describe({path}).");
  }
  return value;
};
const __invoke = (path,args) => {
  if(args.length>1) throw new TypeError(path+" takes a single input object.");
  let input = __record(args[0] === undefined ? {} : args[0]);
  if (path === "tools.tasks.create" && __outerSpawnScope.startsWith("event-") && Array.isArray(input.nodes)) {
    const key = input.key === undefined ? "graph-" + (++__workflowGraphIndex) : input.key;
    if (typeof key === "string" && key.trim()) input = {...input,key:__outerSpawnScope+"-"+key};
  }
  const fail=__callSite();
  const raw=__invokeTool(path,JSON.stringify(input));
  return __wrapOperationPromise(raw,Promise.resolve(raw).then(__decodeBridgeJson).then(result=>{
    if(!result || !result.ok) {
      const failure = result && result.error;
      const error = new Error(failure && failure.message || "Operation failed.");
      if(failure) {
        if(failure.code === "TOOL_ERROR" && error.message.startsWith("tool_refused: ")) {
          error.name = "tool_refused";
          error.message = error.message.slice(error.name.length + 2);
        }
        error.code=failure.code;
        error.retryable=failure.retryable;
        if(failure.details !== undefined) error.details=failure.details;
      }
      return fail(error);
    }
    return result.data;
  },fail));
};
let __spawnIndex=0;
const __jobs = (kind,input) => __bridge("__outerJob",{...__record(input),kind});
const __alias = alias=>{
  if(typeof alias!=="string"||!alias.trim()||alias!==alias.trim()||alias.includes("\0"))
    throw new TypeError("Choose a resource alias from this Task.");
  return alias;
};
const __storage=(value,mode)=>{
  const alias=__alias(value);
  const identify=input=>{
    if((input.alias!==undefined && input.alias!==alias)||(input.mode!==undefined && input.mode!==mode))
      throw new TypeError("Expected a file of this resource.");
    return {...input,alias,mode};
  };
  const fields=(path,options,names)=>{
    if(typeof path==="string")return {path,...__record(options,names)};
    __record(options,[]);
    return __record(path,["path","alias","mode",...names]);
  };
  const use=(operation,input)=>{
    const method=tools.files?.[operation];
    if(!method)throw new Error("No current access to tools.files."+operation+". Check tools.resources.list({}).");
    return method(identify(input));
  };
  const finish=(operation)=>(value,stageId)=>{
    const input=typeof value==="string"?{path:value,stageId}:__record(value);
    const target=identify(input);
    return use(operation,{path:target.path,stageId:target.stageId});
  };
  return Object.freeze({
    file:(path,options={})=>{
      if(typeof path!=="string"||!path.trim())throw new TypeError("file(path) needs a relative file path.");
      const fields=__record(options,["revision","expected"]);
      if(fields.revision!==undefined && fields.expected!==undefined)
        throw new TypeError("Use revision for an input or expected for an output.");
      return Object.freeze(identify({path,...fields}));
    },
    list:(path={},options={})=>use("list",fields(path,options,["cursor","limit"])),
    read:(path,options={})=>use("read",fields(path,options,["revision","offset","length"])),
    stage:(path,options={})=>use("stage",fields(path,options,["contentBase64","expected"])),
    ...(mode==="versioned"?{merge:finish("merge")}:{publish:finish("publish")})
  });
};
const __account=alias=>Object.freeze({kind:"outer.account.v1",alias:__alias(alias)});
const __ask=input=>{
  const {account,...body}=__record(input);
  if(account!==undefined){
    if(account?.kind!=="outer.account.v1"||body.accountAlias!==undefined) throw new TypeError("Select one account with account(alias).");
    body.accountAlias=__alias(account.alias);
  }
  return __bridge("llm",body);
};
const __model=value=>{
  const alias=__alias(value);
  return Object.freeze({
    ask:input=>{
      const ask=tools.llm?.ask;
      if(!ask)throw new Error("No access to tools.llm.ask on this Task.");
      const request=typeof input==="string"?{prompt:input}:__record(input);
      if(request.model!==undefined||request.modelAlias!==undefined)throw new TypeError("Choose one model.");
      return ask({...request,modelAlias:alias});
    }
  });
};
Object.defineProperties(globalThis,{
  folder:{value:alias=>__storage(alias,"versioned")},
  volume:{value:alias=>__storage(alias,"volume")},
  model:{value:__model},
  account:{value:__account}
});

let __placeIndex=0;
const __commandText=command=>{
  if (typeof command==="string" && command.trim() && !command.includes("\0")) return command;
  if (Array.isArray(command) && command.length && typeof command[0]==="string" && command[0].trim() &&
      command.every(arg=>typeof arg==="string" && !arg.includes("\0")))
    return command.map(arg=>"'"+arg.replaceAll("'","'\"'\"'")+"'").join(" ");
  throw new TypeError("run(command, options) expects a shell command or nonempty argument vector.");
};
const __jobFiles=(files,outputs)=>Object.fromEntries(Object.entries(__record(files)).map(([path,value])=>{
  if(typeof value==="string"){
    const slash=value.indexOf("/");
    if(slash<1 || slash===value.length-1) throw new TypeError("Expected a file in alias/path form.");
    value={alias:value.slice(0,slash),path:value.slice(slash+1)};
  }
  __record(value,outputs?["alias","path","mode","expected"]:["alias","path","mode","revision"]);
  return [path,value];
}));
const __isPlainObject=value=>{
  if(typeof value!=="object"||value===null||Array.isArray(value)) return false;
  const proto=Object.getPrototypeOf(value);
  return proto===Object.prototype||proto===null;
};
const __handle=handle=>{
  if(!__isPlainObject(handle))
    throw new TypeError("Expected a job receipt or child Task handle.");
  const {receiptId,taskId}=handle;
  const id=receiptId??taskId;
  if(typeof id!=="string"||!id.trim()||(receiptId!==undefined&&taskId!==undefined))
    throw new TypeError("Expected a job receipt or child Task handle.");
  return receiptId!==undefined?{receiptId}:{taskId};
};
const __wait=async (handle,options={})=>{
  const resolved=((typeof handle==="object"&&handle!==null)||typeof handle==="function")&&typeof handle.then==="function"?await handle:handle;
  const id=__handle(resolved);
  const {timeoutMs}=__record(options,["timeoutMs"]);
  if(timeoutMs!==undefined && (typeof timeoutMs!=="number" || !Number.isFinite(timeoutMs) || timeoutMs<0))
    throw new TypeError("wait(handle, {timeoutMs}) requires timeoutMs to be a finite non-negative number.");
  if("taskId" in id){
    if(timeoutMs===0) throw new TypeError("Use work() for a nonblocking child Task status.");
    if(timeoutMs===undefined){
      for await(const outcome of tools.tasks.asCompleted([id])) return outcome;
      throw new Error("No terminal child Task outcome was confirmed.");
    }
    const result=await __bridge("__outerNextTask",{taskIds:[id.taskId],timeoutMs});
    if(result===null || result.timedOut)
      return Object.freeze(result??{timedOut:true,taskId:id.taskId,state:"running"});
    await tools.tasks.read({taskId:result.taskId});
    return Object.freeze(result);
  }
  if(timeoutMs===0) return __jobs("lookup",id);
  if(timeoutMs!==undefined){
    const receipt=await __jobs("wait",{...id,timeoutMs});
    if(["completed","failed","needs_review","canceled","unconfirmed"].includes(receipt.state)) return receipt;
    return receipt.timedOut?receipt:{...receipt,timedOut:true};
  }
  for(;;){
    const receipt=await __jobs("wait",id);
    if(["completed","failed","needs_review","canceled","unconfirmed"].includes(receipt.state)) return receipt;
  }
};
const __dispatchCancel=resolved=>{
  const id=__handle(resolved);
  return "receiptId" in id?__jobs("cancel",id):__jobs("cancel_child",id);
};
const __cancel=handle=>{
  try{
    if(((typeof handle==="object"&&handle!==null)||typeof handle==="function")&&typeof handle.then==="function")
      return Promise.resolve(handle).then(__dispatchCancel);
    return __dispatchCancel(handle);
  }catch(error){
    return Promise.reject(error);
  }
};
const __work=(input={})=>__jobs("list",__record(input,["cursor","limit"])).then(({ok,...page})=>page);
const __selector=value=>{
  if(typeof value==="string" && value.trim()) return value;
  __record(value);
  if(value.computerId!==undefined||value.placeId!==undefined){
    __record(value,["computerId","placeId"]);
    if(![value.placeId,value.computerId].every(id=>typeof id==="string"&&id.trim()))
      throw new TypeError("A Place pin needs both placeId and computerId.");
  } else {
    __record(value,["gpu","resources","require","prefer"]);
    if(value.gpu!==undefined && typeof value.gpu!=="boolean")
      throw new TypeError("place({gpu:true}) requires a GPU.");
  }
  return JSON.parse(JSON.stringify(value));
};
const __workspace=(selector)=>{
  let pending,requirements;
  let workspaceKey;
  return (command,needs)=>{
    const normalizedNeeds=Object.fromEntries(Object.entries(needs).filter(([,v])=>v!==undefined));
    const hasNeeds=Object.keys(normalizedNeeds).length>0;
    const signature=JSON.stringify(normalizedNeeds);
    if(pending && hasNeeds && signature!==requirements)
      throw new TypeError("run_refused: A workspace was already selected. Use a new place() for changed requirements.");
    if(!pending){
      requirements=signature;
      workspaceKey??="workspace-"+(++__placeIndex);
      const request={workspaceKey,command,...normalizedNeeds};
      if(selector!==undefined) request.selector=selector;
      pending=__jobs("select_workspace",request).then(({place})=>{
        if(typeof place!=="string"||!place.trim()) throw new Error("No workspace was selected.");
        return place;
      }).catch(error=>{pending=undefined;throw error;});
    }
    return pending;
  };
};
const __RUN_OPTION_KEYS=["place","inputs","outputs","sandbox","detached","stdin","tty","timeoutMs","require","prefer","resources"];
const __SANDBOX_BYPASS_OPTION=/sandbox|unconfined|confinement|escalat|privileg|bypass|restrict/i;
const __RUN_MAX_TIMEOUT_MS=600000;
const __command=(selector,select)=>(command,options={})=>{
  __assertPlainData(command,"Command");
  const shell=__commandText(command);
  __assertPlainData(options,"Operation input");
  if(!options || typeof options !== "object" || Array.isArray(options))
    throw new TypeError("run_refused: run(command, options) expects an options object.");
  const unknownKeys=Object.keys(options).filter(k=>!__RUN_OPTION_KEYS.includes(k));
  if(unknownKeys.length>0){
    const label=unknownKeys.length===1?"option":"options";
    const bypass=unknownKeys.some(k=>__SANDBOX_BYPASS_OPTION.test(k));
    throw new TypeError(
      "run_refused: Unsupported run() "+label+": "+unknownKeys.join(", ")+". Use place, inputs, outputs, sandbox, detached, stdin, tty, timeoutMs, require, prefer or resources."+
      (bypass?" A command cannot disable Place restrictions.":"")
    );
  }
  const {place,inputs,outputs,sandbox,detached,stdin,tty,timeoutMs,...needs}=options;
  if((sandbox!==undefined && typeof sandbox!=="boolean")||(detached!==undefined && typeof detached!=="boolean"))
    throw new TypeError("run_refused: sandbox and detached take booleans.");
  if(timeoutMs!==undefined && (typeof timeoutMs!=="number" || !Number.isSafeInteger(timeoutMs) || timeoutMs<=0))
    throw new TypeError("run_refused: timeoutMs must be a finite positive integer.");
  if(detached && timeoutMs!==undefined)
    throw new TypeError("run_refused: timeoutMs cannot be used with detached: true. Start the command with { detached: true } and poll with wait(handle, { timeoutMs }).");
  if(place!==undefined && select) throw new TypeError("run_refused: Choose one Place selector per command.");
  const target=place===undefined?selector:__selector(place);
  const files=inputs!==undefined || outputs!==undefined;
  if(files && sandbox===false) throw new TypeError("run_refused: A command with file bindings requires a fresh sandbox.");
  if((files||sandbox||detached)&&(stdin!==undefined||tty!==undefined))
    throw new TypeError("run_refused: stdin and tty require a foreground workspace command.");
  if(files || sandbox){
    const request={command,...needs};
    if(target!==undefined)request.selector=target;
    if(inputs!==undefined)request.inputs=__jobFiles(inputs,false);
    if(outputs!==undefined)request.outputs=__jobFiles(outputs,true);
    return __jobs("run",request).then(async ({receiptId})=>{
      const handle=Object.freeze(__handle({receiptId}));
      if(detached) return handle;
      if(timeoutMs===undefined) return __wait(handle);
      const clamped=Math.min(timeoutMs,__RUN_MAX_TIMEOUT_MS);
      const receipt=await __wait(handle,{timeoutMs:clamped});
      if(!receipt.timedOut) return receipt;
      try{ await __cancel(handle); }catch{}
      const notice="Command timed out after "+clamped+"ms.";
      const stderr=receipt.stderr?receipt.stderr+"\n"+notice:notice;
      return {...receipt,stderr,exitCode:null,timedOut:true,timeoutMs:clamped};
    });
  }
  const launch=chosen=>{
    const request={command:shell};
    if(chosen!==undefined)request.place=chosen;
    if(stdin!==undefined)request.stdin=stdin;
    if(tty!==undefined)request.tty=tty;
    if(timeoutMs!==undefined)request.timeoutMs=Math.min(timeoutMs,__RUN_MAX_TIMEOUT_MS);
    return __bridge(detached?"__outerCommand":"run",request);
  };
  const hasNeeds=Object.values(needs).some(v=>v!==undefined);
  if(!select&&!detached&&!hasNeeds&&(target===undefined||typeof target==="string"))
    return launch(target);
  return (select??__workspace(target))(command,needs).then(launch);
};
const __place=(value)=>{
  const selector=value===undefined?undefined:__selector(value);
  return Object.freeze({run:__command(selector,__workspace(selector))});
};
Object.defineProperties(globalThis,{
  run:{value:__command(),enumerable:true},
  place:{value:__place},
  wait:{value:__wait},
  cancel:{value:__cancel},
  work:{value:__work}
});
const __bindings = (args) => {
 __record(args === undefined ? {} : args,[]);
 return __bridge("__outerResources",null);
};
const __native = new Map([
 ["resources.list",__bindings],
 ["volumes.list",input=>__jobs("volume_list",__record(input===undefined?{}:input,["limit","cursor"])).then(answer=>answer.volumes)],
 ["volumes.describe",input=>__jobs("volume_describe",__record(input,["alias"])).then(answer=>answer.volume)],
 ["files.read",input=>__jobs("folder_read",input).then(answer=>answer.page)],
 ["files.list",input=>__jobs("folder_list",input).then(answer=>answer.listing)],
 ["files.stage",input=>__jobs("folder_stage",input).then(answer=>answer.file)],
 ["files.merge",input=>__jobs("folder_merge",input).then(answer=>answer.file)],
 ["files.publish",input=>__jobs("folder_publish",input).then(answer=>answer.file)],
 ["files.readText",input=>__bridge("read",__record(input))],
 ["files.writeText",input=>__bridge("write",__record(input))],
 ["llm.ask",__ask],
 ["places.lookup",input=>__bridge("__outerLookup",__record(input))],
 ["tasks.spawn",input=>{
   const {goal,placement,place,key,handles}=__record(input,["goal","placement","place","key","handles"]);
   if(typeof goal!=="string" || !goal.trim() ||
      (placement!==undefined && placement!=="auto") ||
      (placement!==undefined && place!==undefined) ||
      (place!==undefined && (typeof place!=="string"||!place.trim())) ||
      (key!==undefined && (typeof key!=="string"||!key.trim()))) {
     throw new TypeError("Expected an independent child goal and one placement selector.");
   }
   const index=++__spawnIndex;
   const operationKey=key ?? ("spawn-" + __outerSpawnScope + "-" + index);
   const node={key:"agent",goal:{statement:goal,details:null},resultsTo:"creator"};
   if(placement)node.placement=placement;
   if(place!==undefined)node.place=place;
   if(handles!==undefined)node.handles=__record(handles,["inherit","attach","detach"]);
   return tools.tasks.create({key:operationKey,nodes:[node]}).then(made=>{
      const taskId=made.created?.[0]?.taskId;
      if(!taskId) throw new Error("Child admission not confirmed. Check the original Task before retrying.");
      return Object.freeze({taskId,key:operationKey});
   });
 }],
 ["tasks.asCompleted",async function* (handles){
    if (!Array.isArray(handles)||handles.length>64) throw new TypeError("tool_refused: Expected up to 64 child handles.");
    const pending=new Set(handles.map(handle=>{
      const {taskId}=__record(handle);
      if(typeof taskId!=="string"||!taskId) throw new TypeError("tool_refused: Expected a child handle.");
      return taskId;
    }));
    while(pending.size) {
      const next=await __bridge("__outerNextTask",[...pending]);
      if(next===null)continue;
      if(!pending.delete(next.taskId)) throw new Error("Unexpected child outcome.");
      await tools.tasks.read({taskId:next.taskId});
      yield Object.freeze(next);
    }
 }],
 ["workflows.preview",input=>__bridge("__outerPreview",__record(input))],
 ["search",Object.freeze(Object.assign(
    input=>__invokeSerialized(__searchTools,input),
    {describe:input=>__invokeSerialized(__describeTool,input)}
 ))],
]);
const __listed = (path,prop) => typeof prop==="string" && prop!=="then" && !prop.includes(".") &&
     __cryoSyncCall("__outerToolListed",[...path,prop].join("."))==="1";
const __tools = (path=[])=>new Proxy(()=>undefined,{
  get(_target,prop) {
    if(!__listed(path,prop)) return undefined;
    const keys=[...path,prop];
    return __native.get(keys.join(".")) ?? __tools(keys);
  },
  ownKeys(){return JSON.parse(__cryoSyncCall("__outerToolNames",path.join(".")));},
  getOwnPropertyDescriptor(_target,prop){
    return __listed(path,prop)?{enumerable:true,configurable:true}:undefined;
  },
  has(_target,prop){return __listed(path,prop);},
  apply(_target,_owner,args){return __invoke(["tools",...path].join("."),args);}
});
Object.defineProperty(globalThis,"tools",{value:__tools()});
Object.defineProperty(globalThis,"budget",{value:Object.freeze({
  remaining:()=>Object.freeze(JSON.parse(__outerRemainingBudget()))
})});
`

export const webGlobalsSource = String.raw`
(()=>{
  const __TEXT_MAX_BYTES=16*1024*1024;
  const __BTOA_MAX_CHARS=16*1024*1024;
  const __ATOB_MAX_CHARS=24*1024*1024;
  const __UTF8_LABELS=new Set([
    "unicode-1-1-utf-8",
    "unicode11utf8",
    "unicode20utf8",
    "utf-8",
    "utf8",
    "x-unicode20utf8",
  ]);
  const __writeUtf8=(text,sink,limit)=>{
    let read=0;
    let written=0;
    const len=text.length;
    while(read<len){
      const code=text.charCodeAt(read);
      let cp=code;
      let step=1;
      let size=3;
      if(code<0x80){
        size=1;
      }else if(code<0x800){
        size=2;
      }else if(code>=0xd800&&code<=0xdbff){
        if(read+1<len){
          const next=text.charCodeAt(read+1);
          if(next>=0xdc00&&next<=0xdfff){
            cp=0x10000+(((code-0xd800)<<10)|(next-0xdc00));
            step=2;
            size=4;
          }else{
            cp=0xfffd;
          }
        }else{
          cp=0xfffd;
        }
      }else if(code>=0xdc00&&code<=0xdfff){
        cp=0xfffd;
      }
      if(written+size>limit){
        if(sink===null)
          throw new RangeError("TextEncoder output exceeds the "+__TEXT_MAX_BYTES+"-byte limit.");
        break;
      }
      if(sink!==null){
        if(size===1){
          sink[written++]=cp;
        }else if(size===2){
          sink[written++]=0xc0|(cp>>6);
          sink[written++]=0x80|(cp&0x3f);
        }else if(size===3){
          sink[written++]=0xe0|(cp>>12);
          sink[written++]=0x80|((cp>>6)&0x3f);
          sink[written++]=0x80|(cp&0x3f);
        }else{
          sink[written++]=0xf0|(cp>>18);
          sink[written++]=0x80|((cp>>12)&0x3f);
          sink[written++]=0x80|((cp>>6)&0x3f);
          sink[written++]=0x80|(cp&0x3f);
        }
      }else{
        written+=size;
      }
      read+=step;
    }
    return {read,written};
  };
  class TextEncoder{
    get encoding(){
      return "utf-8";
    }
    encode(input=""){
      const text=typeof input==="string"?input:String(input);
      if(text.length>__TEXT_MAX_BYTES)
        throw new RangeError("TextEncoder input exceeds the "+__TEXT_MAX_BYTES+"-character limit.");
      const {written}=__writeUtf8(text,null,__TEXT_MAX_BYTES);
      const out=new Uint8Array(written);
      __writeUtf8(text,out,written);
      return out;
    }
    encodeInto(source,destination){
      if(!(destination instanceof Uint8Array))
        throw new TypeError("TextEncoder.prototype.encodeInto requires a Uint8Array destination.");
      const text=source===undefined?"":String(source);
      if(text.length>__TEXT_MAX_BYTES)
        throw new RangeError("TextEncoder input exceeds the "+__TEXT_MAX_BYTES+"-character limit.");
      return __writeUtf8(text,destination,destination.byteLength);
    }
  }
  Object.defineProperty(TextEncoder.prototype,Symbol.toStringTag,{value:"TextEncoder",configurable:true});
  const __decoders=new WeakMap();
  const __decoderState=self=>{
    const state=__decoders.get(self);
    if(!state) throw new TypeError("Illegal invocation on TextDecoder.");
    return state;
  };
  class TextDecoder{
    constructor(label="utf-8",options=undefined){
      const normalized=String(label).trim().toLowerCase();
      if(!__UTF8_LABELS.has(normalized))
        throw new RangeError("TextDecoder only supports utf-8 labels (received "+JSON.stringify(label)+").");
      if(options!==undefined&&options!==null&&typeof options!=="object")
        throw new TypeError("TextDecoder options must be an object.");
      __decoders.set(this,{
        encoding:"utf-8",
        fatal:Boolean(options&&options.fatal),
        ignoreBOM:Boolean(options&&options.ignoreBOM),
        needed:0,
        codePoint:0,
        lower:0x80,
        upper:0xbf,
        pendingLength:0,
        bomSeen:false,
      });
    }
    get encoding(){
      return __decoderState(this).encoding;
    }
    get fatal(){
      return __decoderState(this).fatal;
    }
    get ignoreBOM(){
      return __decoderState(this).ignoreBOM;
    }
    decode(input=undefined,options=undefined){
      const state=__decoderState(this);
      if(options!==undefined&&options!==null&&typeof options!=="object")
        throw new TypeError("TextDecoder.prototype.decode options must be an object.");
      const stream=Boolean(options&&options.stream);
      let bytes;
      if(input===undefined){
        bytes=new Uint8Array(0);
      }else if(input instanceof ArrayBuffer){
        bytes=new Uint8Array(input);
      }else if(ArrayBuffer.isView(input)){
        bytes=new Uint8Array(input.buffer,input.byteOffset,input.byteLength);
      }else{
        throw new TypeError("TextDecoder.prototype.decode input must be an ArrayBuffer or view.");
      }
      if(bytes.byteLength+state.pendingLength>__TEXT_MAX_BYTES)
        throw new RangeError("TextDecoder input exceeds the "+__TEXT_MAX_BYTES+"-byte limit.");
      let {needed,codePoint,lower,upper,pendingLength,bomSeen}=state;
      const parts=[];
      let chunk="";
      const pushChar=str=>{
        chunk+=str;
        if(chunk.length>=4096){
          parts.push(chunk);
          chunk="";
        }
      };
      const emit=cp=>{
        if(!bomSeen){
          bomSeen=true;
          if(!state.ignoreBOM&&cp===0xfeff) return;
        }
        pushChar(cp<=0xffff?String.fromCharCode(cp):String.fromCodePoint(cp));
      };
      const flushError=()=>{
        needed=0;
        lower=0x80;
        upper=0xbf;
        pendingLength=0;
        if(state.fatal) throw new TypeError("The encoded data was not valid UTF-8.");
        bomSeen=true;
        pushChar("\uFFFD");
      };
      try{
        for(let i=0;i<bytes.byteLength;i++){
          const byte=bytes[i];
          if(needed===0){
            if(byte<=0x7f){
              emit(byte);
            }else if(byte>=0xc2&&byte<=0xdf){
              needed=1;
              codePoint=byte&0x1f;
              pendingLength=1;
            }else if(byte>=0xe0&&byte<=0xef){
              if(byte===0xe0) lower=0xa0;
              else if(byte===0xed) upper=0x9f;
              needed=2;
              codePoint=byte&0x0f;
              pendingLength=1;
            }else if(byte>=0xf0&&byte<=0xf4){
              if(byte===0xf0) lower=0x90;
              else if(byte===0xf4) upper=0x8f;
              needed=3;
              codePoint=byte&0x07;
              pendingLength=1;
            }else{
              flushError();
            }
            continue;
          }
          if(byte<lower||byte>upper){
            flushError();
            i--;
            continue;
          }
          lower=0x80;
          upper=0xbf;
          codePoint=(codePoint<<6)|(byte&0x3f);
          pendingLength++;
          if(pendingLength===needed+1){
            needed=0;
            pendingLength=0;
            emit(codePoint);
          }
        }
        if(!stream&&needed>0) flushError();
      }catch(error){
        state.needed=0;
        state.codePoint=0;
        state.lower=0x80;
        state.upper=0xbf;
        state.pendingLength=0;
        state.bomSeen=false;
        throw error;
      }
      if(stream){
        state.needed=needed;
        state.codePoint=codePoint;
        state.lower=lower;
        state.upper=upper;
        state.pendingLength=pendingLength;
        state.bomSeen=bomSeen;
      }else{
        state.needed=0;
        state.codePoint=0;
        state.lower=0x80;
        state.upper=0xbf;
        state.pendingLength=0;
        state.bomSeen=false;
      }
      if(chunk.length>0) parts.push(chunk);
      return parts.join("");
    }
  }
  Object.defineProperty(TextDecoder.prototype,Symbol.toStringTag,{value:"TextDecoder",configurable:true});
  const __nativeBtoa=typeof globalThis.btoa==="function"?globalThis.btoa:undefined;
  const __nativeAtob=typeof globalThis.atob==="function"?globalThis.atob:undefined;
  const __b64Chars="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const __invalidCharacterError=message=>{
    const err=new Error(message);
    err.name="InvalidCharacterError";
    return err;
  };
  function btoa(data){
    if(arguments.length<1) throw new TypeError("btoa requires 1 argument.");
    const text=String(data);
    if(text.length>__BTOA_MAX_CHARS)
      throw new RangeError("btoa input exceeds the "+__BTOA_MAX_CHARS+"-character limit.");
    if(__nativeBtoa) return __nativeBtoa(text);
    const len=text.length;
    const chunks=[];
    for(let i=0;i<len;i+=3){
      const c1=text.charCodeAt(i);
      const has2=i+1<len;
      const c2=has2?text.charCodeAt(i+1):0;
      const has3=i+2<len;
      const c3=has3?text.charCodeAt(i+2):0;
      if(c1>0xff||c2>0xff||c3>0xff)
        throw __invalidCharacterError("The string to be encoded contains characters outside of the Latin1 range.");
      const n=(c1<<16)|(c2<<8)|c3;
      chunks.push(
        __b64Chars[(n>>18)&63]+
        __b64Chars[(n>>12)&63]+
        (has2?__b64Chars[(n>>6)&63]:"=")+
        (has3?__b64Chars[n&63]:"="),
      );
    }
    return chunks.join("");
  }
  function atob(encoded){
    if(arguments.length<1) throw new TypeError("atob requires 1 argument.");
    const text=String(encoded);
    if(text.length>__ATOB_MAX_CHARS)
      throw new RangeError("atob input exceeds the "+__ATOB_MAX_CHARS+"-character limit.");
    if(__nativeAtob) return __nativeAtob(text);
    const cleaned=text.replace(/[\t\n\f\r ]+/g,"");
    if(cleaned.length===0) return "";
    if(cleaned.length%4===1)
      throw __invalidCharacterError("The string to be decoded is not correctly encoded.");
    const padded=cleaned.length%4===0?cleaned:cleaned+"====".slice(cleaned.length%4);
    if(/=[^=]/.test(padded))
      throw __invalidCharacterError("The string to be decoded is not correctly encoded.");
    const out=[];
    for(let i=0;i<padded.length;i+=4){
      const a=__b64Chars.indexOf(padded[i]);
      const b=__b64Chars.indexOf(padded[i+1]);
      const c=padded[i+2]==="="?-1:__b64Chars.indexOf(padded[i+2]);
      const d=padded[i+3]==="="?-1:__b64Chars.indexOf(padded[i+3]);
      if(a<0||b<0||(padded[i+2]!=="="&&c<0)||(padded[i+3]!=="="&&d<0))
        throw __invalidCharacterError("The string to be decoded is not correctly encoded.");
      if(c<0&&d>=0)
        throw __invalidCharacterError("The string to be decoded is not correctly encoded.");
      const n=(a<<18)|(b<<12)|((c<0?0:c)<<6)|(d<0?0:d);
      out.push(String.fromCharCode((n>>16)&0xff));
      if(c>=0) out.push(String.fromCharCode((n>>8)&0xff));
      if(d>=0) out.push(String.fromCharCode(n&0xff));
    }
    return out.join("");
  }
  const __BUFFER_MAX_BYTES=__TEXT_MAX_BYTES;
  const __b64UrlChars="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const __hexChars="0123456789abcdef";
  const __b64Lookup=(()=>{
    const t=new Int8Array(128).fill(-1);
    for(let i=0;i<__b64Chars.length;i++) t[__b64Chars.charCodeAt(i)]=i;
    t[45]=62;
    t[95]=63;
    return t;
  })();
  const __hexVal=code=>{
    if(code>=48&&code<=57) return code-48;
    if(code>=65&&code<=70) return code-55;
    if(code>=97&&code<=102) return code-87;
    return -1;
  };
  const __normalizeEncoding=encoding=>{
    if(encoding===undefined||encoding==="") return "utf8";
    if(typeof encoding!=="string") return null;
    switch(encoding.toLowerCase()){
      case "utf8":
      case "utf-8":
        return "utf8";
      case "base64":
        return "base64";
      case "base64url":
        return "base64url";
      case "hex":
        return "hex";
      case "latin1":
      case "binary":
        return "latin1";
      case "ascii":
        return "ascii";
      default:
        return null;
    }
  };
  const __requireEncoding=encoding=>{
    const enc=__normalizeEncoding(encoding);
    if(enc===null) throw new TypeError("Unknown encoding: "+String(encoding));
    return enc;
  };
  const __encodeBase64Bytes=(bytes,urlSafe)=>{
    const chars=urlSafe?__b64UrlChars:__b64Chars;
    const len=bytes.byteLength;
    const parts=[];
    let chunk="";
    for(let i=0;i<len;i+=3){
      const b1=bytes[i];
      const has2=i+1<len;
      const b2=has2?bytes[i+1]:0;
      const has3=i+2<len;
      const b3=has3?bytes[i+2]:0;
      const n=(b1<<16)|(b2<<8)|b3;
      chunk+=chars[(n>>18)&63]+chars[(n>>12)&63]+(has2?chars[(n>>6)&63]:(urlSafe?"":"="))+(has3?chars[n&63]:(urlSafe?"":"="));
      if(chunk.length>=4096){
        parts.push(chunk);
        chunk="";
      }
    }
    if(chunk.length>0) parts.push(chunk);
    return parts.join("");
  };
  const __decodeBase64Bytes=(text,sink)=>{
    const len=text.length;
    let count=0;
    let written=0;
    let buf=0;
    for(let i=0;i<len;i++){
      const code=text.charCodeAt(i);
      if(code===61) break;
      if(code>=128) continue;
      const val=__b64Lookup[code];
      if(val<0) continue;
      buf=(buf<<6)|val;
      count++;
      if(count===4){
        if(written+3>__BUFFER_MAX_BYTES)
          throw new RangeError("Buffer output exceeds the "+__BUFFER_MAX_BYTES+"-byte limit.");
        if(sink!==null){
          sink[written]=(buf>>16)&0xff;
          sink[written+1]=(buf>>8)&0xff;
          sink[written+2]=buf&0xff;
        }
        written+=3;
        buf=0;
        count=0;
      }
    }
    if(count===2){
      if(written+1>__BUFFER_MAX_BYTES)
        throw new RangeError("Buffer output exceeds the "+__BUFFER_MAX_BYTES+"-byte limit.");
      if(sink!==null) sink[written]=(buf>>4)&0xff;
      written+=1;
    }else if(count===3){
      if(written+2>__BUFFER_MAX_BYTES)
        throw new RangeError("Buffer output exceeds the "+__BUFFER_MAX_BYTES+"-byte limit.");
      if(sink!==null){
        sink[written]=(buf>>10)&0xff;
        sink[written+1]=(buf>>2)&0xff;
      }
      written+=2;
    }
    return written;
  };
  const __decodeHexBytes=(text,sink)=>{
    const pairs=text.length>>>1;
    let written=0;
    for(let i=0;i<pairs;i++){
      const hi=__hexVal(text.charCodeAt(i*2));
      const lo=__hexVal(text.charCodeAt(i*2+1));
      if(hi<0||lo<0) break;
      if(written+1>__BUFFER_MAX_BYTES)
        throw new RangeError("Buffer output exceeds the "+__BUFFER_MAX_BYTES+"-byte limit.");
      if(sink!==null) sink[written]=(hi<<4)|lo;
      written++;
    }
    return written;
  };
  const __bytesFromString=(text,encoding)=>{
    const enc=__requireEncoding(encoding);
    if(enc==="utf8"){
      if(text.length>__BUFFER_MAX_BYTES)
        throw new RangeError("Buffer input exceeds the "+__BUFFER_MAX_BYTES+"-character limit.");
      const {written}=__writeUtf8(text,null,__BUFFER_MAX_BYTES);
      const out=new Buffer(written);
      __writeUtf8(text,out,written);
      return out;
    }
    if(enc==="base64"||enc==="base64url"){
      const written=__decodeBase64Bytes(text,null);
      const out=new Buffer(written);
      __decodeBase64Bytes(text,out);
      return out;
    }
    if(enc==="hex"){
      const written=__decodeHexBytes(text,null);
      const out=new Buffer(written);
      __decodeHexBytes(text,out);
      return out;
    }
    if(text.length>__BUFFER_MAX_BYTES)
      throw new RangeError("Buffer output exceeds the "+__BUFFER_MAX_BYTES+"-byte limit.");
    const out=new Buffer(text.length);
    for(let i=0;i<text.length;i++) out[i]=text.charCodeAt(i)&0xff;
    return out;
  };
  const __validateSize=size=>{
    if(typeof size!=="number")
      throw new TypeError("The 'size' argument must be of type number.");
    if(!Number.isFinite(size)||!Number.isInteger(size)||size<0||size>__BUFFER_MAX_BYTES)
      throw new RangeError("The value of 'size' is out of range. It must be an integer between 0 and "+__BUFFER_MAX_BYTES+".");
    return size;
  };
  const __utf8BufferDecoder=new TextDecoder("utf-8",{ignoreBOM:true});
  const __clampIndex=(idx,len,fallback)=>{
    if(idx===undefined) return fallback;
    let n=Math.trunc(Number(idx));
    if(Number.isNaN(n)) return fallback;
    if(n<0) n=Math.max(0,len+n);
    return Math.min(len,n);
  };
  class Buffer extends Uint8Array{
    static get [Symbol.species](){
      return Buffer;
    }
    static isBuffer(value){
      return value instanceof Buffer;
    }
    static isEncoding(encoding){
      return typeof encoding==="string"&&__normalizeEncoding(encoding)!==null;
    }
    static byteLength(value,encoding){
      if(typeof value==="string"){
        const enc=__requireEncoding(encoding);
        if(enc==="utf8"){
          if(value.length>__BUFFER_MAX_BYTES)
            throw new RangeError("Buffer input exceeds the "+__BUFFER_MAX_BYTES+"-character limit.");
          return __writeUtf8(value,null,__BUFFER_MAX_BYTES).written;
        }
        if(enc==="base64"||enc==="base64url") return __decodeBase64Bytes(value,null);
        if(enc==="hex") return value.length>>>1;
        return value.length;
      }
      if(ArrayBuffer.isView(value)||value instanceof ArrayBuffer||(typeof SharedArrayBuffer!=="undefined"&&value instanceof SharedArrayBuffer))
        return value.byteLength;
      throw new TypeError("The 'string' argument must be of type string or an instance of Buffer or ArrayBuffer.");
    }
    static alloc(size,fill,encoding){
      const n=__validateSize(size);
      const out=new Buffer(n);
      if(fill!==undefined&&n>0){
        if(typeof fill==="number"){
          out.fill(fill&0xff);
        }else if(typeof fill==="string"){
          const pattern=__bytesFromString(fill,encoding);
          if(pattern.byteLength>0){
            for(let i=0;i<n;i++) out[i]=pattern[i%pattern.byteLength];
          }
        }else if(ArrayBuffer.isView(fill)){
          const view=new Uint8Array(fill.buffer,fill.byteOffset,fill.byteLength);
          if(view.byteLength>0){
            for(let i=0;i<n;i++) out[i]=view[i%view.byteLength];
          }
        }else if(typeof fill==="boolean"){
          out.fill(fill?1:0);
        }
      }
      return out;
    }
    static allocUnsafe(size){
      return new Buffer(__validateSize(size));
    }
    static allocUnsafeSlow(size){
      return new Buffer(__validateSize(size));
    }
    static from(value,encodingOrOffset,length){
      if(typeof value==="string") return __bytesFromString(value,encodingOrOffset);
      if(value instanceof ArrayBuffer||(typeof SharedArrayBuffer!=="undefined"&&value instanceof SharedArrayBuffer)){
        const offset=encodingOrOffset===undefined?0:Math.trunc(Number(encodingOrOffset));
        if(!Number.isFinite(offset)||offset<0||offset>value.byteLength)
          throw new RangeError("The value of 'byteOffset' is out of range.");
        const maxLen=value.byteLength-offset;
        const byteLen=length===undefined?maxLen:Math.trunc(Number(length));
        if(!Number.isFinite(byteLen)||byteLen<0||byteLen>maxLen)
          throw new RangeError("The value of 'length' is out of range.");
        if(byteLen>__BUFFER_MAX_BYTES)
          throw new RangeError("Buffer size exceeds the "+__BUFFER_MAX_BYTES+"-byte limit.");
        return new Buffer(value,offset,byteLen);
      }
      if(ArrayBuffer.isView(value)){
        if(value instanceof Uint8Array){
          if(value.byteLength>__BUFFER_MAX_BYTES)
            throw new RangeError("Buffer size exceeds the "+__BUFFER_MAX_BYTES+"-byte limit.");
          const out=new Buffer(value.byteLength);
          out.set(value);
          return out;
        }
        if(typeof value.length==="number"){
          const len=__validateSize(value.length);
          const out=new Buffer(len);
          for(let i=0;i<len;i++) out[i]=Number(value[i])&0xff;
          return out;
        }
        if(value.byteLength>__BUFFER_MAX_BYTES)
          throw new RangeError("Buffer size exceeds the "+__BUFFER_MAX_BYTES+"-byte limit.");
        const out=new Buffer(value.byteLength);
        out.set(new Uint8Array(value.buffer,value.byteOffset,value.byteLength));
        return out;
      }
      if(value!==null&&typeof value==="object"){
        if(value.type==="Buffer"&&Array.isArray(value.data))
          return Buffer.from(value.data);
        if(typeof value.length==="number"){
          const len=Math.max(0,Math.trunc(value.length));
          if(!Number.isFinite(len)||len>__BUFFER_MAX_BYTES)
            throw new RangeError("Buffer size exceeds the "+__BUFFER_MAX_BYTES+"-byte limit.");
          const out=new Buffer(len);
          for(let i=0;i<len;i++) out[i]=Number(value[i])&0xff;
          return out;
        }
        if(typeof value.valueOf==="function"){
          const primitive=value.valueOf();
          if(primitive!==value) return Buffer.from(primitive,encodingOrOffset,length);
        }
        if(typeof value[Symbol.toPrimitive]==="function"){
          const primitive=value[Symbol.toPrimitive]("string");
          if(typeof primitive==="string") return __bytesFromString(primitive,encodingOrOffset);
        }
      }
      throw new TypeError("The first argument must be of type string or an instance of Buffer, ArrayBuffer, or Array or an Array-like Object.");
    }
    static concat(list,totalLength){
      if(!Array.isArray(list))
        throw new TypeError("The 'list' argument must be an instance of Array.");
      let computed=0;
      for(let i=0;i<list.length;i++){
        const item=list[i];
        if(!(item instanceof Uint8Array))
          throw new TypeError("The 'list["+i+"]' argument must be an instance of Buffer or Uint8Array.");
        computed+=item.byteLength;
      }
      const len=totalLength===undefined?computed:__validateSize(totalLength);
      if(len>__BUFFER_MAX_BYTES)
        throw new RangeError("Buffer size exceeds the "+__BUFFER_MAX_BYTES+"-byte limit.");
      const out=new Buffer(len);
      let offset=0;
      for(let i=0;i<list.length&&offset<len;i++){
        const item=list[i];
        const take=Math.min(item.byteLength,len-offset);
        out.set(take===item.byteLength?item:item.subarray(0,take),offset);
        offset+=take;
      }
      return out;
    }
    static compare(a,b){
      if(!(a instanceof Uint8Array)||!(b instanceof Uint8Array))
        throw new TypeError("Buffer.compare arguments must be instances of Buffer or Uint8Array.");
      if(a===b) return 0;
      const len=Math.min(a.byteLength,b.byteLength);
      for(let i=0;i<len;i++){
        if(a[i]!==b[i]) return a[i]<b[i]?-1:1;
      }
      return a.byteLength===b.byteLength?0:(a.byteLength<b.byteLength?-1:1);
    }
    toString(encoding,start,end){
      const enc=__requireEncoding(encoding);
      const from=__clampIndex(start,this.byteLength,0);
      const to=Math.max(from,__clampIndex(end,this.byteLength,this.byteLength));
      const view=from===0&&to===this.byteLength?this:new Uint8Array(this.buffer,this.byteOffset+from,to-from);
      if(enc==="utf8") return __utf8BufferDecoder.decode(view);
      if(enc==="base64") return __encodeBase64Bytes(view,false);
      if(enc==="base64url") return __encodeBase64Bytes(view,true);
      if(enc==="hex"){
        const parts=[];
        let chunk="";
        for(let i=0;i<view.byteLength;i++){
          const b=view[i];
          chunk+=__hexChars[b>>4]+__hexChars[b&0xf];
          if(chunk.length>=4096){
            parts.push(chunk);
            chunk="";
          }
        }
        if(chunk.length>0) parts.push(chunk);
        return parts.join("");
      }
      const mask=enc==="ascii"?0x7f:0xff;
      const parts=[];
      let chunk="";
      for(let i=0;i<view.byteLength;i++){
        chunk+=String.fromCharCode(view[i]&mask);
        if(chunk.length>=4096){
          parts.push(chunk);
          chunk="";
        }
      }
      if(chunk.length>0) parts.push(chunk);
      return parts.join("");
    }
    subarray(start,end){
      const view=Uint8Array.prototype.subarray.call(this,start,end);
      return new Buffer(view.buffer,view.byteOffset,view.byteLength);
    }
    slice(start,end){
      return this.subarray(start,end);
    }
    equals(other){
      if(!(other instanceof Uint8Array))
        throw new TypeError("The 'otherBuffer' argument must be an instance of Buffer or Uint8Array.");
      return Buffer.compare(this,other)===0;
    }
    compare(target,targetStart,targetEnd,sourceStart,sourceEnd){
      if(!(target instanceof Uint8Array))
        throw new TypeError("The 'target' argument must be an instance of Buffer or Uint8Array.");
      const tStart=__clampIndex(targetStart,target.byteLength,0);
      const tEnd=Math.max(tStart,__clampIndex(targetEnd,target.byteLength,target.byteLength));
      const sStart=__clampIndex(sourceStart,this.byteLength,0);
      const sEnd=Math.max(sStart,__clampIndex(sourceEnd,this.byteLength,this.byteLength));
      return Buffer.compare(this.subarray(sStart,sEnd),target.subarray(tStart,tEnd));
    }
    copy(target,targetStart=0,sourceStart=0,sourceEnd=this.byteLength){
      if(!(target instanceof Uint8Array))
        throw new TypeError("The 'target' argument must be an instance of Buffer or Uint8Array.");
      const tStart=__clampIndex(targetStart,target.byteLength,0);
      const sStart=__clampIndex(sourceStart,this.byteLength,0);
      const sEnd=Math.max(sStart,__clampIndex(sourceEnd,this.byteLength,this.byteLength));
      const count=Math.min(sEnd-sStart,target.byteLength-tStart);
      if(count<=0) return 0;
      target.set(new Uint8Array(this.buffer,this.byteOffset+sStart,count),tStart);
      return count;
    }
    write(string,offset,length,encoding){
      if(typeof string!=="string")
        throw new TypeError("The 'string' argument must be of type string.");
      let off=0;
      let len=this.byteLength;
      let enc="utf8";
      if(offset===undefined){
        enc="utf8";
      }else if(typeof offset==="string"){
        enc=offset;
      }else{
        off=__clampIndex(offset,this.byteLength,0);
        if(typeof length==="string"){
          enc=length;
          len=this.byteLength-off;
        }else{
          len=length===undefined?this.byteLength-off:Math.max(0,Math.min(Math.trunc(Number(length)),this.byteLength-off));
          if(encoding!==undefined) enc=encoding;
        }
      }
      const bytes=__bytesFromString(string,enc);
      const count=Math.min(bytes.byteLength,len);
      if(count>0) this.set(bytes.subarray(0,count),off);
      return count;
    }
    toJSON(){
      return {type:"Buffer",data:Array.from(this)};
    }
  }
  Object.defineProperties(globalThis,{
    TextEncoder:{value:TextEncoder,writable:true,configurable:true,enumerable:true},
    TextDecoder:{value:TextDecoder,writable:true,configurable:true,enumerable:true},
    btoa:{value:btoa,writable:true,configurable:true,enumerable:true},
    atob:{value:atob,writable:true,configurable:true,enumerable:true},
    Buffer:{value:Buffer,writable:true,configurable:true,enumerable:true},
  });
})();
`
