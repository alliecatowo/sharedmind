"use client";

import type { MemoryBank } from "@/lib/memories";

export function BankChoice({ banks, value, onChange, label, withDefault, defaultLabel }: {
  banks: MemoryBank[]; value: string; onChange: (value: string) => void; label: string; withDefault?: boolean; defaultLabel?: string;
}) {
  const defaultBank = banks.find(bank => bank.isDefault);
  return <label className="grid gap-2 text-sm font-medium">
    {label}
    <select className="w-full rounded border bg-background p-2 font-normal" value={value} onChange={event => onChange(event.target.value)}>
      {withDefault && <option value="default">{defaultLabel ?? `Use default · ${defaultBank?.name ?? "Unfiled"}`}</option>}
      <option value="unfiled">Unfiled</option>
      {banks.map(bank => <option value={bank.id} key={bank.id}>{bank.name}</option>)}
    </select>
  </label>;
}
