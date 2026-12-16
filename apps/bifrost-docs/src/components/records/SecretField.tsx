import { useEffect, useRef, useState } from "react";
import { useWorkflowMutation } from "@/lib/data";
import { Check, CircleUser, Copy, ExternalLink, Eye, EyeOff, KeyRound, Loader2, Pencil, ShieldCheck, Timer } from "lucide-react";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { BfButton } from "@/components/bifrost/BfButton";
import { BfDialog } from "@/components/bifrost/BfDialog";
import { BfTextField, BfTextarea } from "@/components/bifrost/BfField";
import "./SecretField.css";

export const REVEAL_SECRET = "functions/secrets.py::docs_reveal_secret";
export const SET_SECRET = "functions/secrets.py::docs_set_password_secret";
const CLIPBOARD_CLEAR_MS = 30_000;
const HIDE_AFTER_MS = 60_000;
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

async function copyThenClear(value: string) {
  await navigator.clipboard.writeText(value);
  window.setTimeout(() => { navigator.clipboard.readText?.().then(current => { if (current === value) void navigator.clipboard.writeText(""); }).catch(() => undefined); }, CLIPBOARD_CLEAR_MS);
}

/** Masked password with audited reveal, copy (clipboard cleared after 30 s) and a live one-time code. */
export function SecretField({ passwordId, hasPassword, hasTotp, itglueOtp = false, canEdit, compact = false, onChanged }: { passwordId: string; hasPassword: boolean; hasTotp: boolean; itglueOtp?: boolean; canEdit: boolean; compact?: boolean; onChanged?: () => void }) {
  const reveal = useWorkflowMutation<{ password?: string; notes?: string; otp_code?: string; expires_in?: number }>(REVEAL_SECRET);
  const [secret, setSecret] = useState<{ password: string; notes: string } | null>(null);
  const [otp, setOtp] = useState<{ code: string; until: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState<"" | "password" | "otp">("");
  const [busy, setBusy] = useState<"" | "password" | "otp" | "copy">("");
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const hideTimer = useRef<number>();

  useEffect(() => () => window.clearTimeout(hideTimer.current), []);
  useEffect(() => { setSecret(null); setOtp(null); setError(""); }, [passwordId]);
  useEffect(() => {
    if (!otp) return;
    const tick = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(tick);
  }, [otp]);
  useEffect(() => { if (otp && now >= otp.until) setOtp(null); }, [now, otp]);
  useEffect(() => { if (!copied) return; const t = window.setTimeout(() => setCopied(""), 1500); return () => window.clearTimeout(t); }, [copied]);

  async function fetchPassword() {
    const result = await reveal.mutate({ password_id: passwordId, field: "password" });
    const value = { password: result?.password ?? "", notes: result?.notes ?? "" };
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setSecret(null), HIDE_AFTER_MS);
    return value;
  }
  async function toggle() {
    if (secret) { setSecret(null); return; }
    setBusy("password"); setError("");
    try { setSecret(await fetchPassword()); } catch (failure) { setError(errorText(failure)); } finally { setBusy(""); }
  }
  async function copyPassword() {
    setBusy("copy"); setError("");
    try { const value = secret ?? await fetchPassword(); await copyThenClear(value.password); setCopied("password"); } catch (failure) { setError(errorText(failure)); } finally { setBusy(""); }
  }
  async function showOtp() {
    setBusy("otp"); setError("");
    try { const result = await reveal.mutate({ password_id: passwordId, field: "otp" }); setOtp({ code: result?.otp_code ?? "", until: Date.now() + (result?.expires_in ?? 30) * 1000 }); setNow(Date.now()); }
    catch (failure) { setError(errorText(failure)); } finally { setBusy(""); }
  }
  const remaining = otp ? Math.max(0, Math.ceil((otp.until - now) / 1000)) : 0;

  return <div className={`secret-field${compact ? " is-compact" : ""}`}>
    {hasPassword ? <div className="secret-field__row">
      <span className="secret-field__value" aria-live="polite">{secret ? <code>{secret.password || "(empty)"}</code> : <span aria-label="Hidden password">••••••••••••</span>}</span>
      <span className="secret-field__actions">
        <button type="button" className="secret-field__button" onClick={() => void toggle()} disabled={busy !== ""} aria-label={secret ? "Hide password" : "Reveal password"} title={secret ? "Hide" : "Reveal (recorded in the audit trail)"}>{busy === "password" ? <Loader2 className="spin" size={14} /> : secret ? <EyeOff size={14} /> : <Eye size={14} />}<span>{secret ? "Hide" : "Reveal"}</span></button>
        <button type="button" className="secret-field__button" onClick={() => void copyPassword()} disabled={busy !== ""} aria-label="Copy password" title="Copy (clipboard clears after 30 seconds)">{busy === "copy" ? <Loader2 className="spin" size={14} /> : copied === "password" ? <Check size={14} /> : <Copy size={14} />}<span>{copied === "password" ? "Copied" : "Copy"}</span></button>
      </span>
    </div> : <p className="secret-field__empty">No password stored.</p>}
    {hasTotp && <div className="secret-field__row">
      <span className="secret-field__value">{otp ? <><code className="secret-field__otp">{otp.code.replace(/(\d{3})(\d{3})/, "$1 $2")}</code><span className="secret-field__timer" style={{ "--secret-progress": `${(remaining / 30) * 100}%` } as React.CSSProperties}><Timer size={12} aria-hidden="true" />{remaining}s</span></> : <span className="secret-field__muted">One-time code</span>}</span>
      <span className="secret-field__actions">
        {otp ? <button type="button" className="secret-field__button" onClick={() => { void copyThenClear(otp.code).then(() => setCopied("otp")); }} aria-label="Copy one-time code">{copied === "otp" ? <Check size={14} /> : <Copy size={14} />}<span>{copied === "otp" ? "Copied" : "Copy"}</span></button>
          : <button type="button" className="secret-field__button" onClick={() => void showOtp()} disabled={busy !== ""} aria-label="Show one-time code">{busy === "otp" ? <Loader2 className="spin" size={14} /> : <ShieldCheck size={14} />}<span>Show code</span></button>}
      </span>
    </div>}
    {!hasTotp && itglueOtp && <p className="secret-field__hint">This login uses a one-time code in IT Glue that hasn’t been imported yet. {canEdit ? "A Docs administrator can import it from an IT Glue export, or add the seed with Change password." : "Ask a Docs administrator to import it."}</p>}
    {secret?.notes && <div className="secret-field__notes"><span className="secret-field__label">Notes</span><p>{secret.notes}</p></div>}
    {error && <p role="alert" className="secret-field__error">{error}</p>}
    {canEdit && !compact && <button type="button" className="secret-field__link" onClick={() => setEditing(true)}><Pencil size={13} aria-hidden="true" />{hasPassword ? "Change password" : "Set password"}</button>}
    {editing && <SecretEditor passwordId={passwordId} hasTotp={hasTotp} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); setSecret(null); setOtp(null); onChanged?.(); }} />}
  </div>;
}

/** List-row quick actions (IT Glue style): copy username, password and one-time code, open the URL. Secrets go through the audited reveal. */
export function SecretCopyButtons({ passwordId, username, url, hasPassword, hasTotp }: { passwordId: string; username?: string; url?: string; hasPassword: boolean; hasTotp: boolean }) {
  const reveal = useWorkflowMutation<{ password?: string; otp_code?: string }>(REVEAL_SECRET);
  const [busy, setBusy] = useState<"" | "password" | "otp">("");
  const [copied, setCopied] = useState<"" | "username" | "password" | "otp">("");
  const [error, setError] = useState("");
  useEffect(() => { if (!copied) return; const t = window.setTimeout(() => setCopied(""), 1500); return () => window.clearTimeout(t); }, [copied]);
  async function copySecret(field: "password" | "otp") {
    setBusy(field); setError("");
    try {
      const result = await reveal.mutate({ password_id: passwordId, field });
      await copyThenClear((field === "otp" ? result?.otp_code : result?.password) ?? "");
      setCopied(field);
    } catch (failure) { setError(errorText(failure)); } finally { setBusy(""); }
  }
  async function copyUsername() {
    try { await navigator.clipboard.writeText(username ?? ""); setCopied("username"); } catch (failure) { setError(errorText(failure)); }
  }
  const href = url && /^https?:\/\//i.test(url) ? url : url ? `https://${url}` : "";
  const icon = (field: "username" | "password" | "otp", Idle: typeof Copy) => busy === field ? <Loader2 className="spin" size={15} /> : copied === field ? <Check size={15} /> : <Idle size={15} />;
  return <span className="secret-actions" title={error || undefined}>
    <button type="button" onClick={() => void copyUsername()} disabled={!username} aria-label="Copy username" title={username ? "Copy username" : "No username"}>{icon("username", CircleUser)}</button>
    <button type="button" onClick={() => void copySecret("password")} disabled={!hasPassword || busy !== ""} aria-label="Copy password" title={hasPassword ? "Copy password (clipboard clears after 30 seconds)" : "No password stored"}>{icon("password", KeyRound)}</button>
    <button type="button" onClick={() => void copySecret("otp")} disabled={!hasTotp || busy !== ""} aria-label="Copy one-time code" title={hasTotp ? "Copy one-time code" : "No one-time code"}>{icon("otp", ShieldCheck)}</button>
    {href ? <a href={href} target="_blank" rel="noopener noreferrer" aria-label="Open URL" title={url}><ExternalLink size={15} /></a> : <span className="secret-actions__off" aria-hidden="true"><ExternalLink size={15} /></span>}
    {error && <span role="alert" className="secret-actions__error">Failed</span>}
  </span>;
}

function SecretEditor({ passwordId, hasTotp, onClose, onSaved }: { passwordId: string; hasTotp: boolean; onClose: () => void; onSaved: () => void }) {
  const save = useWorkflowMutation(SET_SECRET);
  const [password, setPassword] = useState("");
  const [notes, setNotes] = useState("");
  const [otp, setOtp] = useState("");
  const [clearOtp, setClearOtp] = useState(false);
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  async function submit() {
    setError("");
    try {
      await save.mutate({ password_id: passwordId, password: password || null, notes: notes || null, otp_secret: clearOtp ? "" : otp || null });
      onSaved();
    } catch (failure) { setError(errorText(failure)); }
  }
  return <BfDialog open onOpenChange={open => { if (!open && !save.loading) onClose(); }} title="Change password" description="Values are encrypted before they are stored. Leave a field blank to keep its current value."
    footer={<><BfButton variant="secondary" disabled={save.loading} onClick={onClose}>Cancel</BfButton><BfButton disabled={save.loading || (!password && !notes && !otp && !clearOtp)} icon={save.loading ? <Loader2 className="spin" size={15} /> : <KeyRound size={15} />} onClick={() => void submit()}>{save.loading ? "Saving…" : "Save"}</BfButton></>}>
    <div className="editor-form">
      <div className="secret-editor__password"><BfTextField label="New password" type={show ? "text" : "password"} autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} /><button type="button" className="secret-field__button" onClick={() => setShow(value => !value)} aria-label={show ? "Hide typed password" : "Show typed password"}>{show ? <EyeOff size={14} /> : <Eye size={14} />}</button></div>
      <BfTextarea label="Notes" hint="Replaces the stored notes when filled in." value={notes} onChange={event => setNotes(event.target.value)} />
      <BfTextField label="One-time password seed" hint="Base32 secret from the authenticator setup (optional)." value={otp} onChange={event => { setOtp(event.target.value); setClearOtp(false); }} autoComplete="off" />
      {hasTotp && <label className="secret-editor__clear"><input type="checkbox" checked={clearOtp} onChange={event => setClearOtp(event.target.checked)} /> Remove the stored one-time password seed</label>}
      {error && <BfAlert tone="danger" title="Could not save">{error}</BfAlert>}
    </div>
  </BfDialog>;
}
