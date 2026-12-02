"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { api } from "@/lib/api";
import { ErrorBox, errorText } from "@/components/shared";
export function SupportForm() {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [reference, setReference] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <Card className="mt-10">
      <CardHeader>
        <CardTitle>Contact alpha support</CardTitle>
        <CardDescription>
          Describe what happened. Leave out private messages, credentials, and
          sensitive details.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {reference ? (
          <div className="notice" role="status">
            Your request was saved. Reference:{" "}
            <strong className="text-foreground">{reference}</strong>.{" "}
            {email
              ? "We can use your email to follow up."
              : "No reply email was supplied."}
          </div>
        ) : (
          <form
            className="form-stack"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError(null);
              try {
                const r = await api<{ reference: string }>("/support", {
                  email: email.trim() || undefined,
                  message,
                });
                setReference(r.reference);
              } catch (e) {
                setError(errorText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            <div className="field">
              <Label htmlFor="support-email">
                Reply email{" "}
                <span className="font-normal text-muted-foreground">
                  (optional)
                </span>
              </Label>
              <Input
                id="support-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
              />
            </div>
            <div className="field">
              <Label htmlFor="support-message">How can we help?</Label>
              <Textarea
                id="support-message"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                required
                minLength={10}
                maxLength={3000}
                rows={5}
                placeholder="Include the approximate time and displayed error, without private content."
              />
            </div>
            {error && <ErrorBox message={error} />}
            <Button disabled={busy}>
              {busy ? "Saving your request…" : "Send support request"}
            </Button>
            <span className="text-xs text-muted-foreground leading-relaxed">
              Support tickets are encrypted in SharedMind’s storage. Add an
              email only if you want a reply.
            </span>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
