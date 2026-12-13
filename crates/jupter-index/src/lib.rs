//! Índice de nomes de arquivos de um disco: montado pela MFT (com admin) ou por varredura,
//! busca por substring sem diferenciar maiúsculas nem acentos, salvo em disco num formato binário.

mod ntfs;
pub mod service;
pub use ntfs::{Change, Volume, build_from_mft, current_user_sid};

use memchr::memmem::Finder;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::path::Path;
use std::time::Instant;

/// Pai dos itens que ficam direto na raiz do disco.
pub const ROOT: u32 = u32::MAX;
/// Pipe do serviço `jupter-indexer`.
pub const PIPE: &str = r"\\.\pipe\jupter-index";
pub const LIMIT: usize = 200;

const DIR: u8 = 1;
const DEAD: u8 = 2;
const MAGIC: &[u8; 4] = b"JPIX";
const VERSION: u32 = 1;
const MAX_DEPTH: usize = 512;

#[derive(Clone, Copy)]
struct Entry {
    parent: u32,
    off: u32,
    foff: u32,
    len: u16,
    flen: u16,
    flags: u8,
}

/// Nomes originais e "dobrados" (minúsculas sem acento) em dois blocos contíguos, um registro
/// pequeno por item e o índice do pai; o caminho é montado só para os resultados.
#[derive(Clone, Default)]
pub struct Index {
    /// "C:\"
    pub root: String,
    /// (id do journal, próximo USN) de onde continuar; (0, 0) se montado por varredura
    pub journal: (u64, i64),
    names: String,
    folded: String,
    entries: Vec<Entry>,
    /// id do arquivo na MFT (ou hash do caminho, se por varredura), em paralelo a `entries`; vazio em índice salvo por versão antiga
    frns: Vec<u64>,
    by_frn: HashMap<u64, u32>,
    /// itens apagados ou renomeados ainda ocupando espaço (ver `compact`)
    waste: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub size: Option<u64>,
    /// ms desde epoch
    pub modified: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct SearchResult {
    pub hits: Vec<Hit>,
    pub total: usize,
    /// tempo da busca no índice
    pub ms: f64,
}

/// Minúsculas sem acento, o que a busca compara.
pub fn fold(s: &str, out: &mut String) {
    if s.is_ascii() {
        out.extend(s.bytes().map(|b| b.to_ascii_lowercase() as char));
        return;
    }
    // shortcut: só os acentos do Latin-1 (pt, es, fr, de); usar normalização NFD se pedirem outras línguas
    for c in s.chars().flat_map(char::to_lowercase) {
        out.push(match c {
            'à'..='å' => 'a',
            'ç' => 'c',
            'è'..='ë' => 'e',
            'ì'..='ï' => 'i',
            'ñ' => 'n',
            'ò'..='ö' => 'o',
            'ù'..='ü' => 'u',
            'ý' | 'ÿ' => 'y',
            c => c,
        });
    }
}

const FNV: u64 = 0xcbf29ce484222325;

fn fnv(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = (h ^ b as u64).wrapping_mul(0x100000001b3);
    }
    h
}

fn child_frn(parent: u64, name: &str) -> u64 {
    fnv(fnv(parent, b"\\"), name.to_lowercase().as_bytes())
}

/// Hash do caminho sem diferenciar maiúsculas; "C:\" e "C:" dão o mesmo valor.
pub fn path_frn(path: &str) -> u64 {
    path.split('\\').filter(|c| !c.is_empty()).fold(FNV, |h, c| child_frn(h, c))
}

impl Index {
    pub fn new(root: &str) -> Self {
        Index { root: root.to_string(), ..Default::default() }
    }

    /// Itens vivos.
    pub fn len(&self) -> usize {
        self.entries.iter().filter(|e| e.flags & DEAD == 0).count()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn push(&mut self, name: &str, parent: u32, is_dir: bool, frn: Option<u64>) -> u32 {
        let i = self.entries.len() as u32;
        self.entries.push(Entry { parent, off: 0, foff: 0, len: 0, flen: 0, flags: if is_dir { DIR } else { 0 } });
        self.set_name(i as usize, name);
        if let Some(frn) = frn {
            self.frns.push(frn);
            self.by_frn.insert(frn, i);
        }
        i
    }

    fn set_name(&mut self, i: usize, name: &str) {
        let (off, foff) = (self.names.len(), self.folded.len());
        self.names.push_str(name);
        fold(name, &mut self.folded);
        let e = &mut self.entries[i];
        e.off = off as u32;
        e.len = name.len() as u16;
        e.foff = foff as u32;
        e.flen = (self.folded.len() - foff) as u16;
    }

    fn name(&self, i: usize) -> &str {
        let e = &self.entries[i];
        &self.names[e.off as usize..][..e.len as usize]
    }

    fn folded_name(&self, i: usize) -> &str {
        let e = &self.entries[i];
        &self.folded[e.foff as usize..][..e.flen as usize]
    }

    /// Ancestrais do item, do mais próximo à raiz (limite evita laço se a MFT mudar no meio da leitura).
    fn ancestors(&self, i: usize) -> impl Iterator<Item = usize> + '_ {
        let mut cur = self.entries[i].parent;
        std::iter::from_fn(move || {
            (cur != ROOT).then(|| {
                let p = cur as usize;
                cur = self.entries[p].parent;
                p
            })
        })
        .take(MAX_DEPTH)
    }

    pub fn path(&self, i: usize) -> String {
        let mut parts: Vec<&str> = self.ancestors(i).map(|p| self.name(p)).collect();
        parts.reverse();
        parts.push(self.name(i));
        format!("{}{}", self.root, parts.join("\\"))
    }

    fn hit(&self, i: usize) -> Hit {
        Hit {
            path: self.path(i),
            name: self.name(i).to_string(),
            is_dir: self.entries[i].flags & DIR != 0,
            size: None,
            modified: None,
        }
    }

    /// Aplica uma mudança do journal (ou da MFT): cria, apaga, renomeia ou move.
    pub fn apply(&mut self, c: &Change) {
        let parent = self.by_frn.get(&c.parent).copied().unwrap_or(ROOT);
        match self.by_frn.get(&c.frn).copied() {
            Some(i) if c.deleted => {
                self.entries[i as usize].flags |= DEAD;
                self.by_frn.remove(&c.frn);
                self.waste += 1;
            }
            None if c.deleted => {}
            Some(i) => {
                let i = i as usize;
                let e = &mut self.entries[i];
                e.parent = parent;
                e.flags = if c.is_dir { DIR } else { 0 };
                if self.name(i) != c.name {
                    self.set_name(i, &c.name);
                    self.waste += 1;
                }
            }
            None => {
                self.push(&c.name, parent, c.is_dir, Some(c.frn));
            }
        }
    }

    /// Aplica mudança em um caminho completo do disco (varredura + watcher): só vale em índice montado por `build_from_scan`.
    pub fn apply_path(&mut self, path: &Path, is_dir: bool, deleted: bool) {
        let (Some(name), Some(parent)) = (path.file_name(), path.parent()) else { return };
        let frn = path_frn(&path.to_string_lossy());
        self.apply(&Change { frn, parent: path_frn(&parent.to_string_lossy()), name: name.to_string_lossy().into(), is_dir, deleted });
    }

    /// `apply`/`apply_path` só funcionam se todo item tem frn (índice salvo por varredura antiga não tem).
    pub fn is_live(&self) -> bool {
        self.frns.len() == self.entries.len()
    }

    /// Vale a pena compactar (muito espaço ocupado por apagados/renomeados).
    pub fn wasteful(&self) -> bool {
        self.waste > 1000 && self.waste > self.entries.len() / 8
    }

    /// Reescreve sem os apagados e sem os nomes antigos dos renomeados.
    pub fn compact(&mut self) {
        let mut map = vec![ROOT; self.entries.len()];
        let mut n = 0;
        for (i, e) in self.entries.iter().enumerate() {
            if e.flags & DEAD == 0 {
                map[i] = n;
                n += 1;
            }
        }
        let mut out = Index { root: self.root.clone(), journal: self.journal, ..Default::default() };
        for (i, e) in self.entries.iter().enumerate().filter(|(_, e)| e.flags & DEAD == 0) {
            // pai apagado (filho órfão) vai para a raiz
            let parent = if e.parent == ROOT { ROOT } else { map[e.parent as usize] };
            out.push(self.name(i), parent, e.flags & DIR != 0, self.frns.get(i).copied());
        }
        *self = out;
    }

    /// Varre `root` ("C:\") sem admin. `progress` recebe o índice parcial a cada ~64 mil itens e
    /// devolve `false` para cancelar (aí devolve `None`).
    pub fn build_from_scan(root: &str, mut progress: impl FnMut(&Index) -> bool) -> Option<Index> {
        let mut index = Index::new(root);
        // frn sintético = hash do caminho em minúsculas; shortcut: ~28 B a mais por item (frns + by_frn), colisão (rara) faz um item sumir; trocar por FRN real se pesar
        let mut stack: Vec<(u32, u64)> = Vec::new(); // stack[d] = último item (e seu frn) visto na profundidade d+1
        let root_frn = path_frn(root);
        // pool próprio: no pool global do rayon, duas varreduras juntas fazem o jwalk desistir ("pool ocupado") e devolver vazio
        let walk = jwalk::WalkDir::new(root).skip_hidden(false).follow_links(false).parallelism(jwalk::Parallelism::RayonNewPool(4));
        for item in walk {
            let Ok(item) = item else { continue };
            if item.depth == 0 {
                continue;
            }
            stack.truncate(item.depth - 1);
            let (parent, parent_frn) = stack.last().copied().unwrap_or((ROOT, root_frn));
            let name = item.file_name.to_string_lossy();
            let frn = child_frn(parent_frn, &name);
            let i = index.push(&name, parent, item.file_type.is_dir(), Some(frn));
            stack.push((i, frn));
            if i % 65536 == 65535 && !progress(&index) {
                return None;
            }
        }
        Some(index)
    }

    // ---------- busca ----------

    fn collect(&self, q: &Query, n: u8, out: &mut Vec<(u64, u8, u32)>) {
        let mut lens = Memo::new(self.entries.len());
        let mut paths: HashMap<u32, String> = HashMap::new();
        let mut buf = String::new();
        for (i, e) in self.entries.iter().enumerate() {
            if e.flags & DEAD != 0 {
                continue;
            }
            let f = &self.folded[e.foff as usize..][..e.flen as usize];
            if !q.name.iter().all(|t| t.find(f.as_bytes()).is_some()) {
                continue;
            }
            let is_dir = e.flags & DIR != 0;
            if !q.ext_ok(f, is_dir) {
                continue;
            }
            if !q.path.is_empty() {
                buf.clear();
                buf.push_str(self.folded_base(e.parent, &mut paths));
                buf.push_str(f);
                if !q.path.iter().all(|t| t.find(buf.as_bytes()).is_some()) {
                    continue;
                }
            }
            let len = self.base_len(e.parent, &mut lens) + e.len as usize;
            out.push((key(q.class(f), is_dir, len), n, i as u32));
        }
    }

    /// Tamanho do caminho até a pasta `d`, com a barra final (memo por pasta, para não refazer a cada filho).
    fn base_len(&self, d: u32, memo: &mut Memo) -> usize {
        let mut cur = d;
        memo.chain.clear();
        while cur != ROOT && memo.len[cur as usize] == u32::MAX && memo.chain.len() < MAX_DEPTH {
            memo.chain.push(cur);
            cur = self.entries[cur as usize].parent;
        }
        let mut acc = if cur == ROOT || memo.chain.len() >= MAX_DEPTH {
            self.root.len()
        } else {
            memo.len[cur as usize] as usize
        };
        for &c in memo.chain.iter().rev() {
            acc += self.entries[c as usize].len as usize + 1;
            memo.len[c as usize] = acc as u32;
        }
        acc
    }

    /// Caminho dobrado até a pasta `d`, com a barra final.
    fn folded_base<'a>(&self, d: u32, memo: &'a mut HashMap<u32, String>) -> &'a str {
        if !memo.contains_key(&ROOT) {
            let mut s = String::new();
            fold(&self.root, &mut s);
            memo.insert(ROOT, s);
        }
        // sobe até uma pasta já montada e desce montando cada uma a partir da do pai
        let mut chain = Vec::new();
        let mut cur = d;
        while !memo.contains_key(&cur) && chain.len() < MAX_DEPTH {
            chain.push(cur);
            cur = self.entries[cur as usize].parent;
        }
        if !memo.contains_key(&cur) {
            cur = ROOT;
        }
        for &c in chain.iter().rev() {
            let mut s = memo[&cur].clone();
            s.push_str(self.folded_name(c as usize));
            s.push('\\');
            memo.insert(c, s);
            cur = c;
        }
        &memo[&d]
    }

    // ---------- disco ----------

    /// Grava em `path` (via arquivo temporário, para não deixar índice pela metade se cair no meio).
    pub fn save(&self, path: &Path) -> io::Result<()> {
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("tmp");
        let mut w = BufWriter::new(File::create(&tmp)?);
        w.write_all(MAGIC)?;
        w.write_all(&VERSION.to_le_bytes())?;
        for s in [&self.root, &self.names, &self.folded] {
            w.write_all(&(s.len() as u32).to_le_bytes())?;
            w.write_all(s.as_bytes())?;
        }
        w.write_all(&self.journal.0.to_le_bytes())?;
        w.write_all(&self.journal.1.to_le_bytes())?;
        w.write_all(&(self.entries.len() as u32).to_le_bytes())?;
        for e in &self.entries {
            w.write_all(&e.parent.to_le_bytes())?;
            w.write_all(&e.off.to_le_bytes())?;
            w.write_all(&e.foff.to_le_bytes())?;
            w.write_all(&e.len.to_le_bytes())?;
            w.write_all(&e.flen.to_le_bytes())?;
            w.write_all(&[e.flags])?;
        }
        w.write_all(&(self.frns.len() as u32).to_le_bytes())?;
        for f in &self.frns {
            w.write_all(&f.to_le_bytes())?;
        }
        w.into_inner().map_err(|e| e.into_error())?.sync_all()?;
        fs::rename(&tmp, path)
    }

    /// Lê o que `save` gravou; arquivo de outra versão ou corrompido dá erro (e o índice é refeito).
    pub fn load(path: &Path) -> io::Result<Index> {
        let data = fs::read(path)?;
        let bad = || io::Error::new(io::ErrorKind::InvalidData, "índice salvo inválido");
        let mut c = Cursor(&data);
        if c.take(4)? != MAGIC || c.u32()? != VERSION {
            return Err(bad());
        }
        let mut text = || -> io::Result<String> {
            let n = c.u32()? as usize;
            String::from_utf8(c.take(n)?.to_vec()).map_err(|_| bad())
        };
        let (root, names, folded) = (text()?, text()?, text()?);
        let journal = (c.u64()?, c.u64()? as i64);
        let n = c.u32()? as usize;
        let mut entries = Vec::with_capacity(n.min(data.len() / 17));
        for _ in 0..n {
            let b = c.take(17)?;
            let u32_at = |o: usize| u32::from_le_bytes(b[o..o + 4].try_into().unwrap());
            let u16_at = |o: usize| u16::from_le_bytes(b[o..o + 2].try_into().unwrap());
            let e = Entry { parent: u32_at(0), off: u32_at(4), foff: u32_at(8), len: u16_at(12), flen: u16_at(14), flags: b[16] };
            let fits = |s: &str, off: u32, len: u16| s.get(off as usize..off as usize + len as usize).is_some();
            if !(e.parent == ROOT || (e.parent as usize) < n) || !fits(&names, e.off, e.len) || !fits(&folded, e.foff, e.flen) {
                return Err(bad());
            }
            entries.push(e);
        }
        let m = c.u32()? as usize;
        if m != 0 && m != n {
            return Err(bad());
        }
        let frns: Vec<u64> = (0..m).map(|_| c.u64()).collect::<io::Result<_>>()?;
        let by_frn = frns
            .iter()
            .enumerate()
            .filter(|&(i, _)| entries[i].flags & DEAD == 0)
            .map(|(i, &f)| (f, i as u32))
            .collect();
        let waste = entries.iter().filter(|e| e.flags & DEAD != 0).count();
        Ok(Index { root, journal, names, folded, entries, frns, by_frn, waste })
    }
}

struct Cursor<'a>(&'a [u8]);

impl<'a> Cursor<'a> {
    fn take(&mut self, n: usize) -> io::Result<&'a [u8]> {
        if self.0.len() < n {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        Ok(a)
    }
    fn u32(&mut self) -> io::Result<u32> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn u64(&mut self) -> io::Result<u64> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
}

struct Memo {
    len: Vec<u32>,
    chain: Vec<u32>,
}

impl Memo {
    fn new(n: usize) -> Self {
        Memo { len: vec![u32::MAX; n], chain: Vec::new() }
    }
}

struct Query {
    /// termos que precisam estar no nome
    name: Vec<Finder<'static>>,
    /// termos com "\" (casam no caminho)
    path: Vec<Finder<'static>>,
    exts: Vec<String>,
}

impl Query {
    fn parse(query: &str, exts: &[String]) -> Query {
        let mut folded = String::new();
        fold(&query.replace('/', "\\"), &mut folded);
        let (path, name): (Vec<&str>, Vec<&str>) = folded.split_whitespace().partition(|t| t.contains('\\'));
        let finders = |v: Vec<&str>| v.into_iter().map(|t| Finder::new(t).into_owned()).collect();
        Query {
            name: finders(name),
            path: finders(path),
            exts: exts.iter().map(|e| e.trim_start_matches('.').to_lowercase()).collect(),
        }
    }

    fn ext_ok(&self, folded: &str, is_dir: bool) -> bool {
        if self.exts.is_empty() {
            return true;
        }
        let ext = if is_dir { "<dir>" } else { folded.rsplit_once('.').map_or("", |(_, e)| e) };
        self.exts.iter().any(|e| e == ext)
    }

    /// 0 = nome começa com um termo, 1 = nome contém, 2 = só o caminho casou
    fn class(&self, folded: &str) -> u64 {
        if self.name.is_empty() {
            2
        } else if self.name.iter().any(|t| folded.as_bytes().starts_with(t.needle())) {
            0
        } else {
            1
        }
    }
}

/// Ordem dos resultados: classe, depois pastas antes, depois caminho mais curto.
fn key(class: u64, is_dir: bool, path_len: usize) -> u64 {
    class << 40 | (!is_dir as u64) << 39 | (path_len as u64).min((1 << 39) - 1)
}

/// Busca em vários índices (um por disco) e devolve os `limit` melhores e o total.
pub fn search(indexes: &[&Index], query: &str, limit: Option<usize>, exts: &[String]) -> SearchResult {
    let t = Instant::now();
    let q = Query::parse(query, exts);
    let mut found = Vec::new();
    if !(q.name.is_empty() && q.path.is_empty()) {
        for (n, ix) in indexes.iter().enumerate() {
            ix.collect(&q, n as u8, &mut found);
        }
    }
    let total = found.len();
    top(&mut found, limit.unwrap_or(LIMIT));
    let hits = found.iter().map(|&(_, n, i)| indexes[n as usize].hit(i as usize)).collect();
    SearchResult { hits, total, ms: t.elapsed().as_secs_f64() * 1000.0 }
}

fn top<T: Ord>(v: &mut Vec<T>, limit: usize) {
    if v.len() > limit {
        if limit > 0 {
            v.select_nth_unstable(limit);
        }
        v.truncate(limit);
    }
    v.sort_unstable();
}

/// Junta resultados de origens diferentes (serviço e índice local) na mesma ordem de `search`.
pub fn merge(results: Vec<SearchResult>, query: &str, limit: Option<usize>) -> SearchResult {
    let q = Query::parse(query, &[]);
    let total = results.iter().map(|r| r.total).sum();
    let ms = results.iter().map(|r| r.ms).sum();
    let mut all: Vec<(u64, usize, Hit)> = Vec::new();
    for (n, h) in results.into_iter().flat_map(|r| r.hits).enumerate() {
        let mut f = String::new();
        fold(&h.name, &mut f);
        all.push((key(q.class(&f), h.is_dir, h.path.len()), n, h));
    }
    let limit = limit.unwrap_or(LIMIT);
    all.sort_unstable_by_key(|&(k, n, _)| (k, n));
    all.truncate(limit);
    SearchResult { hits: all.into_iter().map(|(_, _, h)| h).collect(), total, ms }
}

/// Pedido pelo pipe, um JSON por linha: busca (`q`) ou estado (`status: true`).
#[derive(Serialize, Deserialize, Default, Debug)]
pub struct Request {
    #[serde(default)]
    pub q: String,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub exts: Vec<String>,
    /// "C:\" ...; vazio = todos
    #[serde(default)]
    pub drives: Vec<String>,
    #[serde(default)]
    pub status: bool,
}

/// Resposta a `status: true`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DriveState {
    pub root: String,
    /// "ready" | "indexing" | "unavailable"
    pub state: String,
    pub entries: usize,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Index {
        let mut ix = Index::new("C:\\");
        let docs = ix.push("Documentos", ROOT, true, Some(10));
        let rel = ix.push("Relatórios", docs, true, Some(11));
        ix.push("RELATÓRIO Anual.pdf", rel, false, Some(12));
        ix.push("meu relatorio.docx", docs, false, Some(13));
        ix.push("foto.jpg", rel, false, Some(14));
        ix
    }

    fn names(r: &SearchResult) -> Vec<&str> {
        r.hits.iter().map(|h| h.name.as_str()).collect()
    }

    #[test]
    fn busca_sem_acento_e_ordem() {
        let ix = sample();
        let r = search(&[&ix], "relatorio", None, &[]);
        assert_eq!(r.total, 3);
        // começa com o termo (pasta antes de arquivo) > contém
        assert_eq!(names(&r), ["Relatórios", "RELATÓRIO Anual.pdf", "meu relatorio.docx"]);
        assert_eq!(r.hits[1].path, "C:\\Documentos\\Relatórios\\RELATÓRIO Anual.pdf");
        assert!(r.hits[0].is_dir);
        assert_eq!(search(&[&ix], "RELATÓRIO", None, &[]).total, 3);
    }

    #[test]
    fn varios_termos_caminho_e_filtros() {
        let ix = sample();
        assert_eq!(names(&search(&[&ix], "relat anual", None, &[])), ["RELATÓRIO Anual.pdf"]);
        assert_eq!(names(&search(&[&ix], "relatorios\\ foto", None, &[])), ["foto.jpg"]);
        assert_eq!(search(&[&ix], "documentos\\", None, &[]).total, 4);
        assert_eq!(search(&[&ix], "documentos/relat", None, &[]).total, 3); // a pasta e os dois arquivos dentro dela
        assert_eq!(names(&search(&[&ix], "relat", None, &["pdf".into()])), ["RELATÓRIO Anual.pdf"]);
        assert_eq!(names(&search(&[&ix], "relat", None, &["<dir>".into()])), ["Relatórios"]);
        let r = search(&[&ix], "o", Some(2), &[]);
        assert_eq!((r.hits.len(), r.total), (2, 5));
        assert_eq!(search(&[&ix], "  ", None, &[]).total, 0);
    }

    #[test]
    fn mudancas_do_journal() {
        let mut ix = sample();
        let change = |frn, parent, name: &str, deleted| Change { frn, parent, name: name.into(), is_dir: false, deleted };
        ix.apply(&change(20, 11, "novo.txt", false));
        assert_eq!(search(&[&ix], "novo", None, &[]).hits[0].path, "C:\\Documentos\\Relatórios\\novo.txt");
        ix.apply(&change(20, 10, "renomeado.txt", false)); // renomeia e move
        assert_eq!(search(&[&ix], "novo", None, &[]).total, 0);
        assert_eq!(search(&[&ix], "renomeado", None, &[]).hits[0].path, "C:\\Documentos\\renomeado.txt");
        ix.apply(&change(14, 11, "foto.jpg", true));
        assert_eq!(search(&[&ix], "foto", None, &[]).total, 0);
        ix.apply(&change(99, 11, "nunca existiu", true));
        assert_eq!(ix.len(), 5);

        ix.compact();
        assert_eq!(ix.len(), 5);
        assert_eq!(search(&[&ix], "anual", None, &[]).hits[0].path, "C:\\Documentos\\Relatórios\\RELATÓRIO Anual.pdf");
        ix.apply(&change(13, 11, "meu relatorio.docx", false)); // frn continua valendo depois de compactar
        assert_eq!(search(&[&ix], "meu", None, &[]).hits[0].path, "C:\\Documentos\\Relatórios\\meu relatorio.docx");
    }

    #[test]
    fn varredura_acompanha_criar_e_apagar() {
        let tmp = std::env::temp_dir().join(format!("jupter-live-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(tmp.join("sub")).unwrap();
        fs::write(tmp.join("sub").join("antigo.txt"), b"1").unwrap();
        let root = format!("{}\\", tmp.display());
        let mut ix = Index::build_from_scan(&root, |_| true).unwrap();
        assert!(ix.is_live());
        let found = |ix: &Index, q| search(&[ix], q, None, &[]).total;
        assert_eq!(found(&ix, "antigo"), 1);

        let novo = tmp.join("sub").join("Novo.txt");
        ix.apply_path(&novo, false, false);
        assert_eq!(search(&[&ix], "novo", None, &[]).hits[0].path, novo.to_string_lossy());
        ix.apply_path(&tmp.join("SUB").join("ANTIGO.TXT"), false, true); // caixa diferente acha o mesmo item
        assert_eq!(found(&ix, "antigo"), 0);
        ix.apply_path(&novo, false, true);
        assert_eq!(found(&ix, "novo"), 0);
        fs::remove_dir_all(&tmp).unwrap();
    }

    #[test]
    fn salva_e_carrega() {
        let mut ix = sample();
        ix.journal = (7, 1234);
        ix.apply(&Change { frn: 14, parent: 11, name: "foto.jpg".into(), is_dir: false, deleted: true });
        let path = std::env::temp_dir().join(format!("jupter-index-test-{}.idx", std::process::id()));
        ix.save(&path).unwrap();
        let back = Index::load(&path).unwrap();
        fs::remove_file(&path).unwrap();
        assert_eq!((back.root.as_str(), back.journal, back.len()), ("C:\\", (7, 1234), 4));
        assert_eq!(names(&search(&[&back], "relat", None, &[])), names(&search(&[&ix], "relat", None, &[])));
        assert!(back.by_frn.contains_key(&12) && !back.by_frn.contains_key(&14));

        fs::write(&path, b"JPIX\x01\x00\x00\x00lixo").unwrap();
        assert!(Index::load(&path).is_err());
        fs::remove_file(&path).unwrap();
    }

    #[test]
    fn junta_resultados_de_dois_discos() {
        let c = sample();
        let mut d = Index::new("D:\\");
        d.push("relatorio.txt", ROOT, false, None);
        let both = search(&[&c, &d], "relatorio", None, &[]);
        let merged = merge(
            vec![search(&[&c], "relatorio", None, &[]), search(&[&d], "relatorio", None, &[])],
            "relatorio",
            None,
        );
        assert_eq!(merged.total, 4);
        assert_eq!(merged.hits, both.hits);
        assert_eq!(both.hits[1].path, "D:\\relatorio.txt");
    }

    /// cargo test --release -p jupter-index -- --ignored --nocapture
    #[test]
    #[ignore]
    fn tempo_um_milhao() {
        let words = ["relatorio", "foto", "Ação", "projeto", "nota", "backup", "música", "video", "planilha", "teste"];
        let exts = ["pdf", "jpg", "docx", "txt", "mp4", "rs"];
        let mut ix = Index::new("C:\\");
        let mut dirs = vec![ROOT];
        for i in 0..1_000_000u32 {
            let w = words[(i as usize * 7) % words.len()];
            if i % 10 == 0 {
                // pai sorteado entre as pastas já criadas: profundidade realista (~log n), não uma corrente de 512 níveis
                let parent = dirs[(i as usize * 7919) % dirs.len()];
                dirs.push(ix.push(&format!("{w} pasta {i}"), parent, true, None));
            } else {
                let parent = dirs[(i as usize * 31) % dirs.len()];
                ix.push(&format!("{w}_{i:07}.{}", exts[i as usize % exts.len()]), parent, false, None);
            }
        }
        for q in ["relatorio", "acao 12", "e", "zzz", "pasta\\ foto", "0001"] {
            let r = search(&[&ix], q, None, &[]);
            println!("{q:>12}: {:>7} achados em {:>6.1} ms", r.total, r.ms);
            // meta do plano: < 1 s somando todos os discos; filtro por pasta monta caminhos e custa mais
            assert!(r.ms < 250.0, "{q} levou {} ms", r.ms);
        }
    }
}
