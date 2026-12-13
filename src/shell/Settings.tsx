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
import "./settings.css";

type View = "list" | "grid" | "columns";
const VIEWS: [View, string][] = [["list", "Lista"], ["grid", "Grade"], ["columns", "Colunas"]];
export type Theme = "system" | "light" | "dark";
const THEMES: [Theme, string][] = [["system", "Sistema"], ["light", "Claro"], ["dark", "Escuro"]];
export type Gradient = "off" | "soft" | "medium" | "strong";
const GRADIENTS: [Gradient, string][] = [["off", "Desligado"], ["soft", "Suave"], ["medium", "Médio"], ["strong", "Forte"]];
/** Multiplicador de --glow-k (tokens.css); "strong" é o gradiente original. */
export const GLOW_K: Record<Gradient, number> = { off: 0, soft: 0.6, medium: 0.8, strong: 1 };
/** Cores do fundo (--bg-c1 canto de cima, --bg-c2 canto de baixo); o primeiro par é o da marca. */
export const GRAD_PAIRS: [string, [string, string]][] = [
  ["Roxo e ciano", ["#7C3AED", "#06B6D4"]],
  ["Azul e violeta", ["#2563EB", "#A855F7"]],
  ["Rosa e laranja", ["#EC4899", "#F97316"]],
  ["Verde e azul", ["#10B981", "#3B82F6"]],
  ["Âmbar e vermelho", ["#F59E0B", "#EF4444"]],
];
export const GRAD_DEFAULT = GRAD_PAIRS[0][1];
const DEFAULT_COLS: ColId[] = ["modified", "kind", "size"];
const SERVICE = { running: "Ativa: índice NTFS pelo serviço, todos os discos", stopped: "Serviço parado: busca por varredura, mais lenta", "not-installed": "Desligada: busca por varredura, mais lenta" };

type Props = {
  open: boolean;
  onClose: () => void;
  dual: { on: boolean; toggle: () => void };
  isDefault: boolean;
  onDefault: (on: boolean) => void;
};

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, t]) => <button key={v} className={v === value ? "on" : ""} aria-pressed={v === value} onClick={() => onChange(v)}>{t}</button>)}
    </div>
  );
}

function Switch({ label, hint, on, onChange, disabled }: { label: string; hint?: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <label className="set-row">
      <span className="set-l">{label}{hint && <small>{hint}</small>}</span>
      <input type="checkbox" role="switch" className="sw" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <div className="set-row"><span className="set-l">{label}{hint && <small>{hint}</small>}</span>{children}</div>;
}

/** Configurações: reúne as preferências do app; tudo vale na hora e fica salvo. */
export function Settings({ open, onClose, dual, isDefault, onDefault }: Props) {
  const [theme, setTheme] = usePref<Theme>("theme", "system");
  const [gradient, setGradient] = usePref<Gradient>("gradient", "soft");
  const [gradColors, setGradColors] = usePref<[string, string]>("gradColors", GRAD_DEFAULT);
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
      .then((v) => setUpd({ msg: v ? `Jupter ${v} disponível: instale pela faixa de baixo.` : "Você está na versão mais nova." }))
      .catch((e) => setUpd({ msg: `Não deu para procurar: ${e}` }));
  };
  useEffect(() => { if (open) { setUpd({}); setDefErr(null); } }, [open]);
  const installed = import.meta.env.PROD;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogBackdrop className="scrim" />
      <DialogContent className="ask set">
        <DialogTitle className="ask-t">Configurações</DialogTitle>
        <Scroll area="ask-sa" className="ask-body">
          <section>
            <h3>Aparência</h3>
            <Row label="Tema" hint="Sistema segue o claro ou escuro do Windows.">
              <Seg label="Tema" value={theme} options={THEMES} onChange={setTheme} />
            </Row>
            <Row label="Gradiente do fundo" hint="Desligado tira o gradiente.">
              <Seg label="Gradiente do fundo" value={gradient} options={GRADIENTS} onChange={setGradient} />
            </Row>
            <Row label="Cores do gradiente" hint="O roxo da seleção não muda.">
              <div className="set-grad" role="group" aria-label="Cores do gradiente">
                {GRAD_PAIRS.map(([name, [a, b]]) => {
                  const on = gradColors[0].toLowerCase() === a.toLowerCase() && gradColors[1].toLowerCase() === b.toLowerCase();
                  return <button key={name} className={on ? "on" : ""} aria-pressed={on} aria-label={name} title={name}
                    style={{ background: `linear-gradient(135deg, ${a}, ${b})` }} onClick={() => setGradColors([a, b])} />;
                })}
                <input type="color" aria-label="Cor do canto de cima" title="Cor do canto de cima" value={gradColors[0]} onChange={(e) => setGradColors([e.target.value, gradColors[1]])} />
                <input type="color" aria-label="Cor do canto de baixo" title="Cor do canto de baixo" value={gradColors[1]} onChange={(e) => setGradColors([gradColors[0], e.target.value])} />
                <button className="btn" disabled={gradColors[0] === GRAD_DEFAULT[0] && gradColors[1] === GRAD_DEFAULT[1]} onClick={() => setGradColors(GRAD_DEFAULT)}>Restaurar padrão</button>
              </div>
            </Row>
          </section>

          <section>
            <h3>Geral</h3>
            <Row label="Vista das pastas novas" hint="Cada pasta lembra a vista em que você a deixou.">
              <Seg label="Vista das pastas novas" value={view} options={VIEWS} onChange={setView} />
            </Row>
            <Switch label="Mostrar itens ocultos" hint="Ctrl+H" on={hidden} onChange={setHidden} />
            <Switch label="Prévia à direita" hint="Ctrl+P" on={preview} onChange={setPreview} />
            <Switch label="Dois painéis" hint="F3" on={dual.on} onChange={() => dual.toggle()} />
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
                    <input type="checkbox" checked={cols.includes(c.id)}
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
