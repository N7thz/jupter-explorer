import { useState } from "react";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { sftpConnect } from "../api/vfs";
import { checkForm, type Server, serverId, serverName } from "./sftp";

const EMPTY = { host: "", port: "22", user: "", key: "", secret: "" };

/** "Conectar servidor SFTP": a senha vai ao Gerenciador de Credenciais do Windows, nunca para o localStorage. */
export function SftpDialog({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: (s: Server) => void }) {
  const [f, setF] = useState(EMPTY);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const bad = checkForm(f);
    if (bad) return setErr(bad);
    const port = Number(f.port || 22), host = f.host.trim(), user = f.user.trim(), key = f.key.trim() || undefined;
    const id = serverId(user, host, port);
    setBusy(true); setErr("");
    try {
      const { hostKey } = await sftpConnect({ id, host, port, user, key, secret: f.secret || undefined });
      onAdded({ id, name: serverName(user, host, port), host, port, user, key, hostKey });
      setF(EMPTY);
      onClose();
    } catch (x) { setErr(String(x).replace(/^Error: /, "")); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogBackdrop className="scrim" />
      <DialogContent className="ask" initialFocus="#sf-0">
        <form onSubmit={submit}>
          <DialogTitle className="ask-t">Conectar servidor SFTP</DialogTitle>
          <div className="row2">
            <label>Servidor<input id="sf-0" className="field" value={f.host} onChange={set("host")} placeholder="exemplo.com" spellCheck={false} /></label>
            <label>Porta<input className="field" type="number" value={f.port} onChange={set("port")} /></label>
          </div>
          <div className="row2" style={{ marginTop: "var(--s3)" }}>
            <label>Usuário<input className="field" value={f.user} onChange={set("user")} spellCheck={false} autoComplete="off" /></label>
            <label>Senha (ou frase da chave)<input className="field" type="password" value={f.secret} onChange={set("secret")} autoComplete="off" /></label>
          </div>
          <label style={{ marginTop: "var(--s3)" }}>Chave privada (opcional)<input className="field" value={f.key} onChange={set("key")} placeholder="C:\Users\você\.ssh\id_rsa" spellCheck={false} /></label>
          <p className="ask-b" style={{ marginTop: "var(--s3)", fontSize: "var(--text-xs)" }}>A senha fica guardada no Gerenciador de Credenciais do Windows. Apagar no servidor é de vez: não há Lixeira lá.</p>
          <p className={`ask-err${err ? " on" : ""}`} role="alert">{err}</p>
          <div className="ask-a"><button type="button" className="btn ghost" onClick={onClose} disabled={busy}>Cancelar</button><button className="btn primary" type="submit" disabled={busy}>{busy ? "Conectando…" : "Conectar"}</button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
