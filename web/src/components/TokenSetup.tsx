import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { attempt, useStore } from "../lib/store";
import type { Profile } from "../lib/types";
import { TerminalView } from "./TerminalView";
import { Button } from "./ui/Button";
import { Input } from "./ui/Input";
import { Modal } from "./ui/Modal";

/**
 * Signs an account in with a long-lived token: `claude setup-token` runs in
 * the hub and shows here; once it prints the token the hub keeps it for that
 * account's sessions and the dialog closes. A token made elsewhere can be
 * pasted instead.
 */
export function TokenSetupDialog({ profile, onClose, onSaved }: { profile: Profile; onClose: () => void; onSaved: () => void }) {
  const [terminalId, setTerminalId] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "running" | "ended">("idle");
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState("");

  const start = async () => {
    const started = await attempt(() => api.startTokenSetup(profile.id));
    if (!started) return;
    setTerminalId(started.terminalId);
    setState("running");
  };

  // A fresh sign-in starts straight away; one that has a token waits to be asked.
  useEffect(() => {
    if (!profile.token) void start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (state !== "running") return;
    const timer = window.setInterval(async () => {
      const now = await api.tokenSetupState(profile.id).catch(() => null);
      if (now?.state === "saved") {
        window.clearInterval(timer);
        useStore.getState().notify(`${profile.name} now signs in with its long-lived token.`);
        onSaved();
      } else if (now?.state === "ended") {
        setState("ended");
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [state, profile.id, profile.name, onSaved]);

  const close = () => {
    if (state === "running") void api.cancelTokenSetup(profile.id).catch(() => undefined);
    onClose();
  };
  const savePasted = async () => {
    if (await attempt(() => api.saveProfileToken(profile.id, pasted), `${profile.name} now signs in with its long-lived token.`)) onSaved();
  };
  const removeToken = async () => {
    if (await attempt(() => api.removeProfileToken(profile.id), `${profile.name} signs in with its own folder again.`)) onSaved();
  };

  return (
    <Modal
      open
      onOpenChange={(open) => !open && close()}
      title={`Long-lived token: ${profile.name}`}
      description="claude setup-token signs in through the browser and makes a token valid for a year. The hub keeps it and starts this account's sessions with it."
      maxWidth="max-w-3xl"
      disableOutsideClose
      footer={
        <div className="flex w-full items-center gap-2">
          <button type="button" className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={() => setPasting((value) => !value)}>
            {pasting ? "Run setup-token instead" : "Paste a token instead"}
          </button>
          <span className="flex-1" />
          <Button variant="ghost" onClick={close}>
            Close
          </Button>
        </div>
      }
    >
      <div className="space-y-3 p-4 text-xs">
        {profile.token && (
          <div className="flex items-center gap-2 rounded-md border px-3 py-2">
            <span className="flex-1">Has a token since {new Date(profile.token.createdAt).toLocaleDateString()}.</span>
            <Button variant="ghost" size="sm" onClick={() => void removeToken()}>
              Remove token
            </Button>
          </div>
        )}
        {pasting ? (
          <div className="flex gap-2">
            <Input type="password" autoFocus placeholder="sk-ant-oat01-..." value={pasted} onChange={(event) => setPasted(event.target.value)} />
            <Button variant="primary" disabled={!pasted.trim()} onClick={() => void savePasted()}>
              Save
            </Button>
          </div>
        ) : terminalId && state !== "idle" ? (
          <>
            <div className="h-[340px] overflow-hidden rounded-md border bg-background p-1">
              <TerminalView key={terminalId} terminalId={terminalId} projectId="global" onExit={() => setState((value) => (value === "running" ? "ended" : value))} />
            </div>
            {state === "ended" && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <span className="flex-1">It ended without a token.</span>
                <Button variant="ghost" size="sm" onClick={() => void start()}>
                  Run it again
                </Button>
              </div>
            )}
          </>
        ) : (
          <Button variant="primary" onClick={() => void start()}>
            Make a new token
          </Button>
        )}
      </div>
    </Modal>
  );
}
