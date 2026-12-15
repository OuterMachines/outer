Outer 0.10.5 fixes dark-theme copy styling, makes Memory maintenance reliable under large histories, and keeps host hook endpoints alive across sleep.

## App and clipboard

- **Clean text copying in dark mode.** Copying selected text from the workspace now writes plain text and semantic HTML stripped of theme colors, classes, styles, and non-shareable URLs so dark-theme selections no longer paste as white text in other apps.

## Memory and reliability

- **Reliable Memory maintenance.** Memory maintenance now batches inputs under the 64 KiB MCP inline limit, accepts fenced model plans, and surfaces tool errors cleanly instead of failing with a JSON parse error.
- **Sleep-resilient host hook endpoints.** Host hook endpoints now stay alive across computer sleep and cleanly retire dead sessions.
