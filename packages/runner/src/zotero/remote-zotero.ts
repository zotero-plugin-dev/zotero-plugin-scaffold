/*
 * This file is part of Zotero Plugin Scaffold, distributed under the terms of
 * the GNU Affero General Public License (AGPL-3.0-or-later).
 *
 * Portions of this file are derived from code originally licensed under the
 * Mozilla Public License, Version 2.0 (MPL-2.0). The original MPL-2.0 licensed
 * code can be found at:
 * - WebExt (MPL-2.0): https://github.com/mozilla/web-ext/blob/master/src/firefox/rdp-client.js.
 *
 * Other portions of this file are derived from code originally licensed under the
 * MIT License. The original MIT licensed code can be found at:
 * - Extension.js (MIT): https://github.com/extension-js/extension.js/blob/main/programs/develop/plugin-browsers/run-firefox/remote-firefox/messaging-client.ts
 *
 * Modifications to the original MPL-2.0 and MIT licensed code are distributed under
 * the terms of the AGPL-3.0-or-later license. As required by the MPL-2.0, this file
 * retains its original license for the derived portions.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later AND MPL-2.0 AND MIT
 *
 * For details, see the LICENSE file in the root of this project.
 */

import net from "node:net";

import { logger } from "@zotero-plugin/utils";
import { MessagingClient } from "./rdp-client.js";

const MAX_RETRIES = 150;
const RETRY_INTERVAL = 1000;

// NOTE: this type aliases Object to catch any other possible response.

// Convert a request rejection to a message string.
function requestErrorToMessage(err: any) {
  if (err instanceof Error) {
    return String(err);
  }
  return `${err.error}: ${err.message}`;
}

export function isErrorWithCode(codeWanted: any, error: any): boolean {
  if (Array.isArray(codeWanted) && codeWanted.includes(error.code)) {
    return true;
  }
  else if (error.code === codeWanted) {
    return true;
  }

  return false;
}

export class RemoteFirefox {
  client: MessagingClient;
  checkedForAddonReloading: boolean;

  constructor() {
    this.client = this.createClient();
    this.checkedForAddonReloading = false;
  }

  /**
   * Create a client with all listeners attached.
   *
   * This has to be used for every (re)connection attempt, otherwise errors
   * emitted by a fresh client would have no listener and be thrown as
   * uncaught exceptions.
   */
  private createClient(): MessagingClient {
    const client = new MessagingClient();

    client.on("disconnect", () => {
      logger.debug("Received \"disconnect\" from Firefox client");
    });
    client.on("end", () => {
      logger.debug("Received \"end\" from Firefox client");
    });
    client.on("unsolicited-event", (info) => {
      logger.debug(`Received message from client: ${JSON.stringify(info)}`);
    });
    client.on("rdp-error", (rdpError) => {
      logger.debug(`Received error from client: ${JSON.stringify(rdpError)}`);
    });
    client.on("error", (error) => {
      logger.debug(`Received error from client: ${String(error)}`);
    });

    return client;
  }

  /**
   * Connect to RDP, retrying while Zotero starts.
   *
   * `shouldAbort` stops the retry loop when the runner is closed during
   * startup, instead of waiting through all `MAX_RETRIES`.
   */
  async connect(
    port: number,
    shouldAbort?: () => boolean,
  ): Promise<MessagingClient> {
    let lastError;

    for (const _ of Array.from({ length: MAX_RETRIES })) {
      if (shouldAbort?.())
        throw new Error("Zotero startup aborted");

      try {
        this.client = this.createClient();
        await this.client.connect(port);
        return this.client;
      }
      catch (error: any) {
        logger.debug("Failed to connecte to RDP client, retry...");
        if (isErrorWithCode("ECONNREFUSED", error)) {
          if (shouldAbort?.())
            throw new Error("Zotero startup aborted");
          await new Promise(resolve => setTimeout(resolve, RETRY_INTERVAL));
          lastError = error;
        }
        else {
          throw error;
        }
      }
    }

    logger.error(`Unable to connect to Zotero. Too many retries.`);
    throw lastError;
  }

  disconnect(): void {
    this.client.disconnect();
  }

  /**
   * Read the PID of the process serving the root target.
   *
   * Remote debugging can connect to a content process; only the parent
   * process descriptor identifies the actual Zotero process started by the
   * launcher (and the console actor used to ask it to quit).
   */
  async getMainProcessInfo(): Promise<{ pid: number; consoleActor: string }> {
    let rootResponse: any;
    try {
      rootResponse = await this.client.request({
        to: "root",
        type: "getProcess",
        id: 0,
      });
    }
    catch (err) {
      const message = requestErrorToMessage(err);
      throw new Error(`Remote Firefox: getProcess() error: ${message}`);
    }

    const descriptorActor = rootResponse?.processDescriptor?.actor;
    if (typeof descriptorActor !== "string" || descriptorActor.length === 0) {
      throw new Error(
        "Remote Firefox: getProcess() did not return a parent process descriptor actor.",
      );
    }

    let targetResponse: any;
    try {
      targetResponse = await this.client.request({
        to: descriptorActor,
        type: "getTarget",
      });
    }
    catch (err) {
      const message = requestErrorToMessage(err);
      throw new Error(`Remote Firefox: getTarget() error: ${message}`);
    }

    const process = targetResponse?.process;
    const pid = process?.processID;
    const consoleActor = process?.consoleActor;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
      throw new Error(
        "Remote Firefox: parent process target did not report a valid processID.",
      );
    }
    if (typeof consoleActor !== "string" || consoleActor.length === 0) {
      throw new Error(
        "Remote Firefox: parent process target did not report a console actor.",
      );
    }

    return { pid, consoleActor };
  }

  /**
   * Ask the Zotero parent process to shut down through its remote console.
   */
  async requestGracefulQuit(): Promise<void> {
    const { consoleActor } = await this.getMainProcessInfo();
    try {
      await this.client.request({
        to: consoleActor,
        type: "evaluateJSAsync",
        text: "Services.startup.quit(Services.startup.eAttemptQuit)",
      });
    }
    catch (err) {
      const message = requestErrorToMessage(err);
      throw new Error(`Remote Firefox: evaluateJSAsync() error: ${message}`);
    }
  }

  private async addonRequest(addon: any, request: string) {
    try {
      const response = await this.client.request({
        to: addon.actor,
        type: request,
      });
      return response;
    }
    catch (err) {
      logger.debug(`Client responded to '${request}' request with error: ${err}`);
      const message = requestErrorToMessage(err);
      throw new Error(`Remote Firefox: addonRequest() error: ${message}`);
    }
  }

  private async getAddonsActor() {
    try {
      // getRoot should work since Firefox 55 (bug 1352157).
      const response = await this.client.request("getRoot");
      if (response.addonsActor == null) {
        return Promise.reject(
          new Error(
            "This version of Firefox does not provide an add-ons actor for "
            + "remote installation.",
          ),
        );
      }
      return response.addonsActor;
    }
    catch (err) {
      // Fallback to listTabs otherwise, Firefox 49 - 77 (bug 1618691).
      logger.debug(`Falling back to listTabs because getRoot failed", ${err}`);
    }

    try {
      const response = await this.client.request("listTabs");
      // addonsActor was added to listTabs in Firefox 49 (bug 1273183).
      if (response.addonsActor == null) {
        logger.debug(
          "listTabs returned a falsey addonsActor: "
          + `${JSON.stringify(response)}`,
        );
        return Promise.reject(
          new Error(
            "This is an older version of Firefox that does not provide an "
            + "add-ons actor for remote installation. Try Firefox 49 or "
            + "higher.",
          ),
        );
      }
      return response.addonsActor;
    }
    catch (err) {
      logger.debug(`listTabs error: ${err}`);
      const message = requestErrorToMessage(err);
      throw new Error(`Remote Firefox: listTabs() error: ${message}`);
    }
  }

  async installTemporaryAddon(addonPath: string): Promise<any> {
    const addonsActor = await this.getAddonsActor();

    try {
      const response = await this.client.request({
        to: addonsActor,
        type: "installTemporaryAddon",
        addonPath,
        // openDevTools: true,
      });
      logger.debug(`installTemporaryAddon: ${JSON.stringify(response)}`);
      logger.info(`Installed ${addonPath} as a temporary add-on`);
      return response;
    }
    catch (err) {
      const message = requestErrorToMessage(err);
      throw new Error(`installTemporaryAddon: Error: ${message}`);
    }
  }

  private async getInstalledAddon(addonId: string) {
    try {
      const response = await this.client.request("listAddons");
      for (const addon of response.addons) {
        if (addon.id === addonId) {
          return addon;
        }
      }
      logger.debug(
        `Remote Firefox has these addons: ${response.addons.map((a: any) => a.id)}`,
      );
      return Promise.reject(
        new Error(
          "The remote Firefox does not have your extension installed",
        ),
      );
    }
    catch (err) {
      const message = requestErrorToMessage(err);
      throw new Error(`Remote Firefox: listAddons() error: ${message}`);
    }
  }

  private async checkForAddonReloading(addon: any) {
    if (this.checkedForAddonReloading) {
      // We only need to check once if reload() is supported.
      return addon;
    }
    else {
      /**
       * {
       *   "from": "server1.conn0.webExtensionDescriptor8",
       *   "requestTypes": [
       *     "reload",
       *     "terminateBackgroundScript",
       *     "connect",
       *     "getTarget",
       *     "reloadDescriptor",
       *     "getWatcher"
       *   ]
       * }
       *
       */
      const response = await this.addonRequest(addon, "requestTypes");
      // logger.debug("this.addonRequest(addon, 'requestTypes')", response);

      if (!response.requestTypes.includes("reload")) {
        const supportedRequestTypes = JSON.stringify(response.requestTypes);
        logger.debug(`Remote Firefox only supports: ${supportedRequestTypes}`);
        throw new Error(
          "This Firefox version does not support add-on reloading. "
          + "Re-run with --no-reload",
        );
      }
      else {
        this.checkedForAddonReloading = true;
        return addon;
      }
    }
  }

  async reloadAddon(addonId: string): Promise<void> {
    const addon = await this.getInstalledAddon(addonId);
    // logger.debug(`Reload addon: ${JSON.stringify(addon)}`);
    // Reload addon: {"actor":"server1.conn0.webExtensionDescriptor8","debuggable":true,"hidden":false,"iconURL":"file:///D:/Code/Zotero/zotero-format-metadata/build/addon/content/icons/favicon@0.5x.png","id":"zotero-format-metadata@northword.cn","isSystem":false,"isWebExtension":true,"manifestURL":"moz-extension://d6d93075-0004-4850-b421-30347a44928c/manifest.json","name":"Linter for Zotero","temporarilyInstalled":true,"traits":{"supportsReloadDescriptor":true,"watcher":true},"url":"file:///D:/Code/Zotero/zotero-format-metadata/build/addon/","warnings":[]}
    await this.checkForAddonReloading(addon);
    await this.addonRequest(addon, "reload");
    logger.success(`Last extension reload: ${new Date().toTimeString()}`);
  }
}

export function findFreeTcpPort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr && typeof addr !== "string") {
        const freeTcpPort = addr.port;
        srv.close(() => resolve(freeTcpPort));
      }
    });
  });
}

// export async function findFreeTcpPort() {
//   const srv = net.createServer();
//   srv.listen(0, "127.0.0.1", () => {
//     const freeTcpPort = srv.address()?.port;
//     srv.close();
//     return freeTcpPort;
//   });
// }
