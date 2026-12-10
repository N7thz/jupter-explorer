//! Leitura da MFT (`FSCTL_ENUM_USN_DATA`) e do USN journal de um volume NTFS. Exige admin.

use crate::{Index, ROOT};
use std::io;
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows_sys::Win32::Security::{GetTokenInformation, TOKEN_QUERY, TOKEN_USER, TokenUser};
use windows_sys::Win32::Storage::FileSystem::*;
use windows_sys::Win32::System::IO::DeviceIoControl;
use windows_sys::Win32::System::Ioctl::*;
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

/// Um registro da MFT ou do journal.
#[derive(Debug, Clone, PartialEq)]
pub struct Change {
    pub frn: u64,
    pub parent: u64,
    pub name: String,
    pub is_dir: bool,
    pub deleted: bool,
}

/// Saída de ENUM_USN_DATA / READ_USN_JOURNAL: 8 bytes de "próximo" + USN_RECORD_V2 em sequência.
pub(crate) fn parse(buf: &[u8]) -> impl Iterator<Item = Change> + '_ {
    let mut at = 8;
    std::iter::from_fn(move || {
        loop {
            let r = buf.get(at..)?;
            if r.len() < 60 {
                return None;
            }
            let u16_at = |o: usize| u16::from_le_bytes(r[o..o + 2].try_into().unwrap()) as usize;
            let u32_at = |o: usize| u32::from_le_bytes(r[o..o + 4].try_into().unwrap());
            let u64_at = |o: usize| u64::from_le_bytes(r[o..o + 8].try_into().unwrap());
            let size = u32_at(0) as usize;
            if size < 60 || size > r.len() {
                return None;
            }
            at += size;
            if u16_at(4) != 2 {
                continue; // V3/V4 só com journal configurado para isso; pula
            }
            let (len, off) = (u16_at(56), u16_at(58));
            let Some(name) = r.get(off..off + len) else { continue };
            let units = name.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]]));
            return Some(Change {
                frn: u64_at(8),
                parent: u64_at(16),
                name: char::decode_utf16(units).map(|c| c.unwrap_or('\u{FFFD}')).collect(),
                is_dir: u32_at(52) & FILE_ATTRIBUTE_DIRECTORY != 0,
                deleted: u32_at(40) & USN_REASON_FILE_DELETE != 0,
            });
        }
    })
}

pub struct Volume(HANDLE);

// o handle de volume pode ser usado de qualquer thread
unsafe impl Send for Volume {}
unsafe impl Sync for Volume {}

impl Drop for Volume {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

impl Volume {
    /// `root` = "C:\"
    pub fn open(root: &str) -> io::Result<Self> {
        let path: Vec<u16> = format!("\\\\.\\{}\0", root.trim_end_matches('\\')).encode_utf16().collect();
        let h = unsafe {
            CreateFileW(
                path.as_ptr(),
                GENERIC_READ,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                std::ptr::null(),
                OPEN_EXISTING,
                0,
                std::ptr::null_mut(),
            )
        };
        if h == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(Volume(h))
    }

    fn ioctl<I>(&self, code: u32, input: Option<&I>, out: &mut [u8]) -> io::Result<usize> {
        let (ptr, len) = input.map_or((std::ptr::null(), 0), |i| (i as *const I, size_of::<I>() as u32));
        let mut got = 0;
        let ok = unsafe {
            DeviceIoControl(self.0, code, ptr.cast(), len, out.as_mut_ptr().cast(), out.len() as u32, &mut got, std::ptr::null_mut())
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(got as usize)
    }

    /// (id do journal, próximo USN)
    pub fn journal(&self) -> io::Result<(u64, i64)> {
        let mut out = [0u8; size_of::<USN_JOURNAL_DATA_V0>()];
        self.ioctl::<()>(FSCTL_QUERY_USN_JOURNAL, None, &mut out)?;
        Ok((u64::from_le_bytes(out[0..8].try_into().unwrap()), i64::from_le_bytes(out[16..24].try_into().unwrap())))
    }

    /// Tudo que mudou desde `from`, e o USN de onde continuar.
    pub fn changes(&self, (id, from): (u64, i64)) -> io::Result<(Vec<Change>, i64)> {
        let mut input = READ_USN_JOURNAL_DATA_V0 {
            StartUsn: from,
            ReasonMask: u32::MAX,
            ReturnOnlyOnClose: 0,
            Timeout: 0,
            BytesToWaitFor: 0,
            UsnJournalID: id,
        };
        let mut buf = vec![0u8; 1 << 16];
        let mut out = Vec::new();
        loop {
            let n = self.ioctl(FSCTL_READ_USN_JOURNAL, Some(&input), &mut buf)?;
            let next = i64::from_le_bytes(buf[..8].try_into().unwrap());
            if n <= 8 {
                return Ok((out, next));
            }
            out.extend(parse(&buf[..n]));
            input.StartUsn = next;
        }
    }
}

/// Monta o índice lendo a MFT de `root` ("C:\"). Guarda a posição do journal para `Index::follow`.
pub fn build_from_mft(root: &str) -> io::Result<Index> {
    let vol = Volume::open(root)?;
    let mut index = Index::new(root);
    // antes de enumerar, para não perder o que mudar durante a leitura; sem journal fica (0, 0)
    index.journal = vol.journal().unwrap_or((0, 0));
    let mut input = MFT_ENUM_DATA_V0 { StartFileReferenceNumber: 0, LowUsn: 0, HighUsn: i64::MAX };
    let mut buf = vec![0u8; 1 << 20];
    let mut parents = Vec::new();
    loop {
        let n = match vol.ioctl(FSCTL_ENUM_USN_DATA, Some(&input), &mut buf) {
            Ok(n) => n,
            Err(e) if e.raw_os_error() == Some(ERROR_HANDLE_EOF as i32) => break,
            Err(e) => return Err(e),
        };
        for c in parse(&buf[..n]) {
            index.push(&c.name, ROOT, c.is_dir, Some(c.frn));
            parents.push(c.parent);
        }
        input.StartFileReferenceNumber = u64::from_le_bytes(buf[..8].try_into().unwrap());
    }
    // pai pode aparecer depois do filho, então liga só no fim; a raiz não é listada e fica ROOT
    for (i, p) in parents.iter().enumerate() {
        index.entries[i].parent = index.by_frn.get(p).copied().unwrap_or(ROOT);
    }
    Ok(index)
}

impl Index {
    /// Aplica mudanças lidas com `Volume::changes` e avança a posição do journal.
    pub fn apply_all(&mut self, changes: &[Change], next: i64) {
        for c in changes {
            self.apply(c);
        }
        self.journal.1 = next;
    }
}

/// SID do usuário deste processo ("S-1-5-21-...").
pub fn current_user_sid() -> io::Result<String> {
    unsafe {
        let mut token = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut buf = vec![0u64; 64]; // alinhado para TOKEN_USER
        let mut got = 0;
        let ok = GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), (buf.len() * 8) as u32, &mut got);
        let err = io::Error::last_os_error();
        CloseHandle(token);
        if ok == 0 {
            return Err(err);
        }
        let user = &*(buf.as_ptr() as *const TOKEN_USER);
        let mut text = std::ptr::null_mut();
        if ConvertSidToStringSidW(user.User.Sid, &mut text) == 0 {
            return Err(io::Error::last_os_error());
        }
        let len = (0..).take_while(|&i| *text.add(i) != 0).count();
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, len));
        LocalFree(text.cast());
        Ok(sid)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(frn: u64, parent: u64, name: &str, reason: u32, attrs: u32) -> Vec<u8> {
        let name: Vec<u8> = name.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let mut r = vec![0u8; (60 + name.len()).next_multiple_of(8)];
        let size = r.len() as u32;
        r[..4].copy_from_slice(&size.to_le_bytes());
        r[4..6].copy_from_slice(&2u16.to_le_bytes());
        r[8..16].copy_from_slice(&frn.to_le_bytes());
        r[16..24].copy_from_slice(&parent.to_le_bytes());
        r[40..44].copy_from_slice(&reason.to_le_bytes());
        r[52..56].copy_from_slice(&attrs.to_le_bytes());
        r[56..58].copy_from_slice(&(name.len() as u16).to_le_bytes());
        r[58..60].copy_from_slice(&60u16.to_le_bytes());
        r[60..60 + name.len()].copy_from_slice(&name);
        r
    }

    #[test]
    fn le_registros_usn() {
        let mut buf = vec![0u8; 8];
        buf.extend(record(10, 5, "Docs", 0, FILE_ATTRIBUTE_DIRECTORY));
        buf.extend(record(11, 10, "Ção.pdf", USN_REASON_FILE_DELETE, 0));
        let got: Vec<_> = parse(&buf).map(|c| (c.frn, c.parent, c.name, c.is_dir, c.deleted)).collect();
        assert_eq!(got, [(10, 5, "Docs".into(), true, false), (11, 10, "Ção.pdf".into(), false, true)]);
    }

    #[test]
    fn sid_do_usuario() {
        assert!(current_user_sid().unwrap().starts_with("S-1-5-"));
    }
}
