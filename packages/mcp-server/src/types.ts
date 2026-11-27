export interface BridgeRequest {
  id: string;
  action: string;
  params?: Record<string, any>;
  targetClientId?: string;
}

export interface BridgeResponse {
  id: string;
  success: boolean;
  data?: any;
  error?: string;
}

export interface ConnectedFigmaClientInfo {
  clientId: string;
  fileName?: string;
  currentPage?: string;
  editorType?: string;
  active: boolean;
}

export interface FigmaPluginStatus {
  connected: boolean;
  mode?: "hub" | "spoke" | "stopped";
  fileName?: string;
  currentPage?: string;
  editorType?: string;
  activeClientId?: string;
  clients?: ConnectedFigmaClientInfo[];
}
