import { useEffect, useState, useSyncExternalStore } from "react";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { listen } from "@tauri-apps/api/event";
import { getVersion } from "@tauri-apps/api/app";
import { LoaderCircle, Zap } from "lucide-react";
import { type IndexStatus, indexStatus, installService } from "../api/search";
import { setDefaultExplorer } from "../api/system";
import { COLUMNS, type ColId } from "./columns";
import { formatCount } from "./format";
import { GROUP_LABEL, type GroupBy } from "./groups";
import { usePref } from "./store";
import { COLORS, HEX, nameOf, tags } from "./tags";
import { checkNow } from "./Update";
import { Scroll } from "./Scroll";
import { Switch as SdkSwitch, SwitchThumb } from "@ui-sdk/react/switch";
import { Check, Seg } from "./controls";
import { ActionsSection, ShortcutsSection } from "./SettingsMore";
import { ContentSection } from "./ContentFolders";
import { hint } from "./keys";
import type { Theme } from "./theme";
import { RulesSection } from "./Rules";
import { ThemeSection, useLegible } from "./Themes";
import "./settings.css";

type View = "list" | "grid" | "columns";
const VIEWS: [View, string][] = [["list", "Lista"], ["grid", "Grade"], ["columns", "Colunas"]];
const DEFAULT_COLS: ColId[] = ["modified", "kind", "size"];
const SERVICE = { running: "Ativa: índice NTFS pelo serviço, todos os discos", stopped: "Serviço parado: busca por varredura, mais lenta", "not-installed": "Desligada: busca por varredura, mais lenta" };

type Props = {
  open: boolean;
  onClose: () => void;
  dual: { on: boolean; toggle: () => void };
  isDefault: boolean;
  onDefault: (on: boolean) => void;
  onEditTheme: (t: Theme) => void;
  /** "Aplicar agora" de uma regra: move o que já está na pasta */
  onApplyRule: (paths: string[], dest: string) => void;
};

function Switch({ label, hint, on, onChange, disabled }: { label: string; hint?: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <label className="set-row">
      <span className="set-l">{label}{hint && <small>{hint}</small>}</span>
      <SdkSwitch className="sw" checked={on} disabled={disabled} onCheckedChange={onChange}><SwitchThumb className="sw-thumb" /></SdkSwitch>
    </label>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <div className="set-row"><span className="set-l">{label}{hint && <small>{hint}</small>}</span>{children}</div>;
}

/** Configurações: reúne as preferências do app; tudo vale na hora e fica salvo. */
export function Settings({ open, onClose, dual, isDefault, onDefault, onEditTheme, onApplyRule }: Props) {
  const colors = useLegible();
  const [view, setView] = usePref<View>("view", "list");
  const [hidden, setHidden] = usePref("hidden", false);
  const [preview, setPreview] = usePref("preview", true);
  const [density, setDensity] = usePref<"comfortable" | "compact">("density", "comfortable");
  const [cols, setCols] = usePref<ColId[]>("columns", DEFAULT_COLS);
  const [group, setGroup] = usePref<GroupBy>("group", "none");
  const tagState = useSyncExternalStore(tags.subscribe, tags.get);

  // busca: estado do índice, ao abrir e pelo evento enquanto está aberto
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [statusErr, setStatusErr] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const readStatus = () => { setStatusErr(null); indexStatus().then(setStatus).catch((e) => setStatusErr(String(e))); };
  useEffect(() => {
    if (!open) return;
    readStatus();
    const un = listen<IndexStatus>("index-status", (e) => setStatus(e.payload));
    return () => { un.then((f) => f()); };
  }, [open]);
  const activate = () => {
    setInstalling(true); setStatusErr(null);
    installService().then(readStatus).catch((e) => setStatusErr(String(e))).finally(() => setInstalling(false));
  };

  // sistema: explorador padrão e atualização
  const [defBusy, setDefBusy] = useState(false);
  const [defErr, setDefErr] = useState<string | null>(null);
  const toggleDefault = (on: boolean) => {
    setDefBusy(true); setDefErr(null);
    setDefaultExplorer(on).then(onDefault).catch((e) => setDefErr(String(e))).finally(() => setDefBusy(false));
  };
  const [version, setVersion] = useState("");
  useEffect(() => { getVersion().then(setVersion).catch(() => {}); }, []);
  const [upd, setUpd] = useState<{ busy?: boolean; msg?: string }>({});
  const findUpdate = () => {
    setUpd({ busy: true });
    checkNow()
      .then((v) => setUpd({ msg: v ? `Jupter ${v} disponível: instale pelo botão na barra de título.` : "Você está na versão mais nova." }))
      .catch((e) => setUpd({ msg: `Não deu para procurar: ${e}` }));
  };
  useEffect(() => { if (open) { setUpd({}); setDefErr(null); } }, [open]);
  const installed = import.meta.env.PROD;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogBackdrop className="scrim" />
      <DialogContent className="ask set" style={colors}>
        <DialogTitle className="ask-t">Configurações</DialogTitle>
        <Scroll area="ask-sa" className="ask-body">
          <ThemeSection onEdit={onEditTheme} />

          <section>
            <h3>Geral</h3>
            <Row label="Vista das pastas novas" hint="Cada pasta lembra a vista em que você a deixou.">
              <Seg label="Vista das pastas novas" value={view} options={VIEWS} onChange={setView} />
            </Row>
            <Switch label="Mostrar itens ocultos" hint={hint("hidden")} on={hidden} onChange={setHidden} />
            <Switch label="Prévia à direita" hint={hint("preview")} on={preview} onChange={setPreview} />
            <Switch label="Dois painéis" hint={hint("dual")} on={dual.on} onChange={() => dual.toggle()} />
          </section>

          <section>
            <h3>Lista</h3>
            <Row label="Altura das linhas">
              <Seg label="Altura das linhas" value={density} options={[["comfortable", "Confortável"], ["compact", "Compacta"]]} onChange={setDensity} />
            </Row>
            <Row label="Agrupar por">
              <Seg label="Agrupar por" value={group} options={Object.entries(GROUP_LABEL) as [GroupBy, string][]} onChange={setGroup} />
            </Row>
            <div className="set-row col">
              <span className="set-l">Colunas<small>O Nome aparece sempre.</small></span>
              <div className="set-checks">
                {COLUMNS.map((c) => (
                  <label key={c.id}>
                    <Check checked={cols.includes(c.id)}
                      onChange={() => setCols((s) => (s.includes(c.id) ? s.filter((x) => x !== c.id) : [...s, c.id]))} />
                    {c.label}
                  </label>
                ))}
              </div>
            </div>
          </section>

          <section>
            <h3>Busca</h3>
            <div className="set-row">
              <span className="set-l">Busca instantânea
                <small>{status ? SERVICE[status.service] : statusErr ? "" : "Lendo o índice…"}</small>
              </span>
              {status && status.service !== "running" && (
                <button className="btn primary" disabled={installing} onClick={activate}>
                  {installing ? <LoaderCircle className="spin" size={14} aria-hidden /> : <Zap size={14} aria-hidden />}{installing ? "Ativando…" : "Ativar"}
                </button>
              )}
            </div>
            {statusErr && <p className="set-err" role="alert">{statusErr} <button className="btn ghost" onClick={readStatus}>Tentar de novo</button></p>}
            {status && (status.drives.length ? (
              <ul className="set-drives">
                {status.drives.map((d) => (
                  <li key={d.root}>
                    <span className="mono">{d.root.replace(/\\$/, "")}</span>
                    <span>{d.state === "indexing" ? <><i className="dot busy" />Indexando{d.progress != null ? ` ${Math.round(d.progress * 100)}%` : "…"}</>
                      : d.state === "unavailable" ? "Indisponível" : <><i className="dot" />{formatCount(d.entries)} itens</>}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="set-note">Nenhum disco indexado ainda.</p>)}
            <ContentSection open={open} />
          </section>

          <section>
            <h3>Etiquetas</h3>
            <div className="set-tags">
              {COLORS.map((c) => (
                <label key={c + (tagState.names[c] ?? "")} className="set-tag">
                  <i style={{ background: HEX[c] }} aria-hidden />
                  <input className="field" defaultValue={tagState.names[c] ?? ""} placeholder={nameOf({ names: {}, items: {} }, c)} aria-label={`Nome da etiqueta ${c}`}
                    maxLength={40} onBlur={(e) => { if (e.target.value.trim() !== (tagState.names[c] ?? "")) tags.rename(c, e.target.value); }}
                    onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
                </label>
              ))}
            </div>
            <p className="set-note">Vazio volta ao nome da cor.</p>
          </section>

          <ShortcutsSection />
          <ActionsSection />
          <RulesSection onApply={onApplyRule} />

          <section>
            <h3>Sistema</h3>
            <Switch label="Abrir pastas no Jupter" hint="Pastas, discos e Win+E abrem aqui em vez do Explorer do Windows."
              on={isDefault} disabled={defBusy} onChange={toggleDefault} />
            {defErr && <p className="set-err" role="alert">{defErr}</p>}
            <Row label="Atualizações" hint={upd.msg ?? (installed ? `Versão ${version}` : "Só no app instalado")}>
              <button className="btn" disabled={!installed || upd.busy} onClick={findUpdate}>{upd.busy ? "Procurando…" : "Procurar agora"}</button>
            </Row>
          </section>
        </Scroll>
        <div className="ask-a">
          <button className="btn ghost" onClick={onClose}>Fechar</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
