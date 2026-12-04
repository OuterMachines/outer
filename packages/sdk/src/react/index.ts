import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import {
  OuterApp,
  type OuterAppConnection,
  type OuterAppCredential,
  type OuterAppMakeConfig,
  type OuterAppPairOptions,
} from "../apps/index.js"

export type UseOuterStatus =
  | "checking"
  | "error"
  | "paired"
  | "pairing"
  | "unpaired"

export type UseOuterOptions = {
  checkOnMount?: boolean
}

export type OuterLiveResource<T> = {
  getSnapshot(): T | null
  subscribe(listener: (snapshot: T) => void): VoidFunction
  refresh(): Promise<T>
}

export type UseOuterResourceOptions = {
  refreshOnMount?: boolean
}

export type UseOuterResourceResult<T> = {
  error: Error | null
  loading: boolean
  refresh(): Promise<T | null>
  snapshot: T | null
}

export type UseOuterResult = {
  outer: OuterApp
  client: OuterApp
  connection: OuterAppConnection | null
  credential: OuterAppCredential | null
  error: Error | null
  isPaired: boolean
  isPairing: boolean
  pair(options: OuterAppPairOptions): Promise<OuterAppCredential>
  refresh(): Promise<OuterAppConnection | null>
  status: UseOuterStatus
  unpair(): Promise<void>
}

export function useOuterResource<T>(
  resource: OuterLiveResource<T> | null | undefined,
  options: UseOuterResourceOptions = {},
): UseOuterResourceResult<T> {
  const refreshOnMount = options.refreshOnMount ?? true
  const [error, setError] = useState<Error | null>(null)
  const [loading, setLoading] = useState(false)
  const mountedRef = useRef(false)
  const resourceRef = useRef(resource)
  const refreshGenerationRef = useRef(0)
  const snapshot = useSyncExternalStore(
    useCallback(
      (notify) =>
        resource
          ? resource.subscribe(() => {
              notify()
            })
          : () => undefined,
      [resource],
    ),
    useCallback(() => resource?.getSnapshot() ?? null, [resource]),
    useCallback(() => resource?.getSnapshot() ?? null, [resource]),
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      refreshGenerationRef.current += 1
    }
  }, [])

  useEffect(() => {
    if (resourceRef.current === resource) return
    resourceRef.current = resource
    refreshGenerationRef.current += 1
    setError(null)
    setLoading(false)
  })

  const refresh = useCallback(async (): Promise<T | null> => {
    const refreshGeneration = refreshGenerationRef.current + 1
    refreshGenerationRef.current = refreshGeneration

    if (!resource) {
      if (mountedRef.current) {
        setError(null)
        setLoading(false)
      }
      return null
    }

    if (mountedRef.current) {
      setLoading(true)
      setError(null)
    }

    const commitIfCurrent = (commit: () => void): void => {
      if (
        mountedRef.current &&
        refreshGenerationRef.current === refreshGeneration
      ) {
        commit()
      }
    }

    try {
      return await resource.refresh()
    } catch (cause) {
      const nextError = toError(cause)
      commitIfCurrent(() => {
        setError(nextError)
      })
      return null
    } finally {
      commitIfCurrent(() => {
        setLoading(false)
      })
    }
  }, [resource])

  useEffect(() => {
    if (!refreshOnMount) return
    void refresh()
  }, [refresh, refreshOnMount])

  return {
    error,
    loading,
    refresh,
    snapshot,
  }
}

export function useOuter(
  config: OuterAppMakeConfig,
  options: UseOuterOptions = {},
): UseOuterResult {
  const outer = useMemo(() => OuterApp.make(config), [config])
  const checkOnMount = options.checkOnMount ?? true
  const [connection, setConnection] = useState<OuterAppConnection | null>(null)
  const [credential, setCredential] = useState<OuterAppCredential | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [status, setStatus] = useState<UseOuterStatus>(
    checkOnMount ? "checking" : "unpaired",
  )

  const refresh = useCallback(async (): Promise<OuterAppConnection | null> => {
    setError(null)
    setStatus("checking")

    const storedCredential = await outer.credential.current()
    if (!storedCredential?.token) {
      setCredential(null)
      setConnection(null)
      setStatus("unpaired")
      return null
    }

    try {
      const currentConnection = await outer.connection.current()
      setCredential(storedCredential)
      setConnection(currentConnection)
      setStatus("paired")
      return currentConnection
    } catch (cause) {
      const nextError = toError(cause)
      setCredential(null)
      setConnection(null)
      setError(nextError)
      setStatus("unpaired")
      return null
    }
  }, [outer])

  useEffect(() => {
    if (!checkOnMount) return undefined

    let alive = true
    setStatus("checking")
    void outer.credential
      .current()
      .then(async (storedCredential) => {
        if (!alive) return
        if (!storedCredential?.token) {
          setCredential(null)
          setConnection(null)
          setStatus("unpaired")
          return
        }
        const currentConnection = await outer.connection.current()
        if (!alive) return
        setCredential(storedCredential)
        setConnection(currentConnection)
        setError(null)
        setStatus("paired")
      })
      .catch((cause) => {
        if (!alive) return
        setCredential(null)
        setConnection(null)
        setError(toError(cause))
        setStatus("unpaired")
      })

    return () => {
      alive = false
    }
  }, [outer, checkOnMount])

  const pair = useCallback(
    async (pairOptions: OuterAppPairOptions): Promise<OuterAppCredential> => {
      setError(null)
      setStatus("pairing")

      try {
        const nextCredential = await outer.pair(pairOptions)
        const currentConnection = await outer.connection.current()
        setCredential(nextCredential)
        setConnection(currentConnection)
        setStatus("paired")
        return nextCredential
      } catch (cause) {
        const nextError = toError(cause)
        setError(nextError)
        setStatus("error")
        throw nextError
      }
    },
    [outer],
  )

  const unpair = useCallback(async (): Promise<void> => {
    setError(null)
    await outer.unpair()
    setCredential(null)
    setConnection(null)
    setStatus("unpaired")
  }, [outer])

  return {
    outer,
    client: outer,
    connection,
    credential,
    error,
    isPaired: status === "paired",
    isPairing: status === "pairing",
    pair,
    refresh,
    status,
    unpair,
  }
}

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause))
}
