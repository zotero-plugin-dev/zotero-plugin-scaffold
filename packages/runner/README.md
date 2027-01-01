# @zotero-plugin/zotero-runner

Zotero host runner used by [zotero-plugin-scaffold](https://github.com/zotero-plugin-dev/zotero-plugin-scaffold): prepare a profile, start a Zotero instance, install plugins from source, reload them, and shut the instance down.

## Usage

```bash
npm i @zotero-plugin/zotero-runner
```

```ts
import { ZoteroRunner } from "@zotero-plugin/zotero-runner";

const runner = new ZoteroRunner({
  binary: {
    path: "/path/to/zotero.exe", // Omit to auto-detect.
  },
  profile: {
    path: "/path/to/profile",
  },
  plugins: {
    list: [
      { id: "scaffold-playground@example.com", sourceDir: "./build" },
    ],
  },
});

await runner.run();
await runner.reloadAllPlugins();
await runner.exit();
```

## License

AGPL-3.0-or-later
