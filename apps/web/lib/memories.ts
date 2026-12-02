export type MemorySource = {
  kind: "manual" | "import";
  label?: string;
  reference?: string;
  capturedAt?: string;
};

export type MemorySummary = {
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
