#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include "quickjs.h"

/* Host imports (provided by the TS Worker host; zero ambient WASI access) */
__attribute__((import_module("env"), import_name("cryo_on_call")))
extern void cryo_on_call(uint32_t call_id, const char *tool_ptr, uint32_t tool_len, const char *args_ptr, uint32_t args_len);

__attribute__((import_module("env"), import_name("cryo_on_console")))
extern void cryo_on_console(uint32_t level, const char *msg_ptr, uint32_t msg_len);

__attribute__((import_module("env"), import_name("cryo_should_interrupt")))
extern int32_t cryo_should_interrupt(void);

/* Synchronous host call:
 * Returns:
 *   0 = undefined
 *   1 = UTF-8 string allocated via cryo_alloc in (*out_ptr, *out_len); C frees it
 *  -1 = throw Error with UTF-8 message allocated via cryo_alloc in (*out_ptr, *out_len); C frees it
 */
__attribute__((import_module("env"), import_name("cryo_on_sync_call")))
extern int32_t cryo_on_sync_call(
  const char *name_ptr, uint32_t name_len,
  const char *args_ptr, uint32_t args_len,
  uint32_t *out_ptr, uint32_t *out_len
);

enum {
  CRYO_STATUS_IDLE = 0,
  CRYO_STATUS_PENDING = 1,
  CRYO_STATUS_COMPLETED = 2,
  CRYO_STATUS_ERROR = 3,
};

/* All runtime state lives strictly inside WASM linear memory (.bss/.data + heap). */
static JSRuntime *g_rt = NULL;
static JSContext *g_ctx = NULL;
static JSValue g_call_table = JS_UNDEFINED;
static uint32_t g_next_call_id = 1;
static uint32_t g_pending_calls = 0;
static int32_t g_status = CRYO_STATUS_IDLE;
static char *g_result_buf = NULL;
static uint32_t g_result_len = 0;

static void clear_result(void) {
  if (g_result_buf != NULL) {
    free(g_result_buf);
    g_result_buf = NULL;
  }
  g_result_len = 0;
}

static void set_result_bytes(const char *data, size_t len) {
  clear_result();
  g_result_buf = (char *)malloc(len + 1);
  if (g_result_buf == NULL) {
    g_result_len = 0;
    return;
  }
  if (len > 0 && data != NULL) {
    memcpy(g_result_buf, data, len);
  }
  g_result_buf[len] = '\0';
  g_result_len = (uint32_t)len;
}

static void set_error_json(JSContext *ctx, JSValueConst exc) {
  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) {
    const char *fallback = "{\"name\":\"Error\",\"message\":\"Out of memory formatting exception\",\"stack\":\"\"}";
    set_result_bytes(fallback, strlen(fallback));
    g_status = CRYO_STATUS_ERROR;
    return;
  }

  JSValue name = JS_GetPropertyStr(ctx, exc, "name");
  JSValue message = JS_GetPropertyStr(ctx, exc, "message");
  JSValue stack = JS_GetPropertyStr(ctx, exc, "stack");

  if (JS_IsUndefined(name) || JS_IsNull(name) || JS_IsException(name)) {
    JS_FreeValue(ctx, name);
    name = JS_NewString(ctx, "Error");
  }
  if (JS_IsUndefined(message) || JS_IsNull(message) || JS_IsException(message)) {
    JS_FreeValue(ctx, message);
    const char *s = JS_ToCString(ctx, exc);
    message = JS_NewString(ctx, s ? s : "Unknown error");
    if (s) JS_FreeCString(ctx, s);
  }
  if (JS_IsUndefined(stack) || JS_IsNull(stack) || JS_IsException(stack)) {
    JS_FreeValue(ctx, stack);
    stack = JS_NewString(ctx, "");
  }

  JS_SetPropertyStr(ctx, obj, "name", name);
  JS_SetPropertyStr(ctx, obj, "message", message);
  JS_SetPropertyStr(ctx, obj, "stack", stack);

  JSValue json = JS_JSONStringify(ctx, obj, JS_UNDEFINED, JS_UNDEFINED);
  JS_FreeValue(ctx, obj);

  if (JS_IsException(json) || !JS_IsString(json)) {
    JS_FreeValue(ctx, json);
    const char *fallback = "{\"name\":\"Error\",\"message\":\"Failed to serialize exception\",\"stack\":\"\"}";
    set_result_bytes(fallback, strlen(fallback));
  } else {
    size_t len = 0;
    const char *str = JS_ToCStringLen(ctx, &len, json);
    if (str != NULL) {
      set_result_bytes(str, len);
      JS_FreeCString(ctx, str);
    } else {
      const char *fallback = "{\"name\":\"Error\",\"message\":\"Failed to read exception string\",\"stack\":\"\"}";
      set_result_bytes(fallback, strlen(fallback));
    }
    JS_FreeValue(ctx, json);
  }

  g_status = CRYO_STATUS_ERROR;
}

static int cryo_interrupt_handler(JSContext *ctx, void *opaque) {
  (void)ctx;
  (void)opaque;
  return cryo_should_interrupt() != 0 ? 1 : 0;
}

/* __cryoCall(toolName: string, argsJson: string) -> Promise<any> */
static JSValue js_cryo_call(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 2) {
    return JS_ThrowTypeError(ctx, "__cryoCall requires (toolName, argsJson)");
  }

  size_t tool_len = 0;
  const char *tool_str = JS_ToCStringLen(ctx, &tool_len, argv[0]);
  if (tool_str == NULL) return JS_EXCEPTION;

  size_t args_len = 0;
  const char *args_str = JS_ToCStringLen(ctx, &args_len, argv[1]);
  if (args_str == NULL) {
    JS_FreeCString(ctx, tool_str);
    return JS_EXCEPTION;
  }

  JSValue resolving[2];
  JSValue promise = JS_NewPromiseCapability(ctx, resolving);
  if (JS_IsException(promise)) {
    JS_FreeCString(ctx, tool_str);
    JS_FreeCString(ctx, args_str);
    return JS_EXCEPTION;
  }

  JSValue pair = JS_NewArray(ctx);
  if (JS_IsException(pair)) {
    JS_FreeValue(ctx, resolving[0]);
    JS_FreeValue(ctx, resolving[1]);
    JS_FreeValue(ctx, promise);
    JS_FreeCString(ctx, tool_str);
    JS_FreeCString(ctx, args_str);
    return JS_EXCEPTION;
  }
  JS_SetPropertyUint32(ctx, pair, 0, resolving[0]);
  JS_SetPropertyUint32(ctx, pair, 1, resolving[1]);

  uint32_t call_id = g_next_call_id++;
  if (JS_SetPropertyUint32(ctx, g_call_table, call_id, pair) < 0) {
    JS_FreeValue(ctx, promise);
    JS_FreeCString(ctx, tool_str);
    JS_FreeCString(ctx, args_str);
    return JS_EXCEPTION;
  }

  g_pending_calls++;
  cryo_on_call(call_id, tool_str, (uint32_t)tool_len, args_str, (uint32_t)args_len);

  JS_FreeCString(ctx, tool_str);
  JS_FreeCString(ctx, args_str);
  return promise;
}

/* __cryoSyncCall(name: string, args?: string) -> string | undefined */
static JSValue js_cryo_sync_call(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "__cryoSyncCall requires (name, args?)");
  }

  size_t name_len = 0;
  const char *name_str = JS_ToCStringLen(ctx, &name_len, argv[0]);
  if (name_str == NULL) return JS_EXCEPTION;

  size_t args_len = 0;
  const char *args_str = NULL;
  if (argc >= 2 && !JS_IsUndefined(argv[1])) {
    args_str = JS_ToCStringLen(ctx, &args_len, argv[1]);
    if (args_str == NULL) {
      JS_FreeCString(ctx, name_str);
      return JS_EXCEPTION;
    }
  }

  uint32_t out_ptr = 0;
  uint32_t out_len = 0;
  int32_t rc = cryo_on_sync_call(
    name_str, (uint32_t)name_len,
    args_str ? args_str : "", (uint32_t)args_len,
    &out_ptr, &out_len
  );

  JS_FreeCString(ctx, name_str);
  if (args_str != NULL) JS_FreeCString(ctx, args_str);

  if (rc == 0) {
    if (out_ptr != 0) free((void *)(uintptr_t)out_ptr);
    return JS_UNDEFINED;
  }
  if (rc == 1) {
    JSValue str = JS_NewStringLen(
      ctx,
      out_ptr != 0 ? (const char *)(uintptr_t)out_ptr : "",
      (size_t)out_len
    );
    if (out_ptr != 0) free((void *)(uintptr_t)out_ptr);
    return str;
  }

  JSValue err = JS_NewError(ctx);
  const char *fallback = "Host sync call failed";
  JSValue msg = JS_NewStringLen(
    ctx,
    out_ptr != 0 ? (const char *)(uintptr_t)out_ptr : fallback,
    out_ptr != 0 ? (size_t)out_len : strlen(fallback)
  );
  if (out_ptr != 0) free((void *)(uintptr_t)out_ptr);
  JS_SetPropertyStr(ctx, err, "message", msg);
  return JS_Throw(ctx, err);
}

/* __cryoConsole(level: number, text: string) -> void */
static JSValue js_cryo_console(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 2) return JS_UNDEFINED;

  uint32_t level = 0;
  JS_ToUint32(ctx, &level, argv[0]);

  size_t len = 0;
  const char *msg = JS_ToCStringLen(ctx, &len, argv[1]);
  if (msg != NULL) {
    cryo_on_console(level, msg, (uint32_t)len);
    JS_FreeCString(ctx, msg);
  }
  return JS_UNDEFINED;
}

static JSValue js_on_fulfilled(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc > 0 && JS_IsString(argv[0])) {
    size_t len = 0;
    const char *str = JS_ToCStringLen(ctx, &len, argv[0]);
    if (str != NULL) {
      set_result_bytes(str, len);
      JS_FreeCString(ctx, str);
      g_status = CRYO_STATUS_COMPLETED;
      return JS_UNDEFINED;
    }
  }
  if (argc > 0 && !JS_IsUndefined(argv[0])) {
    JSValue json = JS_JSONStringify(ctx, argv[0], JS_UNDEFINED, JS_UNDEFINED);
    if (!JS_IsException(json) && JS_IsString(json)) {
      size_t len = 0;
      const char *str = JS_ToCStringLen(ctx, &len, json);
      if (str != NULL) {
        set_result_bytes(str, len);
        JS_FreeCString(ctx, str);
      }
      JS_FreeValue(ctx, json);
      g_status = CRYO_STATUS_COMPLETED;
      return JS_UNDEFINED;
    }
    JS_FreeValue(ctx, json);
  }
  set_result_bytes("", 0);
  g_status = CRYO_STATUS_COMPLETED;
  return JS_UNDEFINED;
}

static JSValue js_on_rejected(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc > 0) {
    set_error_json(ctx, argv[0]);
  } else {
    const char *fallback = "{\"name\":\"Error\",\"message\":\"Promise rejected\",\"stack\":\"\"}";
    set_result_bytes(fallback, strlen(fallback));
    g_status = CRYO_STATUS_ERROR;
  }
  return JS_UNDEFINED;
}

__attribute__((export_name("cryo_alloc")))
void *cryo_alloc(uint32_t size) {
  return malloc((size_t)size);
}

__attribute__((export_name("cryo_free")))
void cryo_free(void *ptr) {
  free(ptr);
}

__attribute__((export_name("cryo_init")))
int32_t cryo_init(uint32_t max_memory_bytes, uint32_t max_stack_bytes) {
  if (g_rt != NULL) return -1;

  g_rt = JS_NewRuntime();
  if (g_rt == NULL) return -2;

  if (max_memory_bytes > 0) {
    JS_SetMemoryLimit(g_rt, (size_t)max_memory_bytes);
  }
  if (max_stack_bytes > 0) {
    JS_SetMaxStackSize(g_rt, (size_t)max_stack_bytes);
  }
  JS_SetInterruptHandler(g_rt, cryo_interrupt_handler, NULL);

  g_ctx = JS_NewContext(g_rt);
  if (g_ctx == NULL) {
    JS_FreeRuntime(g_rt);
    g_rt = NULL;
    return -3;
  }

  g_call_table = JS_NewObject(g_ctx);
  if (JS_IsException(g_call_table)) {
    JS_FreeContext(g_ctx);
    JS_FreeRuntime(g_rt);
    g_ctx = NULL;
    g_rt = NULL;
    return -4;
  }

  JSValue global = JS_GetGlobalObject(g_ctx);
  JS_SetPropertyStr(g_ctx, global, "__cryoCall",
                    JS_NewCFunction(g_ctx, js_cryo_call, "__cryoCall", 2));
  JS_SetPropertyStr(g_ctx, global, "__cryoSyncCall",
                    JS_NewCFunction(g_ctx, js_cryo_sync_call, "__cryoSyncCall", 2));
  JS_SetPropertyStr(g_ctx, global, "__cryoConsole",
                    JS_NewCFunction(g_ctx, js_cryo_console, "__cryoConsole", 2));
  JS_FreeValue(g_ctx, global);

  g_next_call_id = 1;
  g_pending_calls = 0;
  g_status = CRYO_STATUS_IDLE;
  clear_result();
  return 0;
}

__attribute__((export_name("cryo_drain_jobs")))
int32_t cryo_drain_jobs(void) {
  if (g_rt == NULL || g_ctx == NULL) return -1;
  JS_UpdateStackTop(g_rt);

  JSContext *ctx1 = NULL;
  for (;;) {
    int err = JS_ExecutePendingJob(g_rt, &ctx1);
    if (err == 0) break;
    if (err < 0) {
      JSValue exc = JS_GetException(ctx1 ? ctx1 : g_ctx);
      set_error_json(ctx1 ? ctx1 : g_ctx, exc);
      JS_FreeValue(ctx1 ? ctx1 : g_ctx, exc);
      return g_status;
    }
  }
  return g_status;
}

static JSValue module_fulfilled(JSContext *ctx, JSValueConst receiver, int argc,
                                JSValueConst *argv, int magic, JSValueConst *data) {
  JSValue value = JS_GetPropertyStr(ctx, data[0], "default");
  if (JS_IsException(value)) {
    JSValue exc = JS_GetException(ctx);
    set_error_json(ctx, exc);
    JS_FreeValue(ctx, exc);
  } else {
    js_on_fulfilled(ctx, receiver, 1, &value);
    JS_FreeValue(ctx, value);
  }
  return JS_UNDEFINED;
}

enum eval_kind { SCRIPT, DEFINE_MODULE, START_MODULE };

static int32_t eval_source(const char *code_ptr, uint32_t code_len,
                           const char *filename_ptr, uint32_t filename_len,
                           enum eval_kind kind) {
  if (g_rt == NULL || g_ctx == NULL) return -1;
  JS_UpdateStackTop(g_rt);
  clear_result();
  g_status = CRYO_STATUS_PENDING;

  char filename[256];
  size_t fn_copy = filename_len < sizeof(filename) - 1 ? filename_len : sizeof(filename) - 1;
  if (fn_copy > 0 && filename_ptr != NULL) {
    memcpy(filename, filename_ptr, fn_copy);
  }
  filename[fn_copy] = '\0';
  if (fn_copy == 0) {
    strcpy(filename, "<cryo>");
  }

  /* QuickJS requires a null-terminated input buffer */
  char *buf = (char *)malloc((size_t)code_len + 1);
  if (buf == NULL) {
    const char *oom = "{\"name\":\"RangeError\",\"message\":\"Out of memory allocating script buffer\",\"stack\":\"\"}";
    set_result_bytes(oom, strlen(oom));
    g_status = CRYO_STATUS_ERROR;
    return g_status;
  }
  if (code_len > 0 && code_ptr != NULL) {
    memcpy(buf, code_ptr, code_len);
  }
  buf[code_len] = '\0';

  int flags = kind == SCRIPT
                ? JS_EVAL_TYPE_GLOBAL
                : JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY;
  JSValue val = JS_Eval(g_ctx, buf, (size_t)code_len, filename, flags);
  free(buf);

  if (JS_IsException(val)) {
    JSValue exc = JS_GetException(g_ctx);
    set_error_json(g_ctx, exc);
    JS_FreeValue(g_ctx, exc);
    return g_status;
  }

  JSValue module_ns = JS_UNDEFINED;
  if (kind == DEFINE_MODULE) {
    JS_FreeValue(g_ctx, val);
    return g_status = CRYO_STATUS_COMPLETED;
  }
  if (kind == START_MODULE) {
    JSModuleDef *entry = JS_VALUE_GET_PTR(val);
    val = JS_EvalFunction(g_ctx, val);
    if (!JS_IsException(val)) module_ns = JS_GetModuleNamespace(g_ctx, entry);
    if (JS_IsException(val) || JS_IsException(module_ns)) {
      JSValue exc = JS_GetException(g_ctx);
      set_error_json(g_ctx, exc);
      JS_FreeValue(g_ctx, exc);
      JS_FreeValue(g_ctx, val);
      return g_status;
    }
  }

  /* Check if result is a Promise (or thenable) */
  JSValue then_fn = JS_GetPropertyStr(g_ctx, val, "then");
  if (JS_IsFunction(g_ctx, then_fn)) {
    JSValue handlers[2];
    handlers[0] = kind == START_MODULE
      ? JS_NewCFunctionData(g_ctx, module_fulfilled, 1, 0, 1, &module_ns)
      : JS_NewCFunction(g_ctx, js_on_fulfilled, "onFulfilled", 1);
    JS_FreeValue(g_ctx, module_ns);
    handlers[1] = JS_NewCFunction(g_ctx, js_on_rejected, "onRejected", 1);
    JSValue chained = JS_Call(g_ctx, then_fn, val, 2, handlers);
    JS_FreeValue(g_ctx, handlers[0]);
    JS_FreeValue(g_ctx, handlers[1]);
    JS_FreeValue(g_ctx, then_fn);
    JS_FreeValue(g_ctx, val);
    if (JS_IsException(chained)) {
      JSValue exc = JS_GetException(g_ctx);
      set_error_json(g_ctx, exc);
      JS_FreeValue(g_ctx, exc);
      return g_status;
    }
    JS_FreeValue(g_ctx, chained);
    return cryo_drain_jobs();
  }

  JS_FreeValue(g_ctx, then_fn);
  JS_FreeValue(g_ctx, module_ns);
  JSValue argv_one[1] = { val };
  js_on_fulfilled(g_ctx, JS_UNDEFINED, 1, argv_one);
  JS_FreeValue(g_ctx, val);
  return g_status;
}

__attribute__((export_name("cryo_eval")))
int32_t cryo_eval(const char *code_ptr, uint32_t code_len,
                  const char *filename_ptr, uint32_t filename_len) {
  return eval_source(code_ptr, code_len, filename_ptr, filename_len, SCRIPT);
}

__attribute__((export_name("cryo_module")))
int32_t cryo_module(const char *code, uint32_t length, const char *name,
                    uint32_t name_len, int32_t start) {
  if (name == NULL || name_len == 0 || name_len >= 256 ||
      memchr(name, 0, name_len) != NULL) return -2;
  return eval_source(code, length, name, name_len,
                     start ? START_MODULE : DEFINE_MODULE);
}

__attribute__((export_name("cryo_resolve_call")))
int32_t cryo_resolve_call(uint32_t call_id, int32_t has_value, const char *json_ptr, uint32_t json_len) {
  if (g_rt == NULL || g_ctx == NULL) return -1;
  JS_UpdateStackTop(g_rt);

  JSValue pair = JS_GetPropertyUint32(g_ctx, g_call_table, call_id);
  if (!JS_IsArray(pair)) {
    JS_FreeValue(g_ctx, pair);
    return -2;
  }

  JSAtom atom = JS_NewAtomUInt32(g_ctx, call_id);
  JS_DeleteProperty(g_ctx, g_call_table, atom, 0);
  JS_FreeAtom(g_ctx, atom);
  if (g_pending_calls > 0) g_pending_calls--;

  JSValue resolve_fn = JS_GetPropertyUint32(g_ctx, pair, 0);
  JS_FreeValue(g_ctx, pair);

  JSValue arg = JS_UNDEFINED;
  if (has_value == 2) {
    arg = JS_NewStringLen(g_ctx, json_ptr ? json_ptr : "", (size_t)json_len);
    if (JS_IsException(arg)) {
      JS_FreeValue(g_ctx, resolve_fn);
      JSValue exc = JS_GetException(g_ctx);
      set_error_json(g_ctx, exc);
      JS_FreeValue(g_ctx, exc);
      return g_status;
    }
  } else if (has_value != 0) {
    char *buf = (char *)malloc((size_t)json_len + 1);
    if (buf == NULL) {
      JS_FreeValue(g_ctx, resolve_fn);
      const char *oom = "{\"name\":\"RangeError\",\"message\":\"Out of memory parsing host result\",\"stack\":\"\"}";
      set_result_bytes(oom, strlen(oom));
      g_status = CRYO_STATUS_ERROR;
      return g_status;
    }
    if (json_len > 0 && json_ptr != NULL) {
      memcpy(buf, json_ptr, json_len);
    }
    buf[json_len] = '\0';
    arg = JS_ParseJSON(g_ctx, buf, (size_t)json_len, "<host-result>");
    free(buf);
    if (JS_IsException(arg)) {
      JS_FreeValue(g_ctx, resolve_fn);
      JSValue exc = JS_GetException(g_ctx);
      set_error_json(g_ctx, exc);
      JS_FreeValue(g_ctx, exc);
      return g_status;
    }
  }

  JSValue ret = JS_Call(g_ctx, resolve_fn, JS_UNDEFINED, 1, &arg);
  JS_FreeValue(g_ctx, arg);
  JS_FreeValue(g_ctx, resolve_fn);

  if (JS_IsException(ret)) {
    JSValue exc = JS_GetException(g_ctx);
    set_error_json(g_ctx, exc);
    JS_FreeValue(g_ctx, exc);
    return g_status;
  }
  JS_FreeValue(g_ctx, ret);
  return cryo_drain_jobs();
}

__attribute__((export_name("cryo_reject_call")))
int32_t cryo_reject_call(uint32_t call_id, const char *msg_ptr, uint32_t msg_len) {
  if (g_rt == NULL || g_ctx == NULL) return -1;
  JS_UpdateStackTop(g_rt);

  JSValue pair = JS_GetPropertyUint32(g_ctx, g_call_table, call_id);
  if (!JS_IsArray(pair)) {
    JS_FreeValue(g_ctx, pair);
    return -2;
  }

  JSAtom atom = JS_NewAtomUInt32(g_ctx, call_id);
  JS_DeleteProperty(g_ctx, g_call_table, atom, 0);
  JS_FreeAtom(g_ctx, atom);
  if (g_pending_calls > 0) g_pending_calls--;

  JSValue reject_fn = JS_GetPropertyUint32(g_ctx, pair, 1);
  JS_FreeValue(g_ctx, pair);

  JSValue err = JS_NewError(g_ctx);
  JSValue msg = JS_NewStringLen(g_ctx, msg_ptr ? msg_ptr : "", (size_t)msg_len);
  JS_SetPropertyStr(g_ctx, err, "message", msg);

  JSValue ret = JS_Call(g_ctx, reject_fn, JS_UNDEFINED, 1, &err);
  JS_FreeValue(g_ctx, err);
  JS_FreeValue(g_ctx, reject_fn);

  if (JS_IsException(ret)) {
    JSValue exc = JS_GetException(g_ctx);
    set_error_json(g_ctx, exc);
    JS_FreeValue(g_ctx, exc);
    return g_status;
  }
  JS_FreeValue(g_ctx, ret);
  return cryo_drain_jobs();
}

__attribute__((export_name("cryo_gc")))
void cryo_gc(void) {
  if (g_rt != NULL) {
    JS_UpdateStackTop(g_rt);
    JS_RunGC(g_rt);
  }
}

__attribute__((export_name("cryo_status")))
int32_t cryo_status(void) {
  return g_status;
}

__attribute__((export_name("cryo_result_ptr")))
const char *cryo_result_ptr(void) {
  return g_result_buf;
}

__attribute__((export_name("cryo_result_len")))
uint32_t cryo_result_len(void) {
  return g_result_len;
}

__attribute__((export_name("cryo_pending_count")))
uint32_t cryo_pending_count(void) {
  return g_pending_calls;
}

__attribute__((export_name("cryo_memory_used")))
uint32_t cryo_memory_used(void) {
  if (g_rt == NULL) return 0;
  JSMemoryUsage usage;
  JS_ComputeMemoryUsage(g_rt, &usage);
  return (uint32_t)usage.memory_used_size;
}
