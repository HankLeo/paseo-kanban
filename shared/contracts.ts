import type { PaseoAgent, PaseoWorkspace } from "@getpaseo/client";

/** Client-owned snapshot of a configured app host; no cross-host plugin RPC. */
export interface KanbanHost {
  id: string;
  name: string;
  serverId: string;
  reachable: boolean;
  error: string | null;
  workspaces: PaseoWorkspace[];
  agents: PaseoAgent[];
}
