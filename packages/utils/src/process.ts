import process from "node:process";

export const ExitSignals = [
  "exit",
  "SIGABRT",
  "SIGALRM",
  "SIGHUP",
  "SIGINT",
  "SIGTERM",
] as const;

export function whenExit(cb: (_code: number | string) => any): void {
  ExitSignals.forEach((signal) => {
    process.once(
      signal,
      _code => cb(_code),
    );
  });
}
