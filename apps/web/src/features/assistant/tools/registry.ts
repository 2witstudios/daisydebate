import { copy } from './clipboard/copy';
import { paste } from './clipboard/paste';
import { find } from './reading/find';
import { listDrive } from './reading/list-drive';
import { read } from './reading/read';
import { readRound } from './reading/read-round';
import { searchDrive } from './reading/search-drive';
import type { AnyTool, Tool } from './tool';
import { savePage } from './web/save-page';
import { webFetch } from './web/web-fetch';
import { webSearch } from './web/web-search';
import { createDocument } from './writing/create-document';
import { createFolder } from './writing/create-folder';
import { deleteDocument } from './writing/delete-document';
import { insertLinesTool } from './writing/insert-lines';
import { moveDocument } from './writing/move-document';
import { rename } from './writing/rename';
import { replaceLinesTool } from './writing/replace-lines';

/** A tool held without its input type; its own schema parses every input it is given. */
const held = <I>(tool: Tool<I>) => tool as unknown as AnyTool;

/**
 * Every tool the Assistant has. A profile picks from these by name; nothing
 * else decides which tools a place gets.
 */
export const tools = {
  list_drive: held(listDrive),
  search_drive: held(searchDrive),
  find: held(find),
  read: held(read),
  read_round: held(readRound),
  create_document: held(createDocument),
  create_folder: held(createFolder),
  replace_lines: held(replaceLinesTool),
  insert_lines: held(insertLinesTool),
  rename: held(rename),
  move_document: held(moveDocument),
  delete_document: held(deleteDocument),
  copy: held(copy),
  paste: held(paste),
  web_search: held(webSearch),
  web_fetch: held(webFetch),
  save_page: held(savePage),
} as const;

export type ToolName = keyof typeof tools;
export const toolNames = Object.keys(tools) as readonly ToolName[];
