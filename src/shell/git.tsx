import { GitBranch } from "lucide-react";
import { useEffect, useState } from "react";
import { type GitStatus, gitStatus } from "../api/git";
import "./git.css";

const NONE: GitStatus = { branch: null, marks: {} };
const TITLE = { M: "Modificado no git", N: "Novo no git", I: "Ignorado pelo git", C: "Tem mudanças dentro (git)" };

/** Relê o status a cada nova leitura da pasta (`items` muda), sem segurar a lista: o Rust desiste em 1,5 s. */
export function useGit(dir: string, items: unknown): GitStatus {
  const [st, setSt] = useState<{ dir: string; st: GitStatus }>({ dir, st: NONE });
  useEffect(() => {
    let alive = true;
    // o watcher dispara várias leituras seguidas ao salvar; espera assentar
    const t = setTimeout(() => gitStatus(dir).then((s) => alive && setSt({ dir, st: s }), () => {}), 250);
    return () => { alive = false; clearTimeout(t); };
  }, [dir, items]);
  return st.dir === dir ? st.st : NONE;
}

export function GitMark({ git, name }: { git: GitStatus; name: string }) {
  const m = git.marks[name.toLowerCase()];
  if (!m) return null;
  return <span className={`git git-${m}`} title={TITLE[m]} aria-label={TITLE[m]}>{m === "C" ? "•" : m}</span>;
}

export function GitBranchLabel({ git }: { git: GitStatus }) {
  if (!git.branch) return null;
  return <span className="git-branch" title="Branch do git"><GitBranch size={12} strokeWidth={1.5} aria-hidden />{git.branch}</span>;
}
