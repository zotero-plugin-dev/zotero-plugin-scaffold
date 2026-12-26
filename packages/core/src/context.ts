import type { DeepReadonly, Logger } from "@zotero-plugin/utils";
import type { Hookable } from "hookable";
import type { ResolvedBaseConfig, TemplateData, UserPackageJson } from "./types.js";

export interface BaseContextFields {
  pkgUser: UserPackageJson;
  version: string;
  templateData: TemplateData;
  logger: Logger;

  hooks: Hookable<any>;
}

/** A slice that contributes nothing, so that the default is a no-op. */
type NoSlice = Record<never, never>;

/**
 * Builds a command context from its resolved configuration slice and the
 * runtime fields it flattens onto the context, next to `version`.
 */
export type ContextOf<
  TResolvedConfig extends object = NoSlice,
  TRuntime extends object = NoSlice,
> = BaseContextFields & {
  config: DeepReadonly<ResolvedBaseConfig & TResolvedConfig>;
} & TRuntime;
