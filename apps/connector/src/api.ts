import type { ConnectorStatus, PiList } from "@tally-bridge/shared";
import { z } from "zod";
import type { Bridge } from "./bridge";
import type { Entry } from "./log";

/** What the window can see and do. The token goes in but never comes back out. */
export type AppState = {
  version: string;
  link: Bridge["link"];
  tally: ConnectorStatus;
  pis: PiList; pisUpdatedAt: string | null;
  config: { serverUrl: string; tallyHost: string; tallyPort: number; hasToken: boolean; autostart: boolean };
  log: Entry[];
};
export const settingsSchema = z.object({
  serverUrl: z.string().trim().min(1), token: z.string().trim(), tallyHost: z.string().trim().min(1),
  tallyPort: z.coerce.number().int().min(1).max(65535), autostart: z.boolean(),
});
export type Settings = z.input<typeof settingsSchema>;
export type AppApi = {
  state(): Promise<AppState>;
  onState(fn: (s: AppState) => void): void;
  /** Resolves to a message when something needs correcting. */
  save(s: Settings): Promise<string | null>;
  openPi(id: string): Promise<void>;
  openWeb(): Promise<void>;
  openLogs(): Promise<void>;
};
