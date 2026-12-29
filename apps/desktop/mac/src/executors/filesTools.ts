// The local_files_* executors over one FilesExecutor, keyed by tool name.
import type { ContentBlock } from "../access/protocol";
import type { ToolExecutor } from "../access/toolContext";
import { FILES_READ_TOOLS, FILES_WRITE_TOOLS } from "../access/tools";
import type { FilesExecutor } from "./files";

const text = (t: string): ContentBlock[] => [{ type: "text", text: t }];

export function filesExecutors(fx: FilesExecutor): Record<(typeof FILES_READ_TOOLS)[number] | (typeof FILES_WRITE_TOOLS)[number], ToolExecutor> {
  return {
    local_files_list: async (args) => text(await fx.list(args)),
    local_files_read: (args, ctx) => fx.read(args, ctx.signal),
    local_files_search: async (args, ctx) => text(await fx.search(args, ctx.signal)),
    local_files_send_to_agent: (args, ctx) => fx.sendToAgent(args, ctx),
    local_files_write: async (args, ctx) => text(await fx.write(args, ctx)),
    local_files_move: async (args, ctx) => text(await fx.move(args, ctx)),
    local_files_trash: async (args, ctx) => text(await fx.trash(args, ctx)),
    local_files_mkdir: async (args, ctx) => text(await fx.mkdir(args, ctx)),
    local_files_save_from_agent: async (args, ctx) => text(await fx.saveFromAgent(args, ctx)),
  };
}
