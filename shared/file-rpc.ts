import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * Shows a path in the machine's own file manager.
 *
 * This is the fallback for apps that cannot open a file tab. The client cannot
 * reach the operating system, so the daemon side resolves the path against the
 * agent's working directory and asks the platform shell to reveal it.
 */
export const revealPathRpc = defineRpc({
  // The host accepts lower-case, dotted RPC names only.
  name: "file.reveal",
  input: z.object({
    cwd: z.string(),
    path: z.string(),
  }),
  output: z.object({
    revealed: z.string().nullable(),
    error: z.string().nullable(),
  }),
});
