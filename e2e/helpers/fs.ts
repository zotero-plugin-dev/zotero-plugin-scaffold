import { access, readFile } from "node:fs/promises";

export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  }
  catch {
    return false;
  }
}

export async function readJSON(path: string): Promise<any> {
  return JSON.parse(await readFile(path, "utf-8"));
}
