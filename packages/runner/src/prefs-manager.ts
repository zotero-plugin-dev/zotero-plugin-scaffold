import type { Argument, Literal, Program, Statement } from "@swc-next/parser";
import { readFile } from "node:fs/promises";
import { generateSync } from "@swc-next/generator";
import { parseSync } from "@swc-next/parser";
import { logger } from "@zotero-plugin/utils";
import { outputFile } from "fs-extra/esm";

/** Parser options for prefs.js, which is a plain (non-module) script. */
const PARSE_OPTIONS = {
  sourceType: "script",
  lang: "js",
  // Treat `pref("a", (1))` as a plain literal rather than a ParenthesizedExpression.
  preserveParens: false,
} as const;

/**
 * Span shared by every node of the AST synthesised by `render()`.
 *
 * Positions are meaningless for a synthesised AST: the generator reads only the
 * node types and values.
 */
const SPAN = { start: 0, end: 0 } as const;

/**
 * type of pref value only supports string (Char, String), number (Int), and boolean (Boolean)
 *
 * @see https://firefox-source-docs.mozilla.org/devtools/preferences.html#preference-types
 */
type PrefValue = string | number | boolean;
export type Prefs = Record<string, PrefValue>;

export class PrefsManager {
  private namespace: "pref" | "user_pref";
  private prefs: Prefs = {};

  constructor(namespace: "pref" | "user_pref") {
    this.namespace = namespace;
  }

  /**
   * Parse Method 3 - Using AST
   */
  parse(content: string): Prefs {
    const _map: Prefs = {};
    let program: Program;
    try {
      program = parseSync(content, PARSE_OPTIONS).program;
    }
    catch (error) {
      throw new Error(`Invalid prefs.js file - ${parseErrorMessage(error)}`, { cause: error });
    }

    for (const node of program.body) {
      if (
        node.type !== "ExpressionStatement"
        || node.expression.type !== "CallExpression"
        || node.expression.callee.type !== "Identifier"
        || node.expression.callee.name !== this.namespace
        || node.expression.arguments.length !== 2
      ) {
        throw new Error("Invalid prefs.js file.");
      }

      const [keyNode, valueNode] = node.expression.arguments;

      if (keyNode.type !== "Literal" || typeof keyNode.value !== "string") {
        throw new Error("Invalid prefs.js file - unsupported key type.");
      }
      _map[keyNode.value.trim()] = this.parseValue(valueNode);
    }

    return _map;
  }

  /**
   * Read a pref value from an AST node.
   *
   * Only string, number, and boolean are valid preference types.
   */
  private parseValue(node: Argument): PrefValue {
    switch (node.type) {
      // https://github.com/estree/estree/blob/master/es5.md#literal
      case "Literal":
        if (
          typeof node.value === "string"
          || typeof node.value === "number"
          || typeof node.value === "boolean"
        ) {
          return node.value;
        }
        break;

      // https://github.com/estree/estree/blob/master/es5.md#unaryexpression
      // https://github.com/northword/zotero-plugin-scaffold/issues/98
      case "UnaryExpression":
        if (node.argument.type !== "Literal" || typeof node.argument.value !== "number")
          break;

        if (node.operator === "-")
          return -node.argument.value;
        if (node.operator === "+")
          return node.argument.value;
        break;

      case "TemplateLiteral":
        if (node.expressions.length === 0)
          return node.quasis[0]?.value.cooked ?? "";
        break;
    }

    throw new Error("Invalid prefs.js file - unsupported value type.");
  }

  /**
   * Parse Method 1 - Using RegExp
   * @deprecated
   */
  private parseByRegExp(content: string) {
    const _map: Prefs = {};
    // eslint-disable-next-line regexp/no-super-linear-backtracking
    const prefPattern = /^(pref|user_pref)\s*\(\s*["']([^"']+)["']\s*,\s*(.+)\s*,?\s*\)\s*;?$/gm;
    const matches = content.matchAll(prefPattern);
    for (const match of matches) {
      const key = match[2].trim();
      const value = match[3].trim();
      _map[key] = this.cleanValue(value);
    }
    return _map;
  }

  /**
   * Parse Method 2 - Using eval
   * @deprecated
   */
  // private parseByEval(content: string) {
  //   const _map: Prefs = {};
  //   // eslint-disable-next-line unused-imports/no-unused-vars
  //   const pref = (key: any, value: any) => {
  //     _map[key.trim()] = this.cleanValue(value.trim());
  //   };
  //   // eslint-disable-next-line no-eval
  //   eval(content);
  //   return _map;
  // }

  cleanValue(value: string): string | number | boolean {
    if (value === "true")
      return true;
    else if (value === "false")
      return false;
    else if (!Number.isNaN(Number(value)))
      return Number(value);
    // eslint-disable-next-line regexp/no-unused-capturing-group
    else if (/^["'](.*)["']$/.test(value))
      return value.replace(/^["'](.*)["']$/, "$1");
    else
      return value;
  }

  /**
   * Render Method 2 - Using swc-next
   */
  render(): string {
    const ast: Program = {
      type: "Program",
      ...SPAN,
      sourceType: "script",
      hashbang: null,
      body: Object.entries(this.prefs).map(([key, value]): Statement => ({
        type: "ExpressionStatement",
        ...SPAN,
        expression: {
          type: "CallExpression",
          ...SPAN,
          optional: false,
          callee: {
            type: "Identifier",
            ...SPAN,
            name: this.namespace,
          },
          arguments: [
            makeLiteral(key),
            makeLiteral(value),
          ],
        },
      })),
    };

    return generateSync(ast).code;
  }

  /**
   * Render Method 1 - Using string
   * @deprecated
   */
  private renderByString() {
    return Object.entries(this.prefs).map(([key, value]) => {
      const _v = typeof value === "string"
        ? `"${value
          .replaceAll("\\", "\\\\")
          .replaceAll("\"", "\\\"")}"`
        : value;
      return `${this.namespace}("${key}", ${_v});`;
    }).join("\n");
  }

  async read(path: string): Promise<void> {
    const content = await readFile(path, "utf-8");
    const map = this.parse(content);
    this.setPrefs(map);
  }

  async write(path: string): Promise<void> {
    const content = this.render();
    await outputFile(path, content, "utf-8");
    logger.debug("The prefs.js has been modified.");
  }

  setPref(key: string, value: PrefValue | undefined | null): void {
    if (value === null || value === undefined) {
      if (key in this.prefs)
        delete this.prefs[key];
      return;
    }

    this.prefs[key] = value;
  };

  setPrefs(prefs: Record<string, PrefValue | undefined | null>): void {
    Object.entries(prefs).forEach(([key, value]) => {
      this.setPref(key, value);
    });
  }

  getPref(key: string): PrefValue {
    return this.prefs[key] ?? undefined;
  }

  getPrefs(): Prefs {
    return this.prefs;
  }

  clearPrefs(): void {
    this.prefs = {};
  }

  getPrefsWithPrefix(prefix: string): Prefs {
    const _prefs: Prefs = {};
    for (const pref in this.prefs) {
      if (pref.startsWith(prefix))
        _prefs[pref] = this.prefs[pref];
      else
        _prefs[`${prefix}.${pref}`] = this.prefs[pref];
    }
    return _prefs;
  }

  getPrefsWithoutPrefix(prefix: string): Prefs {
    const _prefs: Prefs = {};
    for (const pref in this.prefs) {
      _prefs[pref.replace(`${prefix}.`, "")] = this.prefs[pref];
    }
    return _prefs;
  }
}

/** Backup */
// // prettier-ignore
// type PluginPrefKey<K extends keyof _PluginPrefsMap> = \`${prefix}.\${K}\`;
//
// // prettier-ignore
// type PluginPrefsMap = {
//   [K in keyof _PluginPrefsMap as PluginPrefKey<K>]: _PluginPrefsMap[K]
// };
//
// declare namespace _ZoteroTypes {
//   interface Prefs {
//     get: <K extends keyof PluginPrefsMap>(key: K, global?: boolean) => PluginPrefsMap[K];
//     set: <K extends keyof PluginPrefsMap>(key: K, value: PluginPrefsMap[K], global?: boolean) => any;
//   }
// }

/**
 * Get the diagnostic message from an error thrown by `@swc-next/parser`.
 *
 * The parser throws a plain diagnostic object (severity, message, span, …)
 * instead of an `Error` instance.
 */
function parseErrorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string")
    return error.message;
  return String(error);
}

/**
 * Build a literal node for the generator, used for both pref keys and values.
 *
 * `raw` is intentionally missing: when it is present the generator emits it as
 * is, so a stale or hand-written `raw` would skip escaping of the `value`.
 * The generator re-creates it from `value` when it is `undefined`.
 *
 * Numbers are printed from `value` too, so negative numbers, `-0`, and
 * exponents are emitted as they are (`-1`, `-0`, `5e-324`).
 *
 * `NaN` and the infinities have no literal representation in prefs.js: the
 * generator would print `0 / 0` or `1 / 0` for them, which is not a pref value.
 */
function makeLiteral(value: PrefValue): Literal {
  if (typeof value === "number" && !Number.isFinite(value))
    throw new TypeError(`Unsupported prefs.js value type: ${value}`);

  return {
    type: "Literal",
    ...SPAN,
    value,
  } as Literal;
}

/**
 * AST example, parsed from below content by `@swc-next/parser`.
 *
 * @example
 * pref("key2", "value")
 * pref("key1", -1)
 */
const _ast_example = {
  type: "Program",
  start: 0,
  end: 39,
  sourceType: "script",
  hashbang: null,
  body: [
    {
      type: "ExpressionStatement",
      start: 0,
      end: 21,
      expression: {
        type: "CallExpression",
        start: 0,
        end: 21,
        callee: {
          type: "Identifier",
          start: 0,
          end: 4,
          name: "pref",
        },
        arguments: [
          {
            type: "Literal",
            start: 5,
            end: 11,
            value: "key2",
            raw: "\"key2\"",
          },
          {
            type: "Literal",
            start: 13,
            end: 20,
            value: "value",
            raw: "\"value\"",
          },
        ],
        optional: false,
      },
    },
    {
      type: "ExpressionStatement",
      start: 22,
      end: 38,
      expression: {
        type: "CallExpression",
        start: 22,
        end: 38,
        callee: {
          type: "Identifier",
          start: 22,
          end: 26,
          name: "pref",
        },
        arguments: [
          {
            type: "Literal",
            start: 27,
            end: 33,
            value: "key1",
            raw: "\"key1\"",
          },
          {
            type: "UnaryExpression",
            start: 35,
            end: 37,
            operator: "-",
            prefix: true,
            argument: {
              type: "Literal",
              start: 36,
              end: 37,
              value: 1,
              raw: "1",
            },
          },
        ],
        optional: false,
      },
    },
  ],
};
