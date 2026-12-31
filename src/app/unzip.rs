//! Leitor ZIP mínimo (diretório central + deflate).
fn u16_at(b: &[u8], i: usize) -> Option<usize> { Some(u16::from_le_bytes(b.get(i..i + 2)?.try_into().ok()?).into()) }
fn u32_at(b: &[u8], i: usize) -> Option<usize> { Some(u32::from_le_bytes(b.get(i..i + 4)?.try_into().ok()?) as usize) }
pub struct Entry<'a> { pub name: String, method: usize, data: &'a [u8], size: usize }
impl Entry<'_> {
    pub fn read(&self) -> Result<Vec<u8>, String> {
        match self.method {
            0 => Ok(self.data.to_vec()),
            // o tamanho declarado limita a memória: um pacote malformado não a esgota
            8 => miniz_oxide::inflate::decompress_to_vec_with_limit(self.data, self.size).map_err(|e| e.to_string()),
            m => Err(format!("unsupported ZIP compression: {m}")),
        }
    }
}
/// Mensagens técnicas em inglês: quem chama as embrulha num texto traduzido.
pub fn read(b: &[u8]) -> Result<Vec<Entry<'_>>, String> {
    let from = b.len().saturating_sub(65557);
    let end = (from..(b.len() + 1).saturating_sub(22)).rev().find(|i| u32_at(b, *i) == Some(0x0605_4b50)).ok_or("invalid ZIP (no end of central directory)")?;
    (|| {
        let (count, mut off, mut out) = (u16_at(b, end + 10)?, u32_at(b, end + 16)?, vec![]);
        for _ in 0..count {
            if u32_at(b, off)? != 0x0201_4b50 { return None; }
            let (len, local) = (u16_at(b, off + 28)?, u32_at(b, off + 42)?);
            let start = local + 30 + u16_at(b, local + 26)? + u16_at(b, local + 28)?;
            out.push(Entry { name: String::from_utf8_lossy(b.get(off + 46..off + 46 + len)?).into_owned(), method: u16_at(b, off + 10)?, data: b.get(start..start + u32_at(b, off + 20)?)?, size: u32_at(b, off + 24)? });
            off += 46 + len + u16_at(b, off + 30)? + u16_at(b, off + 32)?;
        }
        Some(out)
    })().ok_or_else(|| "corrupted ZIP".into())
}
