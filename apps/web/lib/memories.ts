export type MemorySource = {
  kind: "manual" | "import";
  label?: string;
  reference?: string;
  capturedAt?: string;
};

export type MemorySummary = {
  bankId?: string | null;
  pinned?: boolean;
  id: string;
  title: string;
  source: MemorySource;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  revision: string;
  sharedConnectionIds: string[];
  assistantAccess: boolean;
};

export type MemoryRecord = MemorySummary & { text: string };

export type MemoryBank = {
  id: string;
  name: string;
  isDefault: boolean;
  boardLabel?: boolean;
  assistantVisible: boolean;
};
