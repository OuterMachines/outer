import type {
  FlattenedHostCatalog,
  SerializedNamespaceDescriptor,
  SerializedToolDescriptor,
} from "#cryo/host"
import type { CryoJsonValue } from "#cryo/json"

export const INTERNAL_PAUSE_TOOL = "__cryo.pause"
export const INTERNAL_VALUE_PUT_TOOL = "__cryo.values.put"
export const INTERNAL_VALUE_GET_TOOL = "__cryo.values.get"

/**
 * Static runtime prelude baked into the pre-booted baseline WASM memory image.
 * Because this prelude is identical across runs, it disappears into zeros under
 * XOR delta compression—keeping paused snapshots ~8–12 KiB and cutting cold boot
 * to a fast linear-memory memcpy (~1–2 ms).
 */
export function buildStaticPrelude(allowEval: boolean): string {
  return `
(() => {
  const __nativeCall = globalThis.__cryoCall;
  const __nativeConsole = globalThis.__cryoConsole;
  delete globalThis.__cryoCall;
  delete globalThis.__cryoSyncCall;
  delete globalThis.__cryoConsole;

  const __fmtArg = (v) => {
    if (typeof v === "string") return v;
    if (v === undefined) return "undefined";
    if (v instanceof Error) return v.stack || (v.name + ": " + v.message);
    try { return JSON.stringify(v); } catch { return String(v); }
  };
  const __emitConsole = (lvl, args) => {
    __nativeConsole(lvl, args.map(__fmtArg).join(" "));
  };
  globalThis.console = Object.freeze({
    log: (...a) => __emitConsole(0, a),
    info: (...a) => __emitConsole(1, a),
    warn: (...a) => __emitConsole(2, a),
    error: (...a) => __emitConsole(3, a),
    debug: (...a) => __emitConsole(4, a),
  });

  const __invokeTool = (fullName, input) => {
    const argsJson = input === undefined ? "null" : JSON.stringify(input);
    return __nativeCall(fullName, argsJson);
  };

  globalThis.pause = (payload) =>
    __invokeTool(${JSON.stringify(INTERNAL_PAUSE_TOOL)}, payload === undefined ? null : payload);

  globalThis.values = Object.freeze({
    put: (value) => __invokeTool(${JSON.stringify(INTERNAL_VALUE_PUT_TOOL)}, value),
    get: (handle) => __invokeTool(${JSON.stringify(INTERNAL_VALUE_GET_TOOL)}, String(handle)),
  });

  const __tokenize = (s) =>
    String(s || "")
      .toLowerCase()
      .split(/[^a-z0-9]+/u)
      .filter(Boolean);

  const __DELETED = Symbol("deleted");

  Object.defineProperty(globalThis, "__cryoExec", {
    enumerable: false,
    configurable: false,
    writable: false,
    value: (descriptors, namespaces, initialStore, programFn) => {
      const __storeBase = Object.assign(Object.create(null), initialStore || {});
      const __storeOverlay = Object.create(null);

      globalThis.load = (key) => {
        const k = String(key);
        if (Object.prototype.hasOwnProperty.call(__storeOverlay, k)) {
          const v = __storeOverlay[k];
          return v === __DELETED ? undefined : JSON.parse(JSON.stringify(v));
        }
        if (Object.prototype.hasOwnProperty.call(__storeBase, k)) {
          return JSON.parse(JSON.stringify(__storeBase[k]));
        }
        return undefined;
      };

      globalThis.store = (key, value) => {
        const k = String(key);
        if (value === undefined) {
          __storeOverlay[k] = __DELETED;
          return;
        }
        __storeOverlay[k] = JSON.parse(JSON.stringify(value));
      };

      const __collectStoreWrites = () => {
        const writes = [];
        for (const k of Object.keys(__storeOverlay)) {
          const v = __storeOverlay[k];
          if (v === __DELETED) {
            writes.push({ key: k, deleted: true });
          } else {
            writes.push({ key: k, deleted: false, value: v });
          }
        }
        return writes;
      };

      const __descByName = new Map(descriptors.map((d) => [d.name, d]));
      const __nsByName = new Map(namespaces.map((n) => [n.name, n]));
      const __docs = descriptors.map((d) => {
        const tokens = __tokenize(d.name + " " + d.description);
        const tf = new Map();
        for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
        return { d, tf, len: tokens.length || 1 };
      });
      const __avgLen =
        __docs.reduce((acc, x) => acc + x.len, 0) / Math.max(1, __docs.length);
      const __df = new Map();
      for (const doc of __docs) {
        for (const term of doc.tf.keys()) __df.set(term, (__df.get(term) || 0) + 1);
      }

      globalThis.ALL_TOOLS = Object.freeze(descriptors.map((d) => d.name));
      globalThis.describeTool = (name) => {
        const d = __descByName.get(String(name));
        return d ? JSON.parse(JSON.stringify(d)) : undefined;
      };
      globalThis.describeNamespace = (name) => {
        const n = __nsByName.get(String(name));
        return n ? JSON.parse(JSON.stringify(n)) : undefined;
      };
      globalThis.searchTools = (query, options) => {
        const limit = Math.max(1, Number(options?.limit ?? 8));
        const ns = options?.namespace ? String(options.namespace) : undefined;
        const qTokens = __tokenize(query);
        const N = __docs.length || 1;
        const k1 = 1.5;
        const b = 0.75;
        const scored = [];
        for (const doc of __docs) {
          if (ns && doc.d.namespace !== ns) continue;
          let score = 0;
          for (const term of qTokens) {
            const freq = doc.tf.get(term) || 0;
            if (freq === 0) continue;
            const df = __df.get(term) || 0;
            const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
            score +=
              idf * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + (b * doc.len) / __avgLen)));
          }
          if (score > 0 || qTokens.length === 0) {
            scored.push({ score, name: doc.d.name, description: doc.d.description });
          }
        }
        scored.sort((a, b2) => b2.score - a.score || a.name.localeCompare(b2.name));
        return scored.slice(0, limit).map(({ name, description }) => ({ name, description }));
      };

      const __toolsObj = Object.create(null);
      for (const d of descriptors) {
        if (d.namespace) {
          if (!__toolsObj[d.namespace]) __toolsObj[d.namespace] = Object.create(null);
          __toolsObj[d.namespace][d.localName] = (input) => __invokeTool(d.name, input);
        } else {
          __toolsObj[d.localName] = (input) => __invokeTool(d.name, input);
        }
      }
      for (const ns of Object.keys(__toolsObj)) {
        if (typeof __toolsObj[ns] === "object" && __toolsObj[ns] !== null) {
          Object.freeze(__toolsObj[ns]);
        }
      }
      globalThis.tools = new Proxy(Object.freeze(__toolsObj), {
        get(target, prop) {
          if (typeof prop === "string" && prop in target) return target[prop];
          if (typeof prop === "symbol") return target[prop];
          throw new TypeError("Unknown tool or namespace: tools." + String(prop));
        },
      });

      return (async () => {
        const __result = await programFn();
        return JSON.stringify({
          hasValue: __result !== undefined,
          value: __result === undefined ? null : __result,
          storeWrites: __collectStoreWrites(),
        });
      })();
    },
  });

  ${
    allowEval
      ? ""
      : `
${disableDynamicCode()}
  `
  }

  return "ready";
})()
`
}

export interface BuildProgramScriptInput {
  readonly jsCode: string
  readonly catalog: FlattenedHostCatalog
  readonly initialStore?: Readonly<Record<string, CryoJsonValue>>
}

export function buildWrappedProgramScript(
  input: BuildProgramScriptInput,
): string {
  const descriptorsJson = JSON.stringify(
    input.catalog.descriptors satisfies ReadonlyArray<SerializedToolDescriptor>,
  )
  const namespacesJson = JSON.stringify(
    input.catalog
      .namespaces satisfies ReadonlyArray<SerializedNamespaceDescriptor>,
  )
  const initialStoreJson = JSON.stringify(input.initialStore ?? {})

  return `__cryoExec(${descriptorsJson}, ${namespacesJson}, ${initialStoreJson}, async () => {\n${input.jsCode}\n})`
}

export function disableDynamicCode() {
  return `  try { delete globalThis.eval; } catch {}
  const __denyDynamicCode = () => {
    throw new EvalError("Dynamic code evaluation (eval / Function) is disabled in Cryo");
  };
  try {
    Object.defineProperty(Function.prototype, "constructor", {
      value: __denyDynamicCode,
      configurable: false,
      writable: false,
    });
    const AsyncFnProto = Object.getPrototypeOf(async function () {});
    Object.defineProperty(AsyncFnProto, "constructor", {
      value: __denyDynamicCode,
      configurable: false,
      writable: false,
    });
    const GenFnProto = Object.getPrototypeOf(function* () {});
    Object.defineProperty(GenFnProto, "constructor", {
      value: __denyDynamicCode,
      configurable: false,
      writable: false,
    });
    const AsyncGenFnProto = Object.getPrototypeOf(async function* () {});
    Object.defineProperty(AsyncGenFnProto, "constructor", {
      value: __denyDynamicCode,
      configurable: false,
      writable: false,
    });
    globalThis.Function = __denyDynamicCode;
  } catch {}`
}
