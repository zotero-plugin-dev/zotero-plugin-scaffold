import { readFile } from "node:fs/promises";
import { BASE_DIR } from "@zotero-plugin/core";
import { logger } from "@zotero-plugin/utils";
import { pathExists } from "fs-extra";

export async function checkGitIgnore(): Promise<void> {
  if (!await pathExists(".git"))
    return;

  if (!await pathExists(".gitignore")) {
    logger.warn("No .gitignore file found");
    return;
  }

  const contents = await readFile(".gitignore", "utf-8");
  const ignores = ["node_modules", ".env", BASE_DIR];
  const miss = ignores.filter(ignore => !contents.match(ignore));

  // since this is just a simple reminder, we don't operate the user's
  // .gitignore file anymore, but prompt the user to add it manually.
  // this can avoid problems such as modifying the user's line breaks,
  // and it is not too complicated to implement.
  if (miss.length !== 0)
    logger.warn(`We recommend adding the following to your .gitignore file: ${miss.join(", ")}`);
}
