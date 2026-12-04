"use client";

import { ErrorBox } from "@/components/shared";
import { useResource } from "@/lib/api";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function SharedNote({
  path,
  id,
  close,
}: {
  path: string;
  id: string;
  close: () => void;
}) {
  const data = useResource<{ memory: { title: string; text: string } }>(
    path + "/" + id,
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto workspace-dialog">
        <DialogHeader>
          <DialogTitle>
            {data.data?.memory.title ?? "Shared memory"}
          </DialogTitle>
          <DialogDescription>
            Wording this connection chose to share with you.
          </DialogDescription>
        </DialogHeader>
        {data.loading && <p>Loading memory…</p>}
        {data.error && <ErrorBox message={data.error} />}
        {data.data && (
          <blockquote className="vault-excerpt">
            {data.data.memory.text}
          </blockquote>
        )}
      </DialogContent>
    </Dialog>
  );
}
