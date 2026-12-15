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
      return Object.freeze(identify({path,...__record(options,["expected"])}));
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
  __record(value,outputs?["alias","path","mode","expected"]:["alias","path","mode"]);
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
  if(timeoutMs!==undefined && timeoutMs!==0)
    throw new TypeError("Use wait(handle) to wait or wait(job, {timeoutMs:0}) to check its receipt.");
  if("taskId" in id){
    if(timeoutMs===0) throw new TypeError("Use work() for a nonblocking child Task status.");
    for await(const outcome of tools.tasks.asCompleted([id])) return outcome;
    throw new Error("No terminal child Task outcome was confirmed.");
  }
  if(timeoutMs===0) return __jobs("lookup",id);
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
const __command=(selector,select)=>(command,options={})=>{
  __assertPlainData(command,"Command");
  const shell=__commandText(command);
  const {place,inputs,outputs,sandbox,detached,stdin,tty,...needs}=__record(options,
    ["place","inputs","outputs","sandbox","detached","stdin","tty","require","prefer","resources"],
    "run_refused: Unsupported run() options. Use place, inputs, outputs, sandbox, detached, stdin, tty, require, prefer or resources. A command cannot disable Place restrictions.");
  if((sandbox!==undefined && typeof sandbox!=="boolean")||(detached!==undefined && typeof detached!=="boolean"))
    throw new TypeError("run_refused: sandbox and detached take booleans.");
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
    return __jobs("run",request).then(({receiptId})=>{
      const handle=Object.freeze(__handle({receiptId}));
      return detached ? handle : __wait(handle);
    });
  }
  const launch=chosen=>{
    const request={command:shell};
    if(chosen!==undefined)request.place=chosen;
    if(stdin!==undefined)request.stdin=stdin;
    if(tty!==undefined)request.tty=tty;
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
   const {goal,placement,place,key}=__record(input,["goal","placement","place","key"]);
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
