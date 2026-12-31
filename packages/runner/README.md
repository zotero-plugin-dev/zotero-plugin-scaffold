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
    // Optional: omit to auto-detect the installed Zotero
    path: "/path/to/zotero.exe",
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

// Start Zotero and install the plugins as temporary addons.
await runner.run();

// After rebuilding the plugin:
await runner.reloadAllPlugins();

// Stop the Zotero instance started by this runner.
await runner.close();
```

## License

AGPL-3.0-or-later
