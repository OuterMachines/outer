export const SANDBOX_DOWNLOAD_HOSTS = [
  {
    host: "storage.googleapis.com",
    reason:
      "A sandboxed Task's session waits for the browser plugin's Chrome headless shell runtime pack, which downloads from Chrome for Testing here, and a test root holds no packs of its own.",
  },
  {
    host: "registry.npmjs.org",
    reason:
      "A sandboxed Task's session waits for the terminals plugin's ghostty-web runtime pack, which downloads from the npm registry here, and a test root holds no packs of its own.",
  },
]
